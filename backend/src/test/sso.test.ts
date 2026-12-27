import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-sso-'));
const ADMIN_PASSWORD = 'Correct#Horse9Battery';
process.env.DATA_DIR = DATA_DIR;
process.env.ADMIN_INITIAL_PASSWORD = ADMIN_PASSWORD;
process.env.MOCK_MODE = 'false';
process.env.AGENT_TLS_ENABLED = 'false';

/* ── A provider that signs what the test tells it to ─────────────────── */

type Claims = Record<string, unknown>;
const pair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
let key = pair();
let kid = 'one';
const idp = {
  url: '',
  /** What the next ID token says, on top of what belongs there. */
  claims: {} as Claims,
  userinfo: null as Claims | null,
  header: {} as Claims,
  sign: null as ((input: string) => Buffer) | null,
  jwks: null as Claims[] | null,
  discovery: {} as Claims,
  codes: new Map<string, URLSearchParams>(),
  tokenRequests: [] as Array<{ form: URLSearchParams; auth: string }>,
  requests: [] as string[],
};
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

const provider = http.createServer((req, res) => {
  const url = new URL(req.url!, idp.url);
  const json = (body: unknown, status = 200) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  idp.requests.push(url.pathname);
  if (url.pathname === '/.well-known/openid-configuration') {
    return json({ issuer: idp.url, authorization_endpoint: `${idp.url}/authorize`, token_endpoint: `${idp.url}/token`, userinfo_endpoint: `${idp.url}/userinfo`, jwks_uri: `${idp.url}/jwks`, id_token_signing_alg_values_supported: ['RS256'], ...idp.discovery });
  }
  if (url.pathname === '/jwks') return json({ keys: idp.jwks ?? [{ ...key.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] });
  if (url.pathname === '/userinfo') return idp.userinfo ? json(idp.userinfo) : json({ error: 'invalid_token' }, 401);
  if (url.pathname !== '/token') return json({}, 404);
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const form = new URLSearchParams(raw);
    idp.tokenRequests.push({ form, auth: req.headers.authorization ?? '' });
    const asked = idp.codes.get(form.get('code') ?? '');
    idp.codes.delete(form.get('code') ?? '');
    const proof = crypto.createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (!asked || asked.get('code_challenge') !== proof || asked.get('redirect_uri') !== form.get('redirect_uri')) return json({ error: 'invalid_grant' }, 400);
    const input = `${b64({ alg: 'RS256', kid, ...idp.header })}.${b64({ iss: idp.url, aud: 'nexora', sub: 'u-1', iat: now(), exp: now() + 300, nonce: asked.get('nonce'), ...idp.claims })}`;
    const signature = idp.sign ? idp.sign(input) : crypto.sign('sha256', Buffer.from(input), key.privateKey);
    json({ access_token: 'at', token_type: 'Bearer', id_token: `${input}.${signature.toString('base64url')}` });
  });
});

/* ── Nexora ─────────────────────────────────────────────────────────── */

let base = '';
let server: http.Server;
let db: typeof import('../db/database');
let settings: typeof import('../security/settings');
let users: typeof import('../security/users');
let sso: typeof import('../auth/sso');
let oidc: typeof import('../auth/oidc');
let limits: typeof import('../security/rateLimit');

before(async () => {
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  idp.url = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const { bootstrapSecurity } = await import('../security/boot');
  [db, settings, users, sso, oidc, limits] = await Promise.all([import('../db/database'), import('../security/settings'), import('../security/users'), import('../auth/sso'), import('../auth/oidc'), import('../security/rateLimit')]);
  bootstrapSecurity();
  const { createApp } = await import('../app');
  const { TelemetryEngine } = await import('../telemetry/engine');
  const { MockMetricsProvider } = await import('../providers/mockMetricsProvider');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  server = http.createServer(createApp({ metrics: new MockMetricsProvider(new TelemetryEngine()), notifications: new MockNotificationsProvider() })).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  provider.close();
  db.closeDb();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const wanted = (over: Record<string, unknown> = {}) => ({
  enabled: true, name: 'Authentik', issuer: idp.url, clientId: 'nexora', scopes: 'openid profile email', origin: base, groupsClaim: 'groups',
  rules: [{ by: 'group', value: 'lab-admins', role: 'ADMIN' }, { by: 'group', value: 'lab', role: 'VIEWER' }], otherwise: null, createUsers: true, passwords: 'everybody', ...over,
});

beforeEach(() => {
  Object.assign(idp, { claims: { preferred_username: 'maria', name: 'Maria Cruz', groups: ['lab'] }, userinfo: null, header: {}, sign: null, jwks: null, discovery: {}, tokenRequests: [], requests: [] });
  oidc.forgetProvider();
  for (const u of users.listUsers()) if (u.username !== 'admin') users.deleteUser(u.id);
  db.getDb().prepare('DELETE FROM sso_identities').run();
  settings.setSetting('sso.config', JSON.stringify(wanted()));
  settings.setSetting('sso.clientSecret', 's3cret&more');
  for (const k of ['sso:127.0.0.1', 'login:127.0.0.1', 'lock:127.0.0.1:admin']) limits.clear(k);
});

type Jar = Record<string, string>;
async function call(method: string, at: string, jar: Jar = {}, body?: unknown) {
  const res = await fetch(at.startsWith('http') ? at : base + at, {
    method, redirect: 'manual',
    headers: { 'content-type': 'application/json', cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(jar.csrf && { 'x-csrf-token': jar.csrf }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const c of res.headers.getSetCookie()) {
    const [name, value] = c.split(';')[0].split('=');
    jar[name] = value;
  }
  const text = await res.text();
  return { status: res.status, to: res.headers.get('location') ?? '', cookies: res.headers.getSetCookie(), json: text.startsWith('{') ? JSON.parse(text) : null };
}

/** What the provider's page does: the person agrees, and the browser comes back with a code. */
function agree(to: string): string {
  const asked = new URL(to).searchParams;
  const code = crypto.randomUUID();
  idp.codes.set(code, asked);
  return `${asked.get('redirect_uri')}?${new URLSearchParams({ code, state: asked.get('state')! })}`;
}

async function signIn(jar: Jar = {}, to = '/hosts') {
  const away = await call('GET', `/api/auth/sso/start?to=${encodeURIComponent(to)}`, jar);
  assert.equal(away.status, 302);
  return { ...(await call('GET', agree(away.to), jar)), jar };
}
async function withPassword(name = 'admin', password = ADMIN_PASSWORD): Promise<Jar> {
  const jar: Jar = {};
  const r = await call('POST', '/api/auth/login', jar, { username: name, password });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return jar;
}
const me = async (jar: Jar) => (await call('GET', '/api/auth/me', jar)).json?.user;

describe('signing in with a provider', () => {
  it('sends the browser there with everything that ties the answer to it', async () => {
    const jar: Jar = {};
    const { to, cookies } = await call('GET', '/api/auth/sso/start?to=/hosts', jar);
    const url = new URL(to);
    assert.equal(url.origin + url.pathname, `${idp.url}/authorize`);
    const q = Object.fromEntries(url.searchParams);
    assert.deepEqual({ response_type: q.response_type, client_id: q.client_id, redirect_uri: q.redirect_uri, scope: q.scope, method: q.code_challenge_method }, { response_type: 'code', client_id: 'nexora', redirect_uri: `${base}/api/auth/sso/callback`, scope: 'openid profile email', method: 'S256' });
    for (const k of ['state', 'nonce', 'code_challenge']) assert.ok(q[k].length >= 43, k);
    assert.match(cookies.find((c) => c.startsWith('nexora_sso='))!, /HttpOnly; SameSite=Lax/);
  });

  it('makes an account with the role of the group, and opens the page that was asked for', async () => {
    const { status, to, jar } = await signIn();
    assert.deepEqual([status, to], [302, '/hosts']);
    const user = await me(jar);
    assert.deepEqual([user.username, user.name, user.role, user.hasPassword], ['maria', 'Maria Cruz', 'VIEWER', false]);
    const [{ form, auth }] = idp.tokenRequests;
    assert.equal(auth, `Basic ${Buffer.from('nexora:s3cret%26more').toString('base64')}`);
    assert.equal(form.get('client_secret'), null);

    // The next time it is the same account, with the role of today
    idp.claims.groups = ['lab', 'lab-admins'];
    idp.claims.preferred_username = 'maria.cruz';
    const again = await signIn();
    assert.deepEqual([(await me(again.jar)).id, (await me(again.jar)).role], [user.id, 'ADMIN']);
  });

  it('asks the userinfo endpoint for groups the ID token leaves out', async () => {
    delete idp.claims.groups;
    idp.userinfo = { sub: 'u-1', groups: ['lab-admins'], preferred_username: 'someone-else' };
    const { jar } = await signIn();
    assert.deepEqual([(await me(jar)).role, (await me(jar)).username], ['ADMIN', 'maria']);
    idp.userinfo = { sub: 'u-2', groups: ['lab-admins'] };
    assert.equal((await signIn()).to, '/login?sso=failed', 'about somebody else');
  });

  it('keeps out whoever has no role, is not known or is disabled', async () => {
    idp.claims.groups = ['family'];
    assert.equal((await signIn()).to, '/login?sso=no_role');
    idp.claims.groups = ['lab'];
    const { jar } = await signIn();
    users.updateUser((await me(jar)).id, { disabled: true });
    assert.equal((await signIn()).to, '/login?sso=disabled');
    settings.setSetting('sso.config', JSON.stringify(wanted({ createUsers: false })));
    idp.claims.sub = 'u-9';
    assert.equal((await signIn()).to, '/login?sso=unknown');
  });

  it('never lets anybody into an account because of its name or address', async () => {
    users.updateUser(users.getUserByUsername('admin')!.id, { email: 'boss@example.com' });
    Object.assign(idp.claims, { preferred_username: 'admin', email: 'boss@example.com', email_verified: true, groups: ['lab-admins'] });
    const { to, jar } = await signIn();
    assert.equal(to, '/login?sso=taken');
    assert.equal(await me(jar), undefined);
  });

  it('goes by an address only when the provider has checked it', async () => {
    settings.setSetting('sso.config', JSON.stringify(wanted({ rules: [{ by: 'email', value: '@example.com', role: 'OPERATOR' }, { by: 'email', value: 'maria@example.com', role: 'ADMIN' }] })));
    const role = (claims: Claims) => sso.roleFor({ iss: 'x', sub: 'y', ...claims }, sso.ssoSettings());
    assert.equal(role({ email: 'Maria@Example.com', email_verified: true }), 'ADMIN');
    assert.equal(role({ email: 'other@example.com', email_verified: true }), 'OPERATOR');
    assert.equal(role({ email: 'maria@example.com' }), null);
    assert.equal(role({ email: 'maria@example.com.evil.test', email_verified: true }), null);
    assert.equal(role({ email: 'maria@evilexample.com', email_verified: true }), null);
  });

  it('never takes the last super administrator down', async () => {
    const { jar } = await signIn();
    const { id } = await me(jar);
    users.updateUser(id, { role: 'SUPER_ADMIN' });
    const admin = users.getUserByUsername('admin')!;
    users.updateUser(admin.id, { disabled: true });
    try {
      await signIn();
      assert.equal(users.getUserById(id)!.role, 'SUPER_ADMIN');
    } finally {
      users.updateUser(admin.id, { disabled: false });
    }
    await signIn();
    assert.equal(users.getUserById(id)!.role, 'VIEWER');
  });

  it('only goes on to its own pages', async () => {
    for (const bad of ['//evil.test', '/\\evil.test', 'https://evil.test', '/\tevil', '/api/auth/logout']) assert.equal((await signIn({}, bad)).to, '/', bad);
  });
});

describe('answers that must not count', () => {
  const refused = async (why: string) => {
    const { to, jar } = await signIn();
    assert.equal(to, '/login?sso=failed', why);
    assert.equal(await me(jar), undefined, why);
  };

  it('refuses ID tokens that are not what they should be', async () => {
    const cases: Array<[string, Claims]> = [
      ['somebody else made it', { iss: 'https://evil.test' }],
      ['for another application', { aud: 'other' }],
      ['for several, without saying which', { aud: ['nexora', 'other'] }],
      ['another one asked for it', { azp: 'other' }],
      ['expired', { exp: now() - 120 }],
      ['from the future', { iat: now() + 600 }],
      ['another sign-in', { nonce: 'x' }],
      ['nobody', { sub: '' }],
    ];
    const claims = { ...idp.claims };
    for (const [why, over] of cases) {
      idp.claims = { ...claims, ...over };
      await refused(why);
    }
  });

  it('refuses signatures nobody can trust', async () => {
    const other = pair();
    idp.sign = (input) => crypto.sign('sha256', Buffer.from(input), other.privateKey);
    await refused('another key');
    idp.header = { alg: 'none' };
    idp.sign = () => Buffer.alloc(0);
    await refused('no signature');
    // The public key is known to everybody, so it must not work as a shared secret
    idp.header = { alg: 'HS256' };
    idp.sign = (input) => crypto.createHmac('sha256', key.publicKey.export({ type: 'spki', format: 'pem' })).update(input).digest();
    await refused('the public key as a secret');
    idp.header = { crit: ['b64'] };
    idp.sign = null;
    await refused('an extension nobody knows');
    idp.header = {};
    const short = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    idp.jwks = [{ ...short.publicKey.export({ format: 'jwk' }), kid }];
    idp.sign = (input) => crypto.sign('sha256', Buffer.from(input), short.privateKey);
    oidc.forgetProvider();
    await refused('a short key');
  });

  it('knows elliptic curves too, and follows a change of keys', async () => {
    const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    idp.jwks = [{ ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec' }];
    idp.header = { alg: 'ES256', kid: 'ec' };
    idp.sign = (input) => crypto.sign('sha256', Buffer.from(input), { key: ec.privateKey, dsaEncoding: 'ieee-p1363' });
    assert.equal((await signIn()).to, '/hosts');
    Object.assign(idp, { jwks: null, header: {}, sign: null });
    [key, kid] = [pair(), 'two'];
    // Asked again at most every 30 seconds, whatever names somebody makes up
    await refused('too soon to ask again');
    oidc.forgetProvider();
    assert.equal((await signIn()).to, '/hosts');
  });

  it('works once, and only in the browser that left', async () => {
    const jar: Jar = {};
    const back = agree((await call('GET', '/api/auth/sso/start', jar)).to);
    assert.equal((await call('GET', back)).to, '/login?sso=expired', 'without the cookie');
    assert.equal((await call('GET', back, { nexora_sso: 'x'.repeat(32) })).to, '/login?sso=expired', 'with another one');
    assert.equal((await call('GET', back, jar)).to, '/');
    assert.equal((await call('GET', back, { nexora_sso: jar.nexora_sso })).to, '/login?sso=expired', 'a second time');
    assert.equal((await call('GET', '/api/auth/sso/callback?code=a&state=b', jar)).to, '/login?sso=expired');
  });

  it('says so when the provider or the person said no, without repeating their words', async () => {
    const jar: Jar = {};
    const { to } = await call('GET', '/api/auth/sso/start', jar);
    const state = new URL(to).searchParams.get('state');
    const back = await call('GET', `/api/auth/sso/callback?state=${state}&error=access_denied&error_description=%3Cb%3Ecall%20555%3C/b%3E`, jar);
    assert.equal(back.to, '/login?sso=denied');
  });

  it('notices an answer from another provider', async () => {
    idp.discovery = { authorization_response_iss_parameter_supported: true };
    await refused('no name although it promised one');
    const jar: Jar = {};
    const back = agree((await call('GET', '/api/auth/sso/start', jar)).to);
    assert.equal((await call('GET', `${back}&iss=https%3A%2F%2Fevil.test`, jar)).to, '/login?sso=failed');
    const good = agree((await call('GET', '/api/auth/sso/start', jar)).to);
    assert.equal((await call('GET', `${good}&iss=${encodeURIComponent(idp.url)}`, jar)).to, '/');
  });
});

describe('accounts with and without a password', () => {
  it('connects an account that exists, after its owner confirmed it', async () => {
    const jar = await withPassword();
    assert.equal((await call('POST', '/api/auth/sso/link', jar)).json.error, 'step_up_required');
    await call('POST', '/api/auth/step-up', jar, { password: ADMIN_PASSWORD });
    const { json } = await call('POST', '/api/auth/sso/link', jar);
    // A stranger's browser can't finish what somebody else began
    const stolen = agree(json.url);
    assert.equal((await call('GET', stolen, { nexora_sso: jar.nexora_sso })).to, '/login?sso=expired');
    const back = await call('GET', agree((await call('POST', '/api/auth/sso/link', jar)).json.url), jar);
    assert.equal(back.to, '/settings?tab=account&sso=linked');

    // From now on it leads into that account, and its role stays what Nexora says
    const { jar: other } = await signIn();
    assert.deepEqual([(await me(other)).username, (await me(other)).role], ['admin', 'SUPER_ADMIN']);
    assert.equal((await call('GET', '/api/auth/sso/me', jar)).json.identity.label, 'maria');
    assert.equal((await call('DELETE', '/api/auth/sso/link', jar)).status, 200);
    assert.notEqual((await me((await signIn()).jar)).username, 'admin');
  });

  it('confirms delicate things by signing in again, and only then', async () => {
    const { jar } = await signIn();
    assert.equal((await call('GET', '/api/auth/step-up', jar)).json.method, 'sso');
    assert.equal((await call('POST', '/api/auth/step-up', jar, { password: '' })).status, 400);
    const again = async (claims: Claims) => {
      const { json } = await call('POST', '/api/auth/sso/step-up', jar);
      const q = new URL(json.url).searchParams;
      assert.deepEqual([q.get('prompt'), q.get('max_age')], ['login', '0']);
      idp.claims = { ...idp.claims, auth_time: undefined, ...claims };
      return (await call('GET', agree(json.url), jar)).to;
    };
    assert.equal(await again({}), '/confirmed?failed', 'the provider does not say when');
    assert.equal(await again({ auth_time: now() - 3_600 }), '/confirmed?failed', 'an hour ago');
    assert.equal(await again({ auth_time: now(), sub: 'u-2' }), '/confirmed?failed', 'somebody else');
    assert.equal((await call('GET', '/api/auth/step-up', jar)).json.until, null);
    assert.equal(await again({ auth_time: now(), sub: 'u-1' }), '/confirmed');
    assert.ok((await call('GET', '/api/auth/step-up', jar)).json.until > Date.now());

    // With that, an authenticator app can be connected. A password can't: the provider should stay in charge
    assert.equal((await call('POST', '/api/auth/2fa/setup', jar, {})).status, 200);
    assert.equal((await call('POST', '/api/auth/change-password', jar, { newPassword: 'Some#Good9Pass' })).json.error, 'no_password');
    assert.equal((await call('DELETE', '/api/auth/sso/link', jar)).json.error, 'no_password');
  });

  it('has no password anybody could guess or recover', async () => {
    await signIn();
    for (const password of ['', 'null', 'undefined']) assert.notEqual((await call('POST', '/api/auth/login', {}, { username: 'maria', password })).status, 200);
    assert.deepEqual((await call('POST', '/api/auth/recovery/start', {}, { username: 'maria' })).json, { methods: [] });
  });

  it('can close the password sign-in, except for super administrators', async () => {
    users.createUser({ username: 'pat', role: 'ADMIN', password: ADMIN_PASSWORD });
    settings.setSetting('sso.config', JSON.stringify(wanted({ passwords: 'super_admins' })));
    assert.deepEqual((await call('GET', '/api/auth/options')).json, { sso: { name: 'Authentik', origin: base }, passwords: 'super_admins', guests: false, guestScopes: [] });
    const refused = await call('POST', '/api/auth/login', {}, { username: 'pat', password: ADMIN_PASSWORD });
    assert.deepEqual([refused.status, refused.json.error], [403, 'sso_only']);
    assert.equal((await call('POST', '/api/auth/login', {}, { username: 'pat', password: 'wrong' })).json.error, 'invalid_credentials');
    await withPassword();
  });
});

describe('settings', () => {
  const proven = async () => {
    const jar = await withPassword();
    await call('POST', '/api/auth/step-up', jar, { password: ADMIN_PASSWORD });
    return jar;
  };

  it('are for super administrators who confirmed it, and never show the secret', async () => {
    const jar = await withPassword();
    assert.equal((await call('PUT', '/api/auth/sso/settings', jar, wanted())).json.error, 'step_up_required');
    const shown = await call('GET', '/api/auth/sso/settings', jar);
    assert.equal(shown.json.hasSecret, true);
    assert.equal(shown.json.callback, `${base}/api/auth/sso/callback`);
    assert.ok(!JSON.stringify(shown.json).includes('s3cret'));
    const stored = db.getDb().prepare("SELECT value FROM settings WHERE key = 'sso.clientSecret'").get() as { value: string };
    assert.ok(!stored.value.includes('s3cret'));
    users.createUser({ username: 'pat', role: 'ADMIN', password: ADMIN_PASSWORD });
    const pat = await withPassword('pat');
    assert.equal((await call('GET', '/api/auth/sso/settings', pat)).status, 403);
    assert.equal((await call('PUT', '/api/auth/sso/settings', pat, wanted())).status, 403);
  });

  it('are only switched on when the provider answers as it should', async () => {
    const jar = await proven();
    const put = (over: Record<string, unknown>) => call('PUT', '/api/auth/sso/settings', jar, wanted(over));
    assert.equal((await put({ name: 'Keycloak' })).status, 200);
    assert.match((await put({ issuer: 'http://sso.example.com' })).json.message, /https/);
    assert.match((await put({ issuer: 'http://127.0.0.1:1' })).json.message, /can't be reached/);
    assert.match((await put({ issuer: 'http://169.254.169.254' })).json.message, /https/);
    assert.match((await put({ issuer: 'https://169.254.169.254' })).json.message, /does not send anything/);
    assert.match((await put({ origin: `${base}/nexora` })).json.message, /only its beginning/);
    assert.match((await put({ scopes: 'profile' })).json.message, /openid/);
    assert.equal((await put({ otherwise: 'ADMIN' })).status, 400, 'nobody is an administrator by default');
    idp.discovery = { issuer: 'https://other.example.com' };
    assert.match((await put({})).json.message, /calls itself "https:\/\/other/);
    idp.discovery = { id_token_signing_alg_values_supported: ['HS256'] };
    assert.match((await put({})).json.message, /Signing Key/);
    assert.equal(sso.ssoSettings().name, 'Keycloak', 'what did not work was not stored');
    assert.equal((await put({ enabled: false, issuer: '' })).status, 200, 'a draft may be incomplete');
    assert.equal((await call('GET', '/api/auth/sso/start')).to, '/login?sso=unavailable');
  });

  it('do not let everybody with a Google account in', () => {
    const google = { ...sso.ssoSettings(), ...wanted({ issuer: 'https://accounts.google.com', otherwise: 'VIEWER' }) } as import('../auth/sso').SsoSettings;
    assert.match(sso.ssoProblem(google)!, /Everybody has a Google account/);
    assert.equal(sso.ssoProblem({ ...google, otherwise: null }), null);
  });
});
