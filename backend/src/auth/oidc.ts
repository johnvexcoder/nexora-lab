import crypto from 'node:crypto';
import { config } from '../config';
import { guardedRequest, whyNot } from '../security/outbound';

/**
 * The part of OpenID Connect that Nexora needs: find out about a provider,
 * exchange a code, and check the signed answer (OpenID Connect Core 1.0,
 * Discovery 1.0, RFC 7636, RFC 9207). Who may do what is decided in sso.ts.
 */

/** Goes wrong with the provider or its answer. The message is for administrators; people signing in see less. */
export class OidcError extends Error {}

export interface Provider {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string | null;
  jwksUri: string;
  /** How the client secret is sent. */
  basicAuth: boolean;
  /** Says in the answer who it is (RFC 9207), so a missing `iss` means something is wrong. */
  sendsIssuer: boolean;
}

export type Claims = Record<string, unknown> & { iss: string; sub: string };

/** Signatures with a public key only. `none` and HMAC stay out: with those, more than the provider could sign. */
const ALGORITHMS: Record<string, { hash: string | null; kty: string; pss?: boolean; curve?: string }> = {
  RS256: { hash: 'sha256', kty: 'RSA' },
  RS384: { hash: 'sha384', kty: 'RSA' },
  RS512: { hash: 'sha512', kty: 'RSA' },
  PS256: { hash: 'sha256', kty: 'RSA', pss: true },
  PS384: { hash: 'sha384', kty: 'RSA', pss: true },
  PS512: { hash: 'sha512', kty: 'RSA', pss: true },
  ES256: { hash: 'sha256', kty: 'EC', curve: 'P-256' },
  ES384: { hash: 'sha384', kty: 'EC', curve: 'P-384' },
  EdDSA: { hash: null, kty: 'OKP', curve: 'Ed25519' },
  Ed25519: { hash: null, kty: 'OKP', curve: 'Ed25519' },
};

/** Clocks of two machines are never quite the same. */
const LEEWAY_S = 60;

export const GOOGLE = 'https://accounts.google.com';

/* ── Requests ───────────────────────────────────────────────────────── */

/** An address of the provider. Without TLS, whoever is in between could sign in as anybody. */
function providerUrl(raw: unknown, what: string): string {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    throw new OidcError(`${what} is not a valid address.`);
  }
  const local = config.deploymentProfile === 'development' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new OidcError(`${what} has to begin with https://.`);
  if (url.username || url.password) throw new OidcError(`${what} must not contain a user name or password.`);
  return url.href;
}

async function request(raw: string, o: { form?: Record<string, string>; headers?: Record<string, string> } = {}): Promise<Record<string, unknown>> {
  const url = new URL(raw);
  const { status, body: text } = await guardedRequest(url, {
    body: o.form && Buffer.from(new URLSearchParams(o.form).toString()),
    headers: { accept: 'application/json', ...o.headers, ...(o.form && { 'content-type': 'application/x-www-form-urlencoded' }) },
  }).catch((err: unknown) => {
    throw new OidcError(whyNot(err, url.host));
  });
  if (status >= 300 && status < 400) throw new OidcError(`${url.host} sends Nexora somewhere else. Enter the address it should use directly.`);
  let body: unknown;
  try {
    body = JSON.parse(text.toString('utf8'));
  } catch {
    throw new OidcError(status >= 400 ? `${url.host} answers with an error (${status}).` : `${url.host} doesn't answer like an OpenID Connect provider.`);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new OidcError(`${url.host} doesn't answer like an OpenID Connect provider.`);
  if (status >= 400) {
    // Only the code of the error: descriptions may repeat what was sent
    const code = (body as Record<string, unknown>).error;
    throw new OidcError(code === 'invalid_client' ? `${url.host} refuses the client ID or secret.` : `${url.host} answers with an error (${typeof code === 'string' && /^[\w.-]{1,60}$/.test(code) ? code : status}).`);
  }
  return body as Record<string, unknown>;
}

/* ── Discovery and keys ─────────────────────────────────────────────── */

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const bare = (s: string): string => s.replace(/\/+$/, '');

let found: { issuer: string; at: number; provider: Provider } | null = null;
let keys: { uri: string; at: number; jwks: Array<Record<string, unknown>> } | null = null;

export function forgetProvider(): void {
  found = keys = null;
}

export async function discover(issuer: string, fresh = false, now = Date.now()): Promise<Provider> {
  if (!fresh && found?.issuer === issuer && now - found.at < 3_600_000) return found.provider;
  const url = providerUrl(issuer, 'The issuer');
  const doc = await request(`${bare(url)}/.well-known/openid-configuration`);
  if (typeof doc.issuer !== 'string' || bare(doc.issuer) !== bare(url)) throw new OidcError(`The provider calls itself "${String(doc.issuer).slice(0, 200)}". Enter that as the issuer.`);
  const algorithms = strings(doc.id_token_signing_alg_values_supported);
  if (algorithms.length > 0 && !algorithms.some((a) => a in ALGORITHMS)) {
    throw new OidcError(`The provider signs with ${algorithms.join(', ')} only. Nexora needs a signing key, for example RS256 or ES256. In authentik, choose a Signing Key for the provider.`);
  }
  const methods = strings(doc.token_endpoint_auth_methods_supported);
  const provider: Provider = {
    issuer: doc.issuer,
    authorizationEndpoint: providerUrl(doc.authorization_endpoint, 'The authorization endpoint'),
    tokenEndpoint: providerUrl(doc.token_endpoint, 'The token endpoint'),
    userinfoEndpoint: doc.userinfo_endpoint ? providerUrl(doc.userinfo_endpoint, 'The userinfo endpoint') : null,
    jwksUri: providerUrl(doc.jwks_uri, 'The address of the signing keys'),
    basicAuth: methods.length === 0 || methods.includes('client_secret_basic'),
    sendsIssuer: doc.authorization_response_iss_parameter_supported === true,
  };
  found = { issuer, at: now, provider };
  return provider;
}

async function signingKeys(uri: string, now: number, again = false): Promise<Array<Record<string, unknown>>> {
  // A new key shows up under a name nobody knows yet. Ask once more then, but not for every token somebody makes up
  if (keys?.uri === uri && now - keys.at < (again ? 30_000 : 600_000)) return keys.jwks;
  const doc = await request(uri);
  const jwks = Array.isArray(doc.keys) ? (doc.keys as unknown[]).filter((k): k is Record<string, unknown> => typeof k === 'object' && k !== null) : [];
  keys = { uri, at: now, jwks };
  return jwks;
}

/* ── The signed answer ──────────────────────────────────────────────── */

const decode = (part: string): Record<string, unknown> => {
  const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object');
  return value as Record<string, unknown>;
};

/** Checks everything that makes an ID token worth believing, and gives what it says. */
export async function verifyIdToken(token: unknown, expect: { provider: Provider; clientId: string; nonce: string }, now = Date.now()): Promise<Claims> {
  const parts = typeof token === 'string' && token.length < 100_000 ? token.split('.') : [];
  if (parts.length !== 3) throw new OidcError('The provider sent no ID token.');
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    [header, claims] = [decode(parts[0]), decode(parts[1])];
  } catch {
    throw new OidcError('The ID token can not be read.');
  }

  const alg = Object.hasOwn(ALGORITHMS, String(header.alg)) ? ALGORITHMS[String(header.alg)] : undefined;
  if (!alg) throw new OidcError(`The ID token is signed with ${String(header.alg).slice(0, 20)}, which Nexora does not accept. Choose a signing key such as RS256 or ES256 at the provider.`);
  if (header.crit !== undefined) throw new OidcError('The ID token asks for something Nexora does not know.');

  const fits = (k: Record<string, unknown>) => k.kty === alg.kty && (alg.curve === undefined || k.crv === alg.curve) && k.use !== 'enc' && (k.alg === undefined || k.alg === header.alg || alg.kty === 'OKP');
  const pick = (all: Array<Record<string, unknown>>) => {
    const candidates = all.filter((k) => fits(k) && (header.kid === undefined || k.kid === header.kid));
    // Without a name there must be no choice
    return candidates.length === 1 || (candidates.length > 1 && header.kid !== undefined) ? candidates[0] : undefined;
  };
  const jwk = pick(await signingKeys(expect.provider.jwksUri, now)) ?? pick(await signingKeys(expect.provider.jwksUri, now, true));
  if (!jwk) throw new OidcError('The ID token is signed with a key the provider does not list.');

  let valid = false;
  try {
    const key = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
    if (alg.kty === 'RSA' && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new OidcError('The signing key of the provider is too short. Nexora needs 2048 bits or more.');
    valid = crypto.verify(
      alg.hash,
      Buffer.from(`${parts[0]}.${parts[1]}`),
      { key, ...(alg.kty === 'EC' && { dsaEncoding: 'ieee-p1363' as const }), ...(alg.pss && { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }) },
      Buffer.from(parts[2], 'base64url'),
    );
  } catch (err) {
    if (err instanceof OidcError) throw err;
  }
  if (!valid) throw new OidcError('The signature of the ID token is wrong.');

  const s = Math.floor(now / 1000);
  const { iss, sub, aud, azp, exp, iat, nbf, nonce } = claims;
  // Google leaves out the https:// now and then, and says so
  if (iss !== expect.provider.issuer && !(expect.provider.issuer === GOOGLE && iss === 'accounts.google.com')) throw new OidcError('The ID token is from somebody else.');
  const audience = typeof aud === 'string' ? [aud] : strings(aud);
  if (!audience.includes(expect.clientId) || (audience.length > 1 && azp === undefined) || (azp !== undefined && azp !== expect.clientId)) throw new OidcError('The ID token is meant for another application.');
  if (typeof exp !== 'number' || exp <= s - LEEWAY_S) throw new OidcError('The ID token has expired. Compare the clocks of Nexora and the provider.');
  if (typeof iat !== 'number' || iat > s + LEEWAY_S || (typeof nbf === 'number' && nbf > s + LEEWAY_S)) throw new OidcError('The ID token is not valid yet. Compare the clocks of Nexora and the provider.');
  if (nonce !== expect.nonce) throw new OidcError('The ID token belongs to another sign-in.');
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > 255) throw new OidcError('The ID token does not say who this is.');
  return { ...claims, iss: expect.provider.issuer, sub };
}

/* ── The way there and back ─────────────────────────────────────────── */

export const secret = (): string => crypto.randomBytes(32).toString('base64url');

export function authorizationUrl(provider: Provider, o: { clientId: string; redirectUri: string; scopes: string; state: string; nonce: string; verifier: string; again?: boolean }): string {
  const url = new URL(provider.authorizationEndpoint);
  const query: Record<string, string> = {
    response_type: 'code',
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    scope: o.scopes,
    state: o.state,
    nonce: o.nonce,
    code_challenge: crypto.createHash('sha256').update(o.verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...(o.again && { prompt: 'login', max_age: '0' }),
  };
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return url.href;
}

/** What the provider says about whoever has just come back with this code. */
export async function redeem(provider: Provider, o: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string; nonce: string; wants: string[] }): Promise<Claims> {
  const basic = provider.basicAuth && o.clientSecret !== '';
  const tokens = await request(provider.tokenEndpoint, {
    form: { grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri, code_verifier: o.verifier, ...(!basic && { client_id: o.clientId, ...(o.clientSecret && { client_secret: o.clientSecret }) }) },
    headers: basic ? { authorization: `Basic ${Buffer.from(`${formEncoded(o.clientId)}:${formEncoded(o.clientSecret)}`).toString('base64')}` } : {},
  });
  const claims = await verifyIdToken(tokens.id_token, { provider, clientId: o.clientId, nonce: o.nonce });
  if (!provider.userinfoEndpoint || typeof tokens.access_token !== 'string' || o.wants.every((c) => claims[c] !== undefined)) return claims;
  // Some providers keep the ID token short and tell the rest here
  const more = await request(provider.userinfoEndpoint, { headers: { authorization: `Bearer ${tokens.access_token}` } });
  if (more.sub !== claims.sub) throw new OidcError('The provider tells about somebody else than who signed in.');
  return { ...more, ...claims };
}

/** RFC 6749, 2.3.1: both halves are encoded like a form before they are put together. */
const formEncoded = (s: string): string => new URLSearchParams({ s }).toString().slice(2);
