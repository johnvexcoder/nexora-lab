/**
 * Who may change what guards Nexora, and what people who aren't signed in get
 * to see. Against the whole app with demo data.
 */
import './tempData';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import WebSocket from 'ws';

process.env.MOCK_MODE = 'false';
const PASSWORD = 'Correct-Horse-42';

let settings: typeof import('../security/settings');
let users: typeof import('../security/users');
let crypto: typeof import('../security/crypto');
let rate: typeof import('../security/rateLimit');
let db: typeof import('../db/database');
let server: http.Server;
let base = '';
type Jar = { cookie: string; csrf: string };
const nobody: Jar = { cookie: '', csrf: '' };
let root: Jar;
let admin: Jar;
let viewer: Jar;

async function api(method: string, p: string, body?: unknown, who: Jar = root, headers: Record<string, string> = {}): Promise<{ status: number; json: any; cookies: string[] }> {
  const res = await fetch(base + p, { method, headers: { cookie: who.cookie, 'x-csrf-token': who.csrf, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null), cookies: res.headers.getSetCookie().map((c) => c.split(';')[0]) };
}

async function signIn(username: string, password = PASSWORD): Promise<Jar> {
  const { status, json, cookies } = await api('POST', '/api/auth/login', { username, password }, nobody);
  assert.equal(status, 200, JSON.stringify(json));
  return { cookie: cookies.join('; '), csrf: json.session.csrf };
}
const prove = (who: Jar) => api('POST', '/api/auth/step-up', { password: PASSWORD }, who);
const put = (values: Record<string, unknown>, who: Jar = root) => api('PUT', '/api/admin/settings', { settings: values }, who);
const token = async (who: Jar, name: string): Promise<string> => {
  await prove(who);
  const { status, json } = await api('POST', '/api/tokens', { name, scopes: ['read'], days: 30 }, who);
  assert.ok(status < 300, JSON.stringify(json));
  return json.token;
};
const works = async (t: string) => (await api('GET', '/api/servers', undefined, nobody, { authorization: `Bearer ${t}` })).status;

before(async () => {
  settings = await import('../security/settings');
  users = await import('../security/users');
  crypto = await import('../security/crypto');
  rate = await import('../security/rateLimit');
  db = await import('../db/database');
  settings.seedDefaultSettings();
  settings.setSetting('security.loginRateLimitPerMinute', '1000');
  for (const [username, role] of [['root', 'SUPER_ADMIN'], ['adam', 'ADMIN'], ['vera', 'VIEWER'], ['olga', 'OPERATOR']] as const) users.createUser({ username, role, password: PASSWORD });

  const { createApp } = await import('../app');
  const { MockMetricsProvider } = await import('../providers/mockMetricsProvider');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  const { TelemetryEngine } = await import('../telemetry/engine');
  const { attachWebSocket } = await import('../ws');
  const metrics = new MockMetricsProvider(new TelemetryEngine());
  const broadcaster = { onTick: () => undefined, onNotifications: () => undefined };
  server = http.createServer(createApp({ metrics, notifications: new MockNotificationsProvider() }));
  attachWebSocket(server, broadcaster, metrics);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [root, admin, viewer] = [await signIn('root'), await signIn('adam'), await signIn('vera')];
});

after(() => server.close());

describe('settings that guard Nexora', () => {
  it('takes only values that make sense, and all of them or none', async () => {
    for (const bad of [{ 'security.maxLoginAttempts': 'many' }, { 'security.maxLoginAttempts': 0 }, { 'security.sessionTimeoutMinutes': -5 }, { 'access.guest.scopes': 'cpu' }, { 'security.readOnly': 'perhaps' }, { 'sso.config': '{}' }, { 'push.privateKey': 'x' }]) {
      const { status, json } = await put({ 'security.lockoutMinutes': 33, ...bad });
      assert.notEqual(status, 500, JSON.stringify(bad));
      assert.ok(status === 400 || (status === 200 && json.invalid?.length > 0), `${JSON.stringify(bad)}: ${status}`);
      if (status === 400) assert.notEqual(settings.getSetting('security.lockoutMinutes'), '33');
      settings.setSetting('security.lockoutMinutes', '15');
    }
    assert.equal((await put({ 'security.lockoutMinutes': 20 })).status, 200);
    assert.equal(settings.getIntSetting('security.lockoutMinutes', 0), 20);
  });

  it('lets only a super administrator who has just proven it touch the mail server, two-factor sign-in and the log', async () => {
    for (const change of [{ 'security.smtpHost': 'mail.example.com' }, { 'security.auditEnabled': 'false' }, { 'security.twoFactorEnabled': 'false' }]) {
      const key = Object.keys(change)[0];
      settings.setSetting(key, key === 'security.smtpHost' ? '' : 'true');
      await prove(admin);
      assert.equal((await put(change, admin)).status, 403, key);
      const again = await signIn('root');
      assert.deepEqual([(await put(change, again)).json.error], ['step_up_required'], key);
      await prove(again);
      assert.equal((await put(change, again)).status, 200, key);
    }
    settings.setSetting('security.auditEnabled', 'true');
  });

  it('never sends the mail password to another server', async () => {
    await prove(root);
    settings.setSetting('security.smtpPassword', 'given-for-one');
    await put({ 'security.smtpHost': 'mail.elsewhere.example' });
    assert.equal(settings.getSetting('security.smtpPassword'), '');
    settings.setSetting('security.smtpPassword', 'given-for-one');
    await put({ 'security.smtpHost': 'mail.third.example', 'security.smtpPassword': settings.SECRET_MASK });
    assert.equal(settings.getSetting('security.smtpPassword'), '');
    await put({ 'security.smtpHost': 'mail.fourth.example', 'security.smtpPassword': 'for-the-fourth' });
    assert.equal(settings.getSetting('security.smtpPassword'), 'for-the-fourth');
  });

  it('keeps what guards it when an old state is restored', async () => {
    const { captureSnapshot, restoreSnapshot, listSnapshots } = await import('../services/snapshots');
    settings.setSetting('security.smtpHost', 'old.example.com');
    settings.setSetting('security.auditEnabled', 'false');
    settings.setSetting('security.lockoutMinutes', '44');
    captureSnapshot('test', 'root');
    settings.setSetting('security.smtpHost', 'new.example.com');
    settings.setSetting('security.auditEnabled', 'true');
    settings.setSetting('security.lockoutMinutes', '15');
    restoreSnapshot(listSnapshots()[0].id, 'root');
    assert.deepEqual([settings.getSetting('security.smtpHost'), settings.getSetting('security.auditEnabled'), settings.getSetting('security.lockoutMinutes')], ['new.example.com', 'true', '44']);
  });
});

describe('the audit log', () => {
  it('can not be flooded by strangers, and forgets what is old', async () => {
    const { audit, purgeAudit } = await import('../security/audit');
    const count = () => (db.getDb().prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'test.flood'").get() as { n: number }).n;
    for (let i = 0; i < 100; i++) audit({ ts: Date.now(), ip: '203.0.113.7', action: 'test.flood', result: 'failure' });
    assert.ok(count() <= 30, String(count()));
    audit({ ts: Date.now(), ip: '203.0.113.7', userId: 'x', username: 'root', action: 'test.flood', result: 'success' });
    assert.equal(count(), 31);
    settings.setSetting('security.auditDays', '10');
    db.getDb().prepare("UPDATE audit_logs SET ts = ? WHERE action = 'test.flood'").run(Date.now() - 11 * 86_400_000);
    purgeAudit();
    assert.equal(count(), 0);
  });
});

describe('an account that may have been in other hands', () => {
  beforeEach(() => {
    for (const k of ['confirm', 'step-up']) for (const u of users.listUsers()) rate.clear(`${k}:${u.id}`);
  });

  it('loses its tokens and sessions when an administrator gives it a new password', async () => {
    const olga = await signIn('olga');
    const t = await token(olga, 'script');
    assert.equal(await works(t), 200);
    await prove(root);
    const { id } = users.getUserByUsername('olga')!;
    assert.equal((await api('PUT', `/api/admin/users/${id}`, { password: 'Another-Horse-43' })).status, 200);
    assert.deepEqual([await works(t), (await api('GET', '/api/auth/me', undefined, olga)).status], [401, 401]);
    users.updateUser(id, { password: PASSWORD });
  });

  it('keeps its programs after an ordinary change, unless they are to go as well', async () => {
    const olga = await signIn('olga');
    const t = await token(olga, 'script');
    const change = (from: string, to: string, more = {}) => api('POST', '/api/auth/change-password', { currentPassword: from, newPassword: to, ...more }, olga);
    assert.equal((await change(PASSWORD, 'Another-Horse-43')).status, 200);
    assert.equal(await works(t), 200);
    assert.equal((await change('Another-Horse-43', PASSWORD, { everything: true })).status, 200);
    assert.equal(await works(t), 401);
    assert.equal((await api('GET', '/api/auth/me', undefined, olga)).status, 200);
  });

  it('has no use for a token before it has a password of its own', async () => {
    const olga = await signIn('olga');
    const t = await token(olga, 'script');
    const { id } = users.getUserByUsername('olga')!;
    users.updateUser(id, { mustChangePassword: true });
    assert.equal(await works(t), 401);
    users.updateUser(id, { mustChangePassword: false });
    assert.equal(await works(t), 200);
  });

  it('can not get rid of its authenticator app with the password alone', async () => {
    settings.setSetting('security.twoFactorEnabled', 'true');
    const olga = await signIn('olga');
    const { json } = await api('POST', '/api/auth/2fa/setup', { password: PASSWORD }, olga);
    assert.equal((await api('POST', '/api/auth/2fa/verify-setup', { code: crypto.totpFor(json.secret, Date.now() - 30_000) }, olga)).status, 200);
    const off = () => api('POST', '/api/auth/2fa/disable', { password: PASSWORD }, olga);
    assert.equal((await off()).json.error, 'step_up_required');
    assert.equal((await api('POST', '/api/auth/2fa/regenerate-recovery', { password: PASSWORD }, olga)).json.error, 'step_up_required');
    assert.equal((await api('POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Another-Horse-43' }, olga)).json.error, 'step_up_required');
    assert.equal((await api('POST', '/api/auth/step-up', { password: PASSWORD, code: '000000' }, olga)).status, 400);
    // A recovery code does as well, once
    assert.equal((await api('POST', '/api/auth/step-up', { code: json.recoveryCodes[0].toLowerCase() }, olga)).status, 200);
    assert.equal((await off()).status, 200);
    assert.equal(users.hasTotp(users.getUserByUsername('olga')!), false);
  });

  it('stays open to its owner while somebody guesses from many places', async () => {
    const key = 'lock-all:olga';
    for (let i = 0; i < 60; i++) rate.recordLoginFailure(key, 3_600_000);
    db.getDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(users.getUserByUsername('olga')!.id);
    assert.equal((await api('POST', '/api/auth/login', { username: 'Olga', password: PASSWORD }, nobody)).status, 429);
    rate.clear(key);
    await signIn('olga');
    for (let i = 0; i < 60; i++) rate.recordLoginFailure(key, 3_600_000);
    await signIn('olga');
    assert.equal(rate.lockoutRemainingSeconds(key, 60, 60), 0);
  });
});

describe('notes between people', () => {
  const send = (who: Jar, more = {}) => api('POST', '/api/notifications/dispatch-note', { type: 'note', content: 'The disk is full', to: ['root'], ...more }, who);
  beforeEach(() => users.listUsers().forEach((u) => rate.clear(`note:${u.id}`)));

  it('carry the name of who wrote them', async () => {
    assert.equal((await send(viewer, { fromName: 'root' })).status === 200 || (await send(viewer)).status === 200, true);
    const { json } = await api('GET', '/api/notifications?limit=1');
    assert.ok(JSON.stringify(json[0]).includes('vera'), JSON.stringify(json[0]));
  });

  it('alarm everybody only when somebody who responds to alerts writes them', async () => {
    for (const more of [{ to: ['All'] }, { type: 'issue', title: 'Fire', severity: 'critical' }]) {
      assert.equal((await send(viewer, more)).status, 403, JSON.stringify(more));
      assert.equal((await send(root, more)).status, 200, JSON.stringify(more));
    }
  });

  it('are limited', async () => {
    const answers = [];
    for (let i = 0; i < 12; i++) answers.push((await send(viewer)).status);
    assert.deepEqual([answers[0], answers.at(-1)], [200, 429]);
  });
});

describe('guests', () => {
  const scopes = (...names: string[]) => {
    settings.setSetting('access.guest.enabled', 'true');
    settings.setSetting('access.guest.scopes', JSON.stringify(names));
  };
  const get = async (p: string) => api('GET', p, undefined, nobody);

  it('see the figures that are ticked, everywhere the same', async () => {
    scopes('serverStatus', 'cpu');
    const { json: servers } = await get('/api/servers');
    assert.ok(servers.length > 0 && servers.some((s: any) => s.cpu > 0));
    for (const s of servers) {
      assert.deepEqual([s.ramUsedGb, s.diskUsedGb, s.tempC, s.uptimeSeconds, s.spec.ip, s.spec.profile.containers, s.history.ram.length, s.history.disk.length], [0, 0, 0, 0, '', 0, 0, 0]);
      assert.equal(s.containers, undefined);
      assert.ok(!['vm', 'lxc'].includes(s.spec.role) && !s.spec.parentId, `${s.spec.name} runs on another host`);
    }
    const text = JSON.stringify([servers, (await get(`/api/servers/${servers[0].spec.id}`)).json, (await get('/api/stats')).json, (await get('/api/search?q=1')).json, (await get('/api/clusters')).json]);
    assert.deepEqual((await get('/api/search?q=o')).json.actions, [], 'links into the homelab');
    assert.ok((await get('/api/sites')).json.sites.every((s: any) => s.alerts === 0));
    assert.doesNotMatch(text, /\b(?:10|172|192)\.\d+\.\d+\.\d+\b/);
    assert.equal((await get('/api/metrics/query?metric=ram&range=1h')).status, 403);
    assert.equal((await get('/api/metrics/query?metric=cpu&range=1h')).status, 200);
    for (const p of ['/api/network', '/api/docker/containers', '/api/notifications', '/api/logs/search?q=', '/api/alerts/incidents']) assert.ok([401, 403, 404].includes((await get(p)).status), p);
  });

  it('see a map without what is not ticked', async () => {
    scopes('serverStatus', 'ipAddresses');
    const { nodes, links } = (await get('/api/network')).json;
    assert.ok(nodes.length > 0);
    assert.ok(nodes.every((n: any) => !['vm', 'lxc', 'container', 'docker', 'podman', 'kubernetes'].includes(n.type) && n.cpuPercent === undefined && n.tempC === undefined));
    const ids = new Set(nodes.map((n: any) => n.id));
    for (const s of (await api('GET', '/api/servers')).json) if (s.spec.parentId) assert.ok(!ids.has(s.spec.id), s.spec.name);
    assert.ok(links.every((l: any) => ids.has(l.source) && ids.has(l.target)));
    assert.ok((await api('GET', '/api/network')).json.nodes.length > nodes.length);
  });

  it('see nothing during an emergency lock, or once guest mode is off', async () => {
    scopes('serverStatus', 'cpu');
    settings.setSetting('security.emergencyLock', 'true');
    assert.equal((await get('/api/servers')).status, 403);
    settings.setSetting('security.emergencyLock', 'false');
    settings.setSetting('access.guest.enabled', 'false');
    assert.equal((await get('/api/servers')).status, 403);
  });

  it('get the same from the live feed', async () => {
    const refused = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
      ws.on('open', () => (ws.close(), resolve(false)));
      ws.on('error', () => resolve(true));
      ws.on('close', () => resolve(true));
    });
    assert.equal(refused, true);
    const { showSnapshot, viewOf } = await import('../security/view');
    scopes('serverStatus', 'cpu');
    const view = viewOf({ signedIn: false, cookie: undefined }, { getServers: () => [], getClusters: () => [] } as unknown as import('../providers/types').MetricsProvider);
    const m = showSnapshot({ serverId: 'a', cpu: 12, ramUsedGb: 3, diskUsedGb: 4, tempC: 50, uptimeSeconds: 9, load: 1, sensors: [{ name: 'cpu', tempC: 50 }] } as unknown as import('../types').MetricSnapshot, view);
    assert.deepEqual([m.cpu, m.load, m.ramUsedGb, m.diskUsedGb, m.tempC, m.uptimeSeconds, m.sensors], [12, 1, 0, 0, 0, 0, []]);
    settings.setSetting('access.guest.enabled', 'false');
  });
});

describe('files with secrets', () => {
  it('are closed to other people on the machine', async () => {
    const { config } = await import('../config');
    const file = path.join(config.dataDir, 'homelab.db');
    fs.chmodSync(file, 0o644);
    db.closeDb();
    db.getDb();
    assert.equal(fs.statSync(file).mode & 0o077, 0);
  });
});
