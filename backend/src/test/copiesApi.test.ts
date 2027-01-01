import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-copies-api-'));
const ADMIN_PASSWORD = 'Zq7!mN4pRt9W';
const OTHER_PASSWORD = 'Vb5!kL8wQx2C';
Object.assign(process.env, {
  DATA_DIR: path.join(root, 'data'), MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: ADMIN_PASSWORD,
  SECRET_ENCRYPTION_KEY: '', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '', SMTP_HOST: '',
});

interface Jar { cookie: string; csrf: string }
let db: typeof import('../db/database');
let settings: typeof import('../security/settings');
let store: typeof import('../copies/store');
let server: http.Server;
let outside: http.Server;
const pings: string[] = [];
let answerWith = 200;
let base = '';
let owner: Jar;
let admin: Jar;
let viewer: Jar;

async function call(method: string, p: string, jar: Jar | null, body?: unknown) {
  const res = await fetch(`${base}/api/copies${p}`, { method, headers: { 'content-type': 'application/json', ...(jar && { cookie: jar.cookie, 'x-csrf-token': jar.csrf }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, json: (text.startsWith('{') ? JSON.parse(text) : null) as any };
}
async function login(username: string, password: string): Promise<Jar> {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200);
  const jar = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return { cookie: jar.join('; '), csrf: decodeURIComponent(jar.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '') };
}
async function prove(jar: Jar): Promise<void> {
  const { sha256 } = await import('../security/crypto');
  const { noteStepUp } = await import('../security/session');
  noteStepUp(sha256(decodeURIComponent(/homelab_session=([^;]+)/.exec(jar.cookie)![1])));
}
const settled = async (id: string) => {
  const { busyWith } = await import('../copies/engine');
  for (let i = 0; i < 200 && busyWith(id); i++) await new Promise((r) => setTimeout(r, 25));
  return store.getStorage(id)!;
};
const audits = () => (db.getDb().prepare(`SELECT action FROM audit_logs WHERE action LIKE 'copies.%' OR action LIKE 'heartbeat.%' ORDER BY rowid`).all() as Array<{ action: string }>).map((a) => a.action);

before(async () => {
  db = await import('../db/database');
  settings = await import('../security/settings');
  store = await import('../copies/store');
  (await import('../security/boot')).bootstrapSecurity();
  settings.setSetting('security.twoFactorEnabled', 'false');
  const { createUser } = await import('../security/users');
  createUser({ username: 'second', role: 'ADMIN', password: OTHER_PASSWORD, name: 'Second' });
  createUser({ username: 'looker', role: 'VIEWER', password: OTHER_PASSWORD, name: 'Looker' });
  const { createApp } = await import('../app');
  const provider = { getServers: () => [], getServer: () => undefined, getGlobalHealth: () => ({}), getClusters: () => [], getNetwork: () => ({ nodes: [], links: [] }), getQuickStats: () => [] };
  server = http.createServer(createApp({ metrics: provider as never, notifications: {} as never }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  outside = http.createServer((req, res) => {
    pings.push(`${req.method} ${req.url}`);
    res.writeHead(answerWith).end('OK');
  });
  await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
  owner = await login('admin', ADMIN_PASSWORD);
  admin = await login('second', OTHER_PASSWORD);
  viewer = await login('looker', OTHER_PASSWORD);
});
after(() => {
  server.close();
  outside.close();
  db.closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('/api/copies', () => {
  const nas = path.join(root, 'nas');
  const input = (over: object = {}) => ({ name: 'NAS', kind: 'folder', config: { path: nas }, ...over });
  let id = '';
  let code = '';

  it('is closed to everybody who has no business there', async () => {
    assert.equal((await call('GET', '', null)).status, 401);
    assert.equal((await call('GET', '', viewer)).status, 403);
    assert.equal((await call('POST', '/storages', viewer, input())).status, 403);
    assert.equal((await call('POST', '/storages', admin, input())).json.error, 'step_up_required');
    assert.equal((await call('POST', '/recovery-code', owner)).json.error, 'step_up_required');
    await prove(admin);
    await prove(owner);
    // The code opens every account there is, so it is for who has them all anyway
    assert.equal((await call('POST', '/recovery-code', admin)).status, 403);
    assert.equal((await call('GET', '/recovery-kit', admin)).status, 403);
  });

  it('wants a recovery code before the first storage', async () => {
    fs.mkdirSync(nas);
    assert.equal((await call('POST', '/storages', admin, input())).json.error, 'recovery_code_needed');
    const made = await call('POST', '/recovery-code', owner);
    assert.equal(made.status, 201);
    code = made.json.code;
    const seen = await call('GET', '', admin);
    assert.ok(seen.json.recoveryAt > 0);
    assert.ok(!seen.text.includes(code));
  });

  it('takes a storage only if it works, and copies at once', async () => {
    const bad = await call('POST', '/storages', admin, input({ config: { path: path.join(root, 'nope') } }));
    assert.equal(bad.status, 422);
    assert.match(bad.json.message, /Is it mounted/);
    assert.equal((await call('POST', '/storages', admin, input({ plan: { everySeconds: 5 } }))).status, 400);
    assert.equal((await call('POST', '/storages', admin, input({ plan: { everySeconds: 30, surprise: 1 } }))).status, 400);
    assert.equal(store.listStorages().length, 0);
    const good = await call('POST', '/storages', admin, input());
    assert.equal(good.status, 201, good.text);
    id = good.json.storage.id;
    assert.equal(good.json.storage.plan.everySeconds, 600);
    assert.equal(good.json.storage.state.sameDisk, true);
    const s = await settled(id);
    assert.equal(s.state.error, undefined);
    assert.ok(s.state.okAt && s.state.testedAt && !s.state.testError);
    assert.deepEqual(fs.readdirSync(path.join(nas, `nexora-${store.labId()}`)).filter((f) => !f.endsWith('.nxcopy')), ['recovery.json']);
  });

  it('never shows a login, and keeps it for its address only', async () => {
    const config = { endpoint: 'http://127.0.0.1:9', bucket: 'bucket', accessKeyId: 'KEYID' };
    const made = await call('POST', '/storages', admin, { name: 'Cloud', kind: 's3', enabled: false, config, secrets: { secretAccessKey: 'hush-hush' } });
    assert.equal(made.status, 201, made.text);
    const cloud = made.json.storage.id;
    assert.deepEqual(made.json.storage.secretFields, ['secretAccessKey']);
    assert.ok(!(await call('GET', '', owner)).text.includes('hush'));
    assert.ok(!JSON.stringify(db.getDb().prepare('SELECT * FROM copy_storages').all()).includes('hush'));
    const renamed = await call('PUT', `/storages/${cloud}`, admin, { name: 'Bucket', kind: 's3', enabled: false, config });
    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual(store.secretsOf(cloud), { secretAccessKey: 'hush-hush' });
    const moved = await call('PUT', `/storages/${cloud}`, admin, { name: 'Bucket', kind: 's3', enabled: false, config: { ...config, endpoint: 'http://127.0.0.1:10' } });
    assert.equal(moved.status, 400);
    assert.match(moved.json.message, /secretAccessKey/);

    const { rotateSecrets } = await import('../security/secrets');
    rotateSecrets();
    assert.deepEqual(store.secretsOf(cloud), { secretAccessKey: 'hush-hush' });
    assert.equal((await call('DELETE', `/storages/${cloud}`, admin)).status, 200);
  });

  it('gives the kit to the owner, and the code opens it', async () => {
    const kit = await call('GET', '/recovery-kit', owner);
    const { openKit } = await import('../copies/recovery');
    assert.equal(openKit(kit.text, code).key, store.copyKey().toString('hex'));
  });

  it('shows the copies, and brings one back only for the owner', async () => {
    const { copies } = (await call('GET', `/storages/${id}/copies`, admin)).json;
    assert.equal(copies.length, 1);
    assert.equal((await call('POST', `/storages/${id}/restore`, admin, { name: copies[0].name })).status, 403);
    const gone = await call('POST', `/storages/${id}/restore`, owner, { name: 'nope' });
    assert.equal(gone.status, 422);
    assert.match(gone.json.message, /not there any more/);
  });

  it('tells a service outside that Nexora is alive', async () => {
    const address = `http://127.0.0.1:${(outside.address() as AddressInfo).port}/secret-id?status=up&msg=OK`;
    assert.equal((await call('PUT', '/heartbeat', admin, { url: 'nonsense' })).status, 400);
    answerWith = 404;
    assert.equal((await call('PUT', '/heartbeat', admin, { url: address })).status, 422);
    answerWith = 200;
    const set = await call('PUT', '/heartbeat', admin, { url: address });
    assert.equal(set.status, 200, set.text);
    assert.ok(!(await call('GET', '', owner)).text.includes('secret-id'));
    assert.deepEqual([...new Set(pings)], ['GET /secret-id?status=up&msg=OK']);
    assert.equal((await call('PUT', '/heartbeat', admin, { url: '' })).json.heartbeat.set, false);
  });

  it('writes down what was done', () => {
    assert.deepEqual([...new Set(audits())], ['copies.recovery_code.created', 'copies.storage.added', 'copies.storage.updated', 'copies.storage.removed', 'copies.recovery_kit.downloaded', 'copies.restore', 'heartbeat.updated']);
  });
});
