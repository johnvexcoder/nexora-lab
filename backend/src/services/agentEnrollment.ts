/**
 * Token-based agent enrollment (Phase 2b).
 *
 * An admin creates a short-lived enrollment token `nxe_<id>.<secret>`. The
 * agent never sends the secret: it proves possession with an HMAC over the
 * request, and the Core answers with
 *   - a client certificate for the agent's own key pair,
 *   - the CA certificate to pin,
 *   - the agent API key, sealed with AES-256-GCM under a key derived from
 *     the secret, and
 *   - a proof: an HMAC over everything above, so the agent can tell the
 *     answer came from the Core that issued the token.
 * A network observer, even on a plain-HTTP LAN, learns neither the token nor
 * the API key, and cannot substitute its own CA.
 *
 * Derived keys (HMAC-SHA256 keyed with the secret's UTF-8 bytes):
 *   authKey = HMAC(secret, "nexora-enroll-v1 auth")
 *   sealKey = HMAC(secret, "nexora-enroll-v1 seal")
 */
import crypto from 'node:crypto';
import { getDb } from '../db/database';
import { encryptSecret, decryptSecret, sha256 } from '../security/crypto';
import { getEncryptionKey } from '../security/secrets';
import { getAgentCa, issueAgentCertificate, mtlsAdvert, parseAgentPublicKey } from '../security/agentPki';

export const TOKEN_PREFIX = 'nxe_';
const SCHEME = 'nexora-enroll-v1';
const MAX_SKEW_MS = 5 * 60_000;
export const TOKEN_TTL_MIN_MINUTES = 5;
export const TOKEN_TTL_MAX_MINUTES = 7 * 24 * 60;
export const TOKEN_MAX_USES = 1000;

const b64url = (b: Buffer) => b.toString('base64url');
const hmac = (key: Buffer | string, data: string) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();

export function deriveKeys(secret: string): { authKey: Buffer; sealKey: Buffer } {
  return { authKey: hmac(secret, `${SCHEME} auth`), sealKey: hmac(secret, `${SCHEME} seal`) };
}

export interface EnrollRequestFields {
  tokenId: string;
  timestamp: number;
  nonce: string;
  hostId: string;
  hostName: string;
  publicKey: string;
}

/** The exact string the request signature covers. */
export function requestCanonical(f: EnrollRequestFields): string {
  return [SCHEME, f.tokenId, String(f.timestamp), f.nonce, f.hostId, f.hostName, f.publicKey].join('\n');
}

export interface EnrollResponseFields {
  nonce: string;
  agentId: string;
  hostId: string;
  caCertificate: string;
  certificate: string;
  sealedApiKey: string;
  mtlsPort: number;
  mtlsUrl: string;
  serverName: string;
}

/** The exact string the response proof covers. */
export function responseCanonical(f: EnrollResponseFields): string {
  return [
    `${SCHEME} response`,
    f.nonce,
    f.agentId,
    f.hostId,
    sha256(f.caCertificate),
    sha256(f.certificate),
    f.sealedApiKey,
    String(f.mtlsPort),
    f.mtlsUrl,
    f.serverName,
  ].join('\n');
}

/** AES-256-GCM, iv(12) ‖ ciphertext ‖ tag(16), base64url; the request nonce is the AAD. */
export function seal(sealKey: Buffer, plaintext: string, aad: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sealKey, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return b64url(Buffer.concat([iv, ct, cipher.getAuthTag()]));
}

export function unseal(sealKey: Buffer, sealed: string, aad: string): string | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', sealKey, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

// ---- Token management ----

export interface TokenRow {
  id: string;
  label: string;
  max_uses: number;
  uses: number;
  expires_at: number;
  created_by: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

/** Tokens that are still waiting for a host, under a new key. */
export function reencryptEnrollments(oldKey: Buffer, newKey: Buffer): number {
  const db = getDb();
  const rows = db.prepare('SELECT id, secret_enc FROM agent_enrollment_tokens').all() as Array<{ id: string; secret_enc: string }>;
  for (const { id, secret_enc } of rows) {
    const secret = decryptSecret(secret_enc, oldKey);
    // One that can't be read is of no use to anybody, so it must not hold up the others
    if (secret === null) db.prepare('DELETE FROM agent_enrollment_tokens WHERE id = ?').run(id);
    else db.prepare('UPDATE agent_enrollment_tokens SET secret_enc = ? WHERE id = ?').run(encryptSecret(secret, newKey), id);
  }
  return rows.length;
}

export function tokenStatus(t: TokenRow, now = Date.now()): 'active' | 'expired' | 'used' | 'revoked' {
  if (t.revoked_at) return 'revoked';
  if (t.uses >= t.max_uses) return 'used';
  if (t.expires_at <= now) return 'expired';
  return 'active';
}

export function createEnrollmentToken(opts: { label: string; ttlMinutes: number; maxUses: number; createdBy: string }): {
  token: string;
  row: TokenRow;
} {
  const id = crypto.randomBytes(8).toString('hex');
  const secret = b64url(crypto.randomBytes(32));
  const now = Date.now();
  const row: TokenRow = {
    id,
    label: opts.label.slice(0, 80),
    max_uses: opts.maxUses,
    uses: 0,
    expires_at: now + opts.ttlMinutes * 60_000,
    created_by: opts.createdBy,
    created_at: now,
    last_used_at: null,
    revoked_at: null,
  };
  getDb()
    .prepare(
      `INSERT INTO agent_enrollment_tokens (id, secret_enc, label, max_uses, uses, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
    )
    .run(id, encryptSecret(secret, getEncryptionKey()), row.label, row.max_uses, row.expires_at, row.created_by, now);
  return { token: `${TOKEN_PREFIX}${id}.${secret}`, row };
}

export function listEnrollmentTokens(): Array<TokenRow & { status: string }> {
  const rows = getDb()
    .prepare(
      `SELECT id, label, max_uses, uses, expires_at, created_by, created_at, last_used_at, revoked_at
       FROM agent_enrollment_tokens ORDER BY created_at DESC LIMIT 100`,
    )
    .all() as TokenRow[];
  const now = Date.now();
  return rows.map((r) => ({ ...r, status: tokenStatus(r, now) }));
}

export function revokeEnrollmentToken(id: string): boolean {
  return getDb().prepare('UPDATE agent_enrollment_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), id).changes === 1;
}

/** Drop tokens that ended more than a week ago, so the table stays small. */
export function pruneEnrollmentTokens(): void {
  const cutoff = Date.now() - 7 * 86_400_000;
  getDb()
    .prepare('DELETE FROM agent_enrollment_tokens WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)')
    .run(cutoff, cutoff);
}

// ---- Enrollment ----

/** Nonces seen in the last skew window: a captured request can't be replayed. */
const seenNonces = new Map<string, number>();
function rememberNonce(nonce: string, now: number): boolean {
  for (const [n, at] of seenNonces) {
    if (now - at > 2 * MAX_SKEW_MS) seenNonces.delete(n);
    else break; // insertion-ordered: the rest are newer
  }
  if (seenNonces.has(nonce)) return false;
  if (seenNonces.size >= 10_000) seenNonces.delete(seenNonces.keys().next().value as string);
  seenNonces.set(nonce, now);
  return true;
}

export interface EnrollInput extends EnrollRequestFields {
  signature: string;
  agentVersion?: string;
  os?: string;
  hostType?: string;
}

export type EnrollOutcome =
  | { ok: true; tokenId: string; body: EnrollResponseFields & { proof: string; certExpiresAt: number; caFingerprint: string } }
  | { ok: false; status: number; error: string; tokenId?: string };

/**
 * Validate an enrollment request and, if it holds, create the agent.
 * Status codes: 401 bad token or signature, 409 host already enrolled,
 * 410 token expired/used/revoked, 400 bad key or stale timestamp.
 */
export function enroll(input: EnrollInput, now = Date.now()): EnrollOutcome {
  const db = getDb();
  const tok = db.prepare('SELECT * FROM agent_enrollment_tokens WHERE id = ?').get(input.tokenId) as
    | (TokenRow & { secret_enc: string })
    | undefined;
  const secret = tok ? decryptSecret(tok.secret_enc, getEncryptionKey()) : null;
  // Compare against a dummy MAC when the token is unknown, so both paths cost the same.
  const { authKey, sealKey } = deriveKeys(secret ?? 'unknown-token');
  const expected = hmac(authKey, requestCanonical(input));
  const given = Buffer.from(input.signature, 'base64url');
  const valid = given.length === expected.length && crypto.timingSafeEqual(given, expected);
  if (!tok || secret === null || !valid) return { ok: false, status: 401, error: 'enrollment_token_invalid' };

  // From here the caller holds the secret, so detailed errors leak nothing.
  if (Math.abs(now - input.timestamp) > MAX_SKEW_MS) {
    return { ok: false, status: 400, error: 'enrollment_clock_skew', tokenId: tok.id };
  }
  if (!rememberNonce(input.nonce, now)) return { ok: false, status: 401, error: 'enrollment_replayed', tokenId: tok.id };
  if (tokenStatus(tok, now) !== 'active') return { ok: false, status: 410, error: 'enrollment_token_expired', tokenId: tok.id };
  const publicKey = parseAgentPublicKey(input.publicKey);
  if (!publicKey) return { ok: false, status: 400, error: 'invalid_public_key', tokenId: tok.id };
  if (db.prepare('SELECT 1 FROM agents WHERE host_id = ?').get(input.hostId)) {
    return { ok: false, status: 409, error: 'host_already_enrolled', tokenId: tok.id };
  }

  const agentId = crypto.randomUUID();
  const cert = issueAgentCertificate(agentId, publicKey);
  const apiKey = `hl_${crypto.randomBytes(32).toString('hex')}`;
  const created = db.transaction(() => {
    const use = db
      .prepare(
        `UPDATE agent_enrollment_tokens SET uses = uses + 1, last_used_at = ?
         WHERE id = ? AND revoked_at IS NULL AND uses < max_uses AND expires_at > ?`,
      )
      .run(now, tok.id, now);
    if (use.changes !== 1) return false;
    db.prepare(
      `INSERT INTO agents (id, host_id, host_name, api_key_prefix, api_key_hash, os, host_type, agent_version, status,
         cert_fingerprint, cert_expires_at, cert_origin, enrolled_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 'enroll', ?, ?, ?)`,
    ).run(
      agentId,
      input.hostId,
      input.hostName,
      apiKey.slice(0, 12),
      sha256(apiKey),
      input.os ?? '',
      input.hostType ?? 'unknown',
      input.agentVersion ?? '',
      cert.fingerprint,
      cert.expiresAt,
      now,
      now,
      now,
    );
    return true;
  })();
  if (!created) return { ok: false, status: 410, error: 'enrollment_token_expired', tokenId: tok.id };

  const ca = getAgentCa();
  const fields: EnrollResponseFields = {
    nonce: input.nonce,
    agentId,
    hostId: input.hostId,
    caCertificate: ca.certPem,
    certificate: cert.certPem,
    sealedApiKey: seal(sealKey, apiKey, input.nonce),
    ...mtlsAdvert(),
  };
  return {
    ok: true,
    tokenId: tok.id,
    body: {
      ...fields,
      proof: b64url(hmac(authKey, responseCanonical(fields))),
      certExpiresAt: cert.expiresAt,
      caFingerprint: ca.fingerprint,
    },
  };
}
