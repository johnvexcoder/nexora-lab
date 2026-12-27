import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import type { ServerRuntime } from '../types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-tokens-'));
const ADMIN_PASSWORD = 'Zq7!mN4pRt9W';
const VIEWER_PASSWORD = 'Vb5!kL8wQx2C';

let db: typeof import('../db/database');
let settings: typeof import('../security/settings');
let catalog: typeof import('../api/catalog');
let suggestions: typeof import('../ai/suggestions');

const machine = (id: string, over: Partial<ServerRuntime> = {}): ServerRuntime =>
  ({
    spec: { id, name: id, hostname: `${id}.lan`, role: 'physical', os: 'Debian 13', ip: '192.0.2.7', cpuModel: 'Test', cpuCores: 4, ramTotalGb: 16, diskTotalGb: 100, description: '', profile: { containers: 0 } },
    status: 'online', cpu: 12, ramUsedGb: 4, diskUsedGb: 91, tempC: 44, netUpMbps: 1, netDownMbps: 2, load: 0.5, uptimeSeconds: 7_200, lastSeen: Date.now(), sensors: [], containers: [], ...over,
  }) as unknown as ServerRuntime;
const servers = [machine('nas'), machine('docker', { containers: [{ id: '1', name: 'plex', running: true, image: 'plex:latest' }] })];
const provider = { getServers: () => servers, getServer: (id: string) => servers.find((s) => s.spec.id === id), getGlobalHealth: () => ({ activeAlerts: 0 }), getClusters: () => [], getNetwork: () => ({ nodes: [], links: [] }), getQuickStats: () => [] } as unknown as import('../providers/types').MetricsProvider;

let server: http.Server;
let base = '';
interface Jar { cookie: string; csrf: string }
let admin: Jar;
let viewer: Jar;

async function call(method: string, p: string, o: { jar?: Jar; token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { 'content-type': 'application/json', ...(o.jar && { cookie: o.jar.cookie, 'x-csrf-token': o.jar.csrf }), ...(o.token && { authorization: `Bearer ${o.token}` }), ...o.headers },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  return { status: res.status, headers: res.headers, json: (await res.json().catch(() => null)) as any };
}

async function loginAs(username: string, password: string): Promise<Jar> {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200);
  const jar = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return { cookie: jar.join('; '), csrf: decodeURIComponent(jar.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '') };
}

async function stepUp(jar: Jar): Promise<void> {
  const { sha256 } = await import('../security/crypto');
  const { noteStepUp } = await import('../security/session');
  noteStepUp(sha256(decodeURIComponent(/homelab_session=([^;]+)/.exec(jar.cookie)![1])));
}

const make = async (scopes: string[], o: { jar?: Jar; name?: string; days?: number | null } = {}) => {
  const made = await call('POST', '/api/tokens', { jar: o.jar ?? admin, body: { name: o.name ?? 'test', scopes, days: o.days === undefined ? 30 : o.days } });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  return made.json as { id: string; token: string };
};

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: ADMIN_PASSWORD,
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '', SMTP_HOST: '',
  });
  db = await import('../db/database');
  settings = await import('../security/settings');
  catalog = await import('../api/catalog');
  suggestions = await import('../ai/suggestions');
  const { bootstrapSecurity } = await import('../security/boot');
  const { createApp } = await import('../app');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  const { attachWebSocket } = await import('../ws/index');
  db.getDb();
  bootstrapSecurity();
  const feed = new MockNotificationsProvider();
  server = http.createServer(createApp({ metrics: provider, notifications: feed }));
  attachWebSocket(server, { onTick: () => undefined, onNotifications: () => undefined } as any);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await loginAs('admin', ADMIN_PASSWORD);
  const { createPasswordHash } = await import('../security/crypto');
  const { hash, salt } = createPasswordHash(VIEWER_PASSWORD);
  db.getDb().prepare(`INSERT INTO users (id, username, role, password_hash, password_salt, created_at, updated_at) VALUES ('v1', 'viewer', 'VIEWER', ?, ?, 1, 1)`).run(hash, salt);
  viewer = await loginAs('viewer', VIEWER_PASSWORD);
});

after(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  db?.closeDb?.();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('making tokens', () => {
  it('asks for proof of who you are first', async () => {
    const r = await call('POST', '/api/tokens', { jar: admin, body: { name: 'x', scopes: ['read'], days: 1 } });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'step_up_required');
    await stepUp(admin);
    await stepUp(viewer);
  });

  it('shows a token once and keeps only its hash', async () => {
    const { token, id } = await make(['read'], { name: 'once' });
    assert.match(token, /^nxr_[\w-]{43}$/);
    const list = await call('GET', '/api/tokens', { jar: admin });
    assert.ok(list.json.tokens.some((t: any) => t.id === id && t.name === 'once'));
    assert.ok(!JSON.stringify(list.json).includes(token));
    const stored = JSON.stringify(db.getDb().prepare('SELECT * FROM api_tokens').all());
    assert.ok(!stored.includes(token) && !stored.includes(token.slice(12)));
  });

  it('gives nobody a scope their role has no use for, and an AI agent needs to see', async () => {
    const act = await call('POST', '/api/tokens', { jar: viewer, body: { name: 'x', scopes: ['read', 'act'], days: 1 } });
    assert.equal(act.status, 403);
    const agent = await call('POST', '/api/tokens', { jar: admin, body: { name: 'x', scopes: ['agent'], days: 1 } });
    assert.equal(agent.status, 400);
    assert.equal((await call('POST', '/api/tokens', { jar: admin, body: { name: 'x', scopes: ['root'], days: 1 } })).status, 400);
  });

  it('lets people see and delete only their own, administrators all', async () => {
    const mine = await make(['read'], { jar: viewer, name: 'of viewer' });
    const others = await make(['read'], { name: 'of admin' });
    const seen = (await call('GET', '/api/tokens?all=1', { jar: viewer })).json.tokens;
    assert.deepEqual(seen.map((t: any) => t.owner), ['viewer']);
    assert.equal((await call('DELETE', `/api/tokens/${others.id}`, { jar: viewer })).status, 404);
    assert.ok((await call('GET', '/api/tokens?all=1', { jar: admin })).json.tokens.some((t: any) => t.id === mine.id));
    assert.equal((await call('DELETE', `/api/tokens/${mine.id}`, { jar: admin })).status, 200);
    assert.equal((await call('GET', '/api/servers', { token: mine.token })).status, 401);
  });

  it('can only be asked for with the CSRF proof', async () => {
    const r = await call('POST', '/api/tokens', { jar: { ...admin, csrf: 'wrong' }, body: { name: 'x', scopes: ['read'], days: 1 } });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'csrf');
  });
});

describe('using tokens', () => {
  it('opens what the scope says and nothing else', async () => {
    const { token } = await make(['read']);
    const ok = await call('GET', '/api/servers', { token });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.map((s: any) => s.spec.id), ['nas', 'docker']);
    for (const [method, p] of [['GET', '/api/logs/search'], ['POST', '/api/operate/actions'], ['POST', '/api/alerts/mutes'], ['POST', '/api/mcp']]) {
      const r = await call(method, p, { token, body: method === 'POST' ? {} : undefined });
      assert.equal(r.status, 403, `${method} ${p}`);
    }
  });

  it('never opens what is not in the public API, whatever its scopes and whoever owns it', async () => {
    const { token } = await make([...catalog.SCOPE_IDS]);
    const closed: Array<[string, string]> = [
      ['GET', '/api/tokens'], ['POST', '/api/tokens'], ['GET', '/api/admin/users'], ['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings'], ['POST', '/api/admin/unlock'],
      ['GET', '/api/auth/me'], ['POST', '/api/auth/change-password'], ['GET', '/api/auth/sessions'], ['GET', '/api/operate/terminals'], ['POST', '/api/operate/terminals'],
      ['POST', '/api/operate/runbooks'], ['POST', '/api/operate/runs/1/approve'], ['GET', '/api/boards'], ['POST', '/api/walls'], ['GET', '/api/alerts/channels'], ['POST', '/api/alerts/rules'],
      ['PUT', '/api/sites/x'], ['GET', '/api/ai/connections'], ['POST', '/api/ai/suggestions/x/approve'], ['GET', '/api/servers/../admin/users'], ['GET', '/api/SERVERS'],
    ];
    for (const [method, p] of closed) {
      const r = await call(method, p, { token, body: method === 'GET' ? undefined : {} });
      assert.equal(r.status, 403, `${method} ${p} answered ${r.status}`);
    }
  });

  it('never lets a token do more than its owner', async () => {
    const { token } = await make(['read', 'logs'], { jar: viewer });
    assert.equal((await call('GET', '/api/servers', { token })).status, 200);
    db.getDb().prepare(`UPDATE api_tokens SET scopes = '["read","act"]' WHERE user_id = 'v1'`).run();
    const r = await call('POST', '/api/operate/actions', { token, body: { host: 'docker', action: 'container.restart', args: { name: 'plex' } } });
    assert.equal(r.status, 403);
  });

  it('is the token alone when a session comes with it', async () => {
    const { token } = await make(['read'], { jar: viewer });
    assert.equal((await call('GET', '/api/admin/users', { jar: admin, token })).status, 403);
  });

  it('ends with its time, its owner and the lock', async () => {
    const { token, id } = await make(['read'], { jar: viewer, days: 1 });
    const works = async () => (await call('GET', '/api/servers', { token })).status;
    assert.equal(await works(), 200);
    db.getDb().prepare('UPDATE users SET disabled = 1 WHERE id = ?').run('v1');
    assert.equal(await works(), 401);
    db.getDb().prepare('UPDATE users SET disabled = 0 WHERE id = ?').run('v1');
    settings.setSetting('security.emergencyLock', true);
    assert.equal(await works(), 401);
    settings.setSetting('security.emergencyLock', false);
    assert.equal(await works(), 200);
    db.getDb().prepare('UPDATE api_tokens SET expires_at = ? WHERE id = ?').run(Date.now() - 1, id);
    assert.equal(await works(), 401);
  });

  it('is written down with the name of the token', async () => {
    const { token } = await make(['read'], { name: 'grafana' });
    await call('GET', '/api/admin/users', { token });
    const row = db.getDb().prepare(`SELECT username FROM audit_logs WHERE action = 'permission.denied' ORDER BY ts DESC, rowid DESC LIMIT 1`).get() as { username: string };
    assert.equal(row.username, 'admin (grafana)');
  });

  it('describes itself, and every route in the description exists', async () => {
    const doc = (await call('GET', '/api/openapi.json')).json;
    assert.equal(doc.openapi, '3.1.0');
    const ids = Object.values(doc.paths).flatMap((p: any) => Object.values(p).map((o: any) => o.operationId));
    assert.equal(new Set(ids).size, ids.length);
    const { token } = await make([...catalog.SCOPE_IDS]);
    for (const r of catalog.API) {
      if (r.type) continue;
      const res = await call(r.method.toUpperCase(), `/api${r.path.replace(/\{\w+\}/g, '999999')}`, { token, body: r.method === 'get' ? undefined : {} });
      const gone = res.status === 404 && res.json?.error === 'Not found';
      assert.ok(!gone && res.status !== 500 && res.status !== 403, `${r.method} ${r.path}: ${res.status} ${JSON.stringify(res.json)}`);
    }
  });
});

describe('secrets in text for an AI', () => {
  it('takes out what looks like one and leaves the rest', async () => {
    const { redact } = await import('../ai/redact');
    const gone: Array<[string, string]> = [
      ['login with password=hunter2 failed', 'hunter2'], ['{"api_key": "abc123def"}', 'abc123def'], ['DB_PASSWORD: s3cr3t!', 's3cr3t!'], ['MYSQL_ROOT_PASSWORD=topsecret', 'topsecret'],
      ['Authorization: Bearer abcdef0123456789', 'abcdef0123456789'], ['authorization=Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'], ['curl -H "Authorization: Token deadbeef00"', 'deadbeef00'],
      ['postgres://app:pa55word@db:5432/app', 'pa55word'], ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmN', 'eyJzdWIi'],
      ['key sk-ant-REDACTED', 'abcdefghijklmnop'], ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijkl'], ['AKIAIOSFODNN7EXAMPLE', 'IOSFODNN'],
      ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1r\n-----END OPENSSH PRIVATE KEY-----', 'b3BlbnNzaC1r'], ['-----BEGIN PRIVATE KEY-----\nMIIEvQ', 'MIIEvQ'],
      ['mysqldump --password hunter2 db', 'hunter2'], ['Set-Cookie: session=abc.def; Path=/', 'abc.def'], ['https://discord.com/api/webhooks/123/abcDEF', 'abcDEF'], ['your password is letmein', 'letmein'],
      ['client_secret="with \\"quotes\\" inside"', 'inside'], ['nxr_abcdefghijklmnopqrstuvwxyz', 'abcdefghij'],
    ];
    for (const [text, secret] of gone) assert.ok(!redact(text).includes(secret), `${text} → ${redact(text)}`);
    for (const text of ['disk /dev/sda1 is 91% full', 'Failed password for root from 192.0.2.9 port 22 ssh2', 'container plex restarted 3 times', '2026-12-28 07:05:09 nas ok', 'GET /tokens 200', 'http://nas.lan:8080/path?x=1']) {
      assert.equal(redact(text), text);
    }
  });

  it('takes no time on hostile text', async () => {
    const { redact } = await import('../ai/redact');
    const started = Date.now();
    for (const bit of ['a', 'password ', 'eyJ', '://', '-----BEGIN PRIVATE KEY-----', 'secret_', '"', '\\', 'token.', '--']) redact(bit.repeat(20_000));
    assert.ok(Date.now() - started < 2_000, `${Date.now() - started} ms`);
  });
});

describe('times', () => {
  it('reads what models write, in the zone of the reader', async () => {
    const { readTime, writeTime } = await import('../ai/time');
    const now = Date.UTC(2026, 11, 28, 12);
    assert.equal(readTime('2026-12-27 22:00', 'Asia/Manila', now), Date.UTC(2026, 11, 27, 14));
    assert.equal(readTime('2026-12-27T22:00:00Z', 'Asia/Manila', now), Date.UTC(2026, 11, 27, 22));
    assert.equal(readTime('2026-12-27T22:00+0100', 'Asia/Manila', now), Date.UTC(2026, 11, 27, 21));
    assert.equal(readTime('6h ago', 'UTC', now), now - 6 * 3_600_000);
    assert.equal(readTime('-30m', 'UTC', now), now - 30 * 60_000);
    assert.equal(readTime('last night', 'UTC', now), null);
    for (const at of [Date.UTC(2026, 2, 29, 0, 30), Date.UTC(2026, 2, 29, 1, 30), Date.UTC(2026, 9, 24, 23)]) assert.equal(readTime(writeTime(at, 'Europe/Berlin'), 'Europe/Berlin', now), at);
  });
});

describe('the MCP server', () => {
  let token = '';
  let reader = '';
  const rpc = (method: string, params?: unknown, o: { token?: string; headers?: Record<string, string>; id?: unknown } = {}) =>
    call('POST', '/api/mcp', { token: o.token ?? token, headers: o.headers, body: { jsonrpc: '2.0', id: 'id' in o ? o.id : 1, method, ...(params !== undefined && { params }) } });
  const modern = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, version = '2026-07-28') =>
    rpc(method, { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} } }, {
      headers: { 'mcp-protocol-version': version, 'mcp-method': method, ...(typeof params.name === 'string' && { 'mcp-name': params.name }), ...headers },
    });
  const tool = async (name: string, args: unknown = {}, t = token) => (await rpc('tools/call', { name, arguments: args }, { token: t })).json.result as { content: [{ text: string }]; isError: boolean };

  before(async () => {
    token = (await make(['read', 'logs', 'agent'], { name: 'Claude Code' })).token;
    reader = (await make(['read', 'agent'], { jar: viewer, name: 'small' })).token;
  });

  it('wants a token with the right scope, and no cookie will do', async () => {
    const none = await call('POST', '/api/mcp', { body: {} });
    assert.equal(none.status, 401);
    assert.equal(none.headers.get('www-authenticate'), 'Bearer');
    assert.equal((await call('POST', '/api/mcp', { jar: admin, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);
    assert.equal((await rpc('ping', undefined, { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call('GET', '/api/mcp', { token })).status, 403);
    assert.equal((await call('GET', '/api/mcp')).status, 405);
  });

  it('speaks the dialect with a handshake', async () => {
    const hello = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(hello.json.result.protocolVersion, '2025-06-18');
    assert.equal(hello.json.result.serverInfo.name, 'nexora-lab');
    assert.equal((await rpc('initialize', { protocolVersion: '2099-01-01' })).json.result.protocolVersion, '2025-11-25');
    const noted = await call('POST', '/api/mcp', { token, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    assert.equal(noted.status, 202);
    assert.equal(noted.json, null);
    assert.deepEqual((await rpc('ping')).json, { jsonrpc: '2.0', id: 1, result: {} });
    assert.equal((await rpc('resources/list')).json.error.code, -32601);
  });

  it('speaks the dialect without one', async () => {
    const d = await modern('server/discover');
    assert.equal(d.status, 200);
    assert.deepEqual(d.json.result.supportedVersions, ['2026-07-28']);
    assert.equal(d.json.result.resultType, 'complete');
    const old = await modern('server/discover', {}, {}, '2027-01-01');
    assert.equal(old.status, 400);
    assert.equal(old.json.error.code, -32022);
    assert.equal((await modern('tools/list', {}, { 'mcp-method': 'tools/call' })).json.error.code, -32020);
    assert.equal((await modern('tools/call', { name: 'get_overview' }, { 'mcp-name': 'list_hosts' })).json.error.code, -32020);
    assert.equal((await modern('tools/call', { name: 'get_overview' }, { 'mcp-name': `=?base64?${Buffer.from('get_overview').toString('base64')}?=` })).json.result.isError, false);
    assert.equal((await modern('nope')).status, 404);
    assert.equal((await rpc('server/discover', {})).json.error.code, -32602);
  });

  it('offers only what the token allows, with schemas clients accept', async () => {
    const all = (await rpc('tools/list')).json.result.tools as any[];
    const few = (await rpc('tools/list', undefined, { token: reader })).json.result.tools as any[];
    assert.ok(all.some((t) => t.name === 'search_logs'));
    assert.ok(!few.some((t) => t.name === 'search_logs'));
    assert.equal((await rpc('tools/call', { name: 'search_logs', arguments: {} }, { token: reader })).json.error.code, -32602);
    for (const t of all) {
      assert.equal(t.inputSchema.type, 'object', t.name);
      assert.equal(t.inputSchema.additionalProperties, false, t.name);
      assert.ok(!JSON.stringify(t.inputSchema).includes('$schema'), t.name);
      assert.equal(t.annotations.readOnlyHint, !t.name.startsWith('suggest_'));
    }
  });

  it('answers from the lab', async () => {
    const over = JSON.parse((await tool('get_overview')).content[0].text);
    assert.equal(over.hosts.total, 2);
    assert.equal(over.busiest.storagePercent[0], 'nas 91');
    const nas = JSON.parse((await tool('get_host', { host: 'NAS.lan' })).content[0].text);
    assert.equal(nas.storagePercent, 91);
    const wrong = await tool('get_host', { host: 'nsa' });
    assert.equal(wrong.isError, true);
    assert.match(wrong.content[0].text, /There are: nas, docker/);
    assert.equal((await tool('get_host', {})).isError, true);
    assert.match((await tool('query_metrics', { metric: 'cpu', hosts: 'nas', range: '1h' })).content[0].text, /noData/);
    assert.equal((await tool('what_changed', { range: '24h', host: 'nas' })).isError, false);
    assert.equal((await tool('search_logs', { query: 'level:error', limit: '5' })).isError, false);
    assert.equal((await tool('list_incidents')).isError, false);
    assert.match((await tool('query_metrics', { metric: 'cpu', from: 'yesterday-ish' })).content[0].text, /write it like/);
  });

  it('takes secrets out of what the lab says', async () => {
    const { insertLines } = await import('../logs/store');
    const nowMs = Date.now();
    insertLines('nas', [{ source: 'docker', unit: '', container: 'app', project: '', image: '', service: '' }], [[0, (nowMs - 5_000) * 1_000, 3, 'connected with password=hunter2']]);
    const { content } = await tool('search_logs', { query: 'connected' });
    assert.match(content[0].text, /connected with password=\[removed\]/);
  });

  it('can only suggest an action the host allows', async () => {
    const r = await tool('suggest_action', { host: 'docker', action: 'container.restart', args: { name: 'plex' }, reason: 'It does not answer.' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /can't be done/);
    assert.deepEqual(suggestions.listSuggestions(), []);
  });

  it('works in read-only mode, where nothing can be suggested', async () => {
    settings.setSetting('security.readOnly', true);
    assert.equal((await tool('get_overview')).isError, false);
    assert.match((await tool('suggest_action', { host: 'docker', action: 'container.restart', reason: 'It does not answer.' })).content[0].text, /read-only/);
    settings.setSetting('security.readOnly', false);
  });

  it('keeps a broken request out of the log', async () => {
    const said: string[] = [];
    const { log, error } = console;
    Object.assign(console, { log: (...a: unknown[]) => said.push(a.join(' ')), error: (...a: unknown[]) => said.push(a.map((x) => JSON.stringify(x)).join(' ')) });
    const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"username":"admin","password":"hunter2"' });
    Object.assign(console, { log, error });
    assert.equal(res.status, 400);
    assert.ok(!said.join().includes('hunter2'));
  });

  it('refuses what is not a message', async () => {
    for (const body of [[], [{ jsonrpc: '2.0', id: 1, method: 'ping' }], 'x', { id: 1, method: 'ping' }]) assert.equal((await call('POST', '/api/mcp', { token, body })).status, 400);
  });
});

describe('sites', () => {
  it('puts guests where their machine is, and a host in one place only', async () => {
    servers.push(machine('vm', { spec: { ...servers[0].spec, id: 'vm', name: 'vm', parentId: 'nas' } }));
    const home = await call('POST', '/api/sites', { jar: admin, body: { name: 'Home', hosts: ['nas', 'docker'] } });
    assert.equal(home.status, 201);
    assert.equal((await call('POST', '/api/sites', { jar: admin, body: { name: 'home' } })).status, 409);
    const cabin = await call('POST', '/api/sites', { jar: admin, body: { name: 'Cabin', hosts: ['docker'] } });
    const { sites, elsewhere } = (await call('GET', '/api/sites', { jar: viewer })).json;
    const by = Object.fromEntries(sites.map((s: any) => [s.name, s.hosts]));
    // Which keys hosts have is only for who can use them
    assert.equal(sites[0].own, undefined);
    assert.ok((await call('GET', '/api/sites', { jar: admin })).json.places.length > 0);
    assert.deepEqual(by, { Cabin: ['docker'], Home: ['nas', 'vm'] });
    assert.equal(elsewhere.total, 0);
    assert.equal((await call('PUT', `/api/sites/${home.json.site.id}`, { jar: viewer, body: { name: 'x' } })).status, 403);
    assert.equal((await call('DELETE', `/api/sites/${cabin.json.site.id}`, { jar: admin })).status, 200);
    assert.deepEqual((await call('GET', '/api/sites', { jar: viewer })).json.elsewhere.hosts, ['docker']);
    servers.pop();
  });
});

describe('the WebSocket', () => {
  it('takes a token that may read', async () => {
    const { token } = await make(['read']);
    const { token: other } = await make(['respond']);
    const open = (bearer: string) => new Promise<string>((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { authorization: `Bearer ${bearer}` } });
      ws.on('message', () => { ws.close(); resolve('open'); });
      ws.on('unexpected-response', (_q, res) => resolve(String(res.statusCode)));
      ws.on('close', () => resolve('closed'));
      ws.on('error', () => resolve('error'));
    });
    assert.equal(await open(token), 'open');
    assert.notEqual(await open(other), 'open');
  });
});
