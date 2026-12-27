import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { ServerRuntime } from '../types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-boards-'));
const PASSWORD = 'Zq7!mN4pRt9W';
const ORIGIN = 'http://localhost:5173';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let db: typeof import('../db/database');
let model: typeof import('../boards/model');
let store: typeof import('../boards/store');
let status: typeof import('../boards/status');
let snapshots: typeof import('../services/snapshots');
let settings: typeof import('../security/settings');
let users: typeof import('../security/users');
let mutes: typeof import('../alerts/mutes');
let handles: import('../ws').WsHandles;

interface TestHost {
  id: string;
  name?: string;
  status?: string;
  containers?: Array<{ name: string; running: boolean; health?: string; composeProject?: string }>;
}
let lab: TestHost[] = [];
const provider = {
  getServers: () =>
    lab.map((h) => ({
      spec: { id: `id-${h.id}`, name: h.name ?? h.id, hostname: h.id, os: 'Debian', ip: '10.0.0.9', location: '', ramTotalGb: 16, diskTotalGb: 100, profile: { containers: 0 } },
      agentHostId: h.id, status: h.status ?? 'online', containers: h.containers ?? [], sensors: [], history: { cpu: [], ram: [], disk: [], temp: [], load: [], netUp: [], netDown: [], timestamps: [] },
    }) as unknown as ServerRuntime),
  getNetwork: () => ({ nodes: [], links: [] }),
  getClusters: () => [],
} as unknown as import('../providers/types').MetricsProvider;

let server: http.Server;
let base = '';
type Jar = { cookie: string; csrf: string };
let admin: Jar;
let viewer: Jar;
let second: Jar;
const nobody: Jar = { cookie: '', csrf: '' };

async function api(method: string, p: string, body?: unknown, who: Jar = admin): Promise<{ status: number; json: any; cookies: string[] }> {
  const res = await fetch(base + p, { method, headers: { cookie: who.cookie, 'x-csrf-token': who.csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null), cookies: res.headers.getSetCookie().map((c) => c.split(';')[0]) };
}

async function loginAs(username: string): Promise<Jar> {
  const { status: code, cookies } = await api('POST', '/api/auth/login', { username, password: PASSWORD }, nobody);
  assert.equal(code, 200);
  return { cookie: cookies.join('; '), csrf: decodeURIComponent(cookies.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '') };
}

const w = (id: string, type: string, options: object = {}, at: Partial<{ x: number; y: number; w: number; h: number }> = {}) => ({ id, type, title: '', x: 0, y: 0, w: 4, h: 3, ...at, options });
const board = (name: string, widgets: object[] = [], more: object = {}) => ({ name, widgets, ...more });
const make = async (b: object, o: { shared?: boolean; who?: Jar } = {}) => {
  const r = await api('POST', '/api/boards', { board: b, shared: o.shared ?? false }, o.who);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
};

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: PASSWORD, CORS_ORIGIN: ORIGIN,
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '', SMTP_HOST: '',
  });
  db = await import('../db/database');
  model = await import('../boards/model');
  store = await import('../boards/store');
  status = await import('../boards/status');
  snapshots = await import('../services/snapshots');
  settings = await import('../security/settings');
  users = await import('../security/users');
  mutes = await import('../alerts/mutes');
  const { bootstrapSecurity } = await import('../security/boot');
  const { createApp } = await import('../app');
  const { attachWebSocket } = await import('../ws');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  db.getDb();
  bootstrapSecurity();
  for (const username of ['viewer', 'second']) users.createUser({ username, name: `${username} person`, password: PASSWORD, role: 'VIEWER' });
  server = http.createServer(createApp({ metrics: provider, notifications: new MockNotificationsProvider() }));
  handles = attachWebSocket(server, { onTick: () => undefined, onNotifications: () => undefined } as any);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await loginAs('admin');
  viewer = await loginAs('viewer');
  second = await loginAs('second');
});

after(() => {
  server.closeAllConnections();
  server.close();
  db.getDb().close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const table of ['boards', 'walls', 'status_days', 'alert_mutes']) db.getDb().prepare(`DELETE FROM ${table}`).run();
  db.getDb().prepare("DELETE FROM settings WHERE key = 'status.page'").run();
  lab = [{ id: 'nas', name: 'NAS (Rack 1)', containers: [{ name: 'plex', running: true, composeProject: 'media' }, { name: 'sonarr', running: true, composeProject: 'media' }] }, { id: 'pi' }];
});

describe('a board', () => {
  it('fills in what is left out', () => {
    const b = model.boardSchema.parse({ format: 'nexora-board', formatVersion: 1, ...board('Mine', [{ id: 'a', type: 'chart', x: 0, y: 0, w: 6, h: 4 }]) });
    assert.equal(b.range, '1h');
    assert.deepEqual(b.widgets[0].options, { metric: 'cpu', agg: 'avg', hosts: [], range: null, compare: false });
    assert.ok(!('format' in b));
  });

  it('says what is wrong with it', () => {
    const problems = (b: object) => { const r = model.boardSchema.safeParse(b); return r.success ? [] : r.error.issues.map((i) => i.message); };
    assert.match(problems(board('x', [w('a', 'clock', {}, { x: 10 })])).join(), /past column 12/);
    assert.match(problems(board('x', [w('a', 'clock'), w('a', 'text')])).join(), /same id/);
    assert.match(problems(board('x', [w('a', 'logs', { query: 'level:loud' })])).join(), /no level "loud"/);
    assert.equal(problems(board('x', [w('a', 'clock', { timeZone: 'Mars/Base' })])).length > 0, true);
    assert.equal(problems(board('x', [w('a', 'iframe')])).length > 0, true);
    for (const url of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', 'https://a b']) {
      assert.match(problems(board('x', [w('a', 'links', { links: [{ name: 'n', url }] })])).join(), /must be an address/, url);
    }
  });

  it('has its variables filled in where nobody can pick', () => {
    const names = (key: string) => ({ nas: 'NAS (Rack 1)', pi: 'pi' })[key];
    const b = model.boardSchema.parse(board('x', [
      w('a', 'logs', { query: 'host:$host container:${box} -level:debug $nothing' }), w('b', 'chart', { hosts: ['$host', 'pi'] }), w('c', 'container', { container: '$box' }), w('d', 'host', { host: '$host' }), w('e', 'stat', { hosts: ['$other'] }),
    ], { variables: [{ name: 'host', kind: 'host', default: 'nas' }, { name: 'box', kind: 'container', default: 'nas/plex' }, { name: 'other', kind: 'host' }] }));
    const s = model.settle(b, names);
    assert.deepEqual(s.variables, []);
    assert.deepEqual(s.widgets.map((x) => Object.values(x.options)[0]), ['host:"NAS (Rack 1)" container:plex -level:debug $nothing', 'cpu', 'nas/plex', 'nas', 'cpu']);
    assert.deepEqual((s.widgets[1].options as any).hosts, ['nas', 'pi']);
    assert.deepEqual((s.widgets[4].options as any).hosts, []);
    assert.equal(model.fillQuery('container:$box', b.variables, {}, names), 'container:*');
  });

  it('comes with templates that are valid and name no host', async () => {
    const { json } = await api('GET', '/api/boards/templates', undefined, viewer);
    assert.equal(json.templates.length, 4);
    for (const t of json.templates) {
      assert.ok(model.boardSchema.safeParse(t.board).success);
      // Nothing lies on top of something else
      const cells = t.board.widgets.flatMap((x: any) => Array.from({ length: x.w * x.h }, (_, i) => `${x.x + (i % x.w)},${x.y + Math.floor(i / x.w)}`));
      assert.equal(new Set(cells).size, cells.length, t.id);
      for (const x of t.board.widgets) assert.ok((x.options.hosts ?? []).every((h: string) => h.startsWith('$')));
    }
  });
});

describe('boards and people', () => {
  it('are private until an administrator shares them', async () => {
    const own = await make(board('My notes'), { who: viewer });
    assert.deepEqual([own.shared, own.mine, own.canEdit, own.owner], [false, true, true, 'viewer person']);
    assert.equal((await api('GET', `/api/boards/${own.id}`, undefined, second)).status, 404);
    assert.equal((await api('GET', `/api/boards/${own.id}`)).status, 404, 'not even administrators');
    assert.equal((await api('GET', '/api/boards', undefined, second)).json.boards.length, 0);
    assert.equal((await api('GET', '/api/boards', undefined, nobody)).status, 401);
    assert.equal((await api('PUT', `/api/boards/${own.id}/shared`, { shared: true }, viewer)).status, 403);
    assert.equal((await api('POST', '/api/boards', { board: board('x'), shared: true }, viewer)).status, 403);

    const lab = await make(board('Everyone'), { shared: true });
    const seen = (await api('GET', '/api/boards', undefined, second)).json.boards;
    assert.deepEqual(seen.map((b: any) => [b.name, b.mine, b.canEdit]), [['Everyone', false, false]]);
    for (const [method, p, body] of [['PUT', '', { board: board('Mine now'), version: 1 }], ['DELETE', ''], ['PUT', '/shared', { shared: false }]] as const) {
      assert.equal((await api(method, `/api/boards/${lab.id}${p}`, body, second)).status, 403);
    }
    assert.equal((await api('PUT', `/api/boards/${lab.id}/shared`, { shared: false })).json.shared, false);
    assert.equal((await api('GET', `/api/boards/${lab.id}`, undefined, second)).status, 404);
  });

  it('are not overwritten by somebody who has not seen the last change', async () => {
    const b = await make(board('Lab'), { shared: true });
    const first = await api('PUT', `/api/boards/${b.id}`, { board: board('Lab', [w('a', 'clock')]), version: b.version });
    assert.deepEqual([first.status, first.json.version, first.json.board.widgets.length], [200, 2, 1]);
    const late = await api('PUT', `/api/boards/${b.id}`, { board: board('Lab'), version: b.version });
    assert.deepEqual([late.status, late.json.error], [409, 'changed']);
    assert.match(late.json.message, /admin has changed/);
    assert.equal(store.getBoard(b.id)!.widgets.length, 1);
  });

  it('go with the people they belong to, unless they were shared', async () => {
    const { id } = users.createUser({ username: 'leaver', password: PASSWORD, role: 'ADMIN' });
    const who = await loginAs('leaver');
    const own = await make(board('Private'), { who });
    const shared = await make(board('For all'), { who, shared: true });
    users.deleteUser(id);
    assert.equal(store.getBoard(own.id), null);
    assert.equal(store.getBoard(shared.id)!.ownerId, null);
  });

  it('come back with a snapshot, but only the shared ones', async () => {
    const lab = await make(board('Lab', [w('a', 'clock')]), { shared: true });
    const own = await make(board('Mine'), { who: viewer });
    const { id } = snapshots.captureSnapshot('t', 'admin');
    assert.ok(!JSON.stringify(snapshots.getSnapshot(id)).includes('"Mine"'));
    await api('PUT', `/api/boards/${lab.id}`, { board: board('Lab', []), version: 1 });
    await make(board('Newer'), { shared: true });
    await api('PUT', `/api/boards/${own.id}`, { board: board('Mine still'), version: 1 }, viewer);
    snapshots.restoreSnapshot(id, 'admin');
    assert.deepEqual(store.sharedBoards().map((b) => [b.name, b.widgets.length]), [['Lab', 1]]);
    assert.ok(store.getBoard(lab.id)!.version > 2, 'an open editor notices');
    assert.equal(store.getBoard(own.id)!.name, 'Mine still');
  });

  it('answer with words when something is wrong', async () => {
    const r = await api('POST', '/api/boards', { board: board('x', [w('a', 'clock'), w('b', 'links', { links: [{ name: 'n', url: 'ftp://x' }] })]) });
    assert.equal(r.status, 400);
    assert.match(r.json.message, /^widget 2\.options\.links\.0\.url: must be an address/);
  });
});

describe('a wallboard', () => {
  const screen = async (boards: string[]) => {
    const r = await api('POST', '/api/walls', { name: 'Hall', boards });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const s = await api('POST', '/api/wall/session', { token: r.json.token }, nobody);
    assert.equal(s.status, 200);
    return { id: r.json.wall.id as string, token: r.json.token as string, jar: { cookie: s.cookies.join('; '), csrf: '' } };
  };

  it('is set up by administrators, from shared boards', async () => {
    const own = await make(board('Mine'));
    assert.match((await api('POST', '/api/walls', { name: 'Hall', boards: [own.id] })).json.message, /shared with everyone/);
    assert.equal((await api('GET', '/api/walls', undefined, viewer)).status, 403);
    const b = await make(board('Lab'), { shared: true });
    const made = await screen([b.id]);
    const { json } = await api('GET', '/api/walls');
    assert.ok(!JSON.stringify(json).includes(made.token));
    assert.ok(!JSON.stringify(db.getDb().prepare('SELECT * FROM walls').all()).includes(made.token), 'only a hash is kept');
  });

  it('may read what is on it and nothing else', async () => {
    const plain = await make(board('Lab', [w('a', 'chart')]), { shared: true });
    const { jar } = await screen([plain.id]);
    const get = async (p: string) => (await api('GET', p, undefined, jar)).status;
    assert.equal((await api('GET', '/api/wall', undefined, jar)).json.boards[0].board.name, 'Lab');
    assert.deepEqual([await get('/api/servers'), await get('/api/metrics/query?metric=cpu&range=1h'), await get('/api/metrics/catalog')], [200, 200, 200]);
    for (const p of ['/api/network', '/api/alerts/incidents', '/api/logs/search?q=', '/api/boards/places', '/api/servers/id-nas', '/api/logs/overview', '/api/notifications', '/api/search?q=n', '/api/health/global']) {
      assert.equal(await get(p), 403, p);
    }
    for (const p of ['/api/boards', `/api/boards/${plain.id}`, '/api/walls', '/api/operate/hosts', '/api/admin/settings', '/api/auth/me', '/api/alerts/rules', '/api/status/page']) {
      assert.equal(await get(p), 401, p);
    }
    assert.equal((await api('POST', '/api/alerts/incidents/1/close', {}, jar)).status, 403);
  });

  it('searches the logs only for what is on it', async () => {
    const b = await make(board('Lab', [w('a', 'logs', { query: 'host:$host level:error' }), w('b', 'alerts'), w('c', 'topology'), w('d', 'links')], { variables: [{ name: 'host', kind: 'host', default: 'pi' }] }), { shared: true });
    const { jar } = await screen([b.id]);
    const shown = (await api('GET', '/api/wall', undefined, jar)).json.boards[0].board.widgets[0].options.query;
    assert.equal(shown, 'host:pi level:error');
    const search = async (q: string) => (await api('GET', `/api/logs/search?q=${encodeURIComponent(q)}&range=1h`, undefined, jar)).status;
    assert.deepEqual([await search(shown), await search(''), await search('password'), await search(`${shown},critical`)], [200, 403, 403, 403]);
    assert.deepEqual([(await api('GET', '/api/network', undefined, jar)).status, (await api('GET', '/api/boards/places', undefined, jar)).status], [200, 200]);
  });

  it('sees no names of people', async () => {
    const b = await make(board('Lab', [w('a', 'alerts')]), { shared: true });
    const { jar } = await screen([b.id]);
    db.getDb().prepare("INSERT INTO incidents (id, title, severity, status, opened_at, last_alert_at, acknowledged_at, acknowledged_by, simulated) VALUES (901, 'Disk full', 'warning', 'acknowledged', 1, 1, 2, 'admin', 0)").run();
    const { json } = await api('GET', '/api/alerts/incidents', undefined, jar);
    assert.deepEqual([json.incidents[0].title, json.incidents[0].acknowledgedBy], ['Disk full', 'somebody']);
    db.getDb().prepare('DELETE FROM incidents').run();
  });

  it('goes dark with a new link, with a lock, and when it is deleted', async () => {
    const b = await make(board('Lab'), { shared: true });
    const one = await screen([b.id]);
    const open = async (jar: Jar) => (await api('GET', '/api/wall', undefined, jar)).status;
    const { json } = await api('POST', `/api/walls/${one.id}/token`);
    assert.equal(await open(one.jar), 401);
    const again = await api('POST', '/api/wall/session', { token: json.token }, nobody);
    const jar = { cookie: again.cookies.join('; '), csrf: '' };
    assert.equal(await open(jar), 200);
    settings.setSetting('security.emergencyLock', true);
    assert.deepEqual([await open(jar), (await api('GET', '/api/servers', undefined, jar)).status, (await api('POST', '/api/wall/session', { token: json.token }, nobody)).status], [401, 403, 423]);
    settings.setSetting('security.emergencyLock', false);
    // Setting up a screen is not a change to the lab
    settings.setSetting('security.readOnly', true);
    assert.equal((await api('POST', '/api/wall/session', { token: json.token }, nobody)).status, 200);
    settings.setSetting('security.readOnly', false);
    await api('PUT', `/api/boards/${b.id}/shared`, { shared: false });
    assert.deepEqual((await api('GET', '/api/wall', undefined, jar)).json.boards, []);
    await api('DELETE', `/api/walls/${one.id}`);
    assert.equal(await open(jar), 401);
    assert.equal((await api('POST', '/api/wall/session', { token: '' }, nobody)).status, 401);
  });

  it('is told about alerts and boards, but not what people are told', async () => {
    const b = await make(board('Lab'), { shared: true });
    const { jar, id } = await screen([b.id]);
    const got: string[] = [];
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: jar.cookie, origin: ORIGIN } });
    ws.on('message', (m) => got.push(JSON.parse(String(m)).type));
    await new Promise((r, no) => { ws.on('open', r); ws.on('error', no); });
    handles.broadcastNotifications([{ id: 'n' } as any]);
    handles.broadcastOperateChanged();
    handles.broadcastAlertsChanged();
    handles.broadcastBoardsChanged();
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(got, ['connected', 'alerts', 'boards']);
    const closed = new Promise<number>((r) => ws.on('close', r));
    await api('DELETE', `/api/walls/${id}`);
    handles.broadcastBoardsChanged();
    assert.equal(await closed, 1008);
  });
});

describe('the status page', () => {
  const page = (more: object = {}) => ({
    enabled: true, title: 'Home', intro: '', timeZone: 'UTC', days: 30,
    groups: [{ name: 'Media', items: [
      { id: 'films', name: 'Films', kind: 'container', target: 'nas/plex' }, { id: 'all', name: 'Media', kind: 'stack', target: 'nas/media' }, { id: 'box', name: 'Storage', kind: 'host', target: 'nas' }, { id: 'old', name: 'Old', kind: 'host', target: 'gone' },
    ] }],
    notices: [], ...more,
  });
  const save = async (p: object, version = 0) => {
    const r = await api('PUT', '/api/status/page', { page: p, version });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json;
  };
  const parsed = (more: object = {}) => ({ ...status.pageSchema.parse(page(more)), version: 0 });
  const states = (more: object = {}, now = Date.now()) => status.renderPage(provider, parsed(more), now).groups[0].items.map((i) => i.state);

  it('is not there until somebody publishes it', async () => {
    assert.equal((await api('GET', '/api/status', undefined, nobody)).status, 404);
    const { version } = await save(page({ enabled: false }));
    assert.equal((await api('GET', '/api/status', undefined, nobody)).status, 404);
    await save(page(), version);
    const { status: code, json } = await api('GET', '/api/status', undefined, nobody);
    assert.deepEqual([code, json.title, json.groups[0].items.length], [200, 'Home', 4]);
    settings.setSetting('security.emergencyLock', true);
    assert.equal((await api('GET', '/api/status', undefined, nobody)).status, 404);
    settings.setSetting('security.emergencyLock', false);
    assert.equal((await api('PUT', '/api/status/page', { page: page(), version: 0 })).status, 409);
    for (const p of ['/api/status/page']) assert.equal((await api('GET', p, undefined, viewer)).status, 403);
    assert.equal((await api('POST', '/api/status/preview', page(), viewer)).status, 403);
  });

  it('gives away nothing but the names written for it', async () => {
    await save(page({ notices: [{ id: 'n1', kind: 'problem', title: 'Slow', startsAt: Date.now() - HOUR, items: ['films'] }] }));
    const text = JSON.stringify((await api('GET', '/api/status', undefined, nobody)).json);
    for (const secret of ['nas', 'NAS', 'plex', '10.0.0.9', 'films', 'n1']) assert.ok(!text.includes(`"${secret}`) && !text.includes(`${secret}/`), secret);
    assert.ok(text.includes('"items":["Films"]'));
  });

  it('knows what works', () => {
    assert.deepEqual(states(), ['up', 'up', 'up', 'unknown']);
    lab[0].containers![0].health = 'unhealthy';
    assert.deepEqual(states(), ['degraded', 'degraded', 'up', 'unknown']);
    lab[0].containers![0].running = false;
    assert.deepEqual(states(), ['down', 'degraded', 'up', 'unknown']);
    lab[0].containers = [];
    assert.deepEqual(states(), ['down', 'down', 'up', 'unknown']);
    lab[0].status = 'offline';
    assert.deepEqual(states(), ['down', 'down', 'down', 'unknown']);
  });

  it('knows about maintenance, announced here or in the alerts', () => {
    const now = Date.now();
    lab[0].status = 'offline';
    const notice = { id: 'm', kind: 'maintenance', title: 'Disks', startsAt: now - HOUR, endsAt: now + HOUR, items: ['films'] };
    assert.deepEqual(states({ notices: [notice] }, now), ['maintenance', 'down', 'down', 'unknown']);
    assert.deepEqual(states({ notices: [notice] }, now + 2 * HOUR), ['down', 'down', 'down', 'unknown']);
    mutes.createMute(mutes.muteSchema.parse({ kind: 'maintenance', name: 'secret work', hosts: ['nas'], endsAt: now + HOUR }), 'admin', now);
    assert.deepEqual(states({}, now + 1), ['maintenance', 'maintenance', 'maintenance', 'unknown']);
    assert.ok(!status.pageSchema.safeParse(page({ notices: [{ ...notice, endsAt: null }] })).success, 'maintenance ends');
  });

  it('counts by the minute, and not while work goes on', async () => {
    const now = Date.parse('2026-05-04T12:00:00Z');
    await save(page());
    for (let i = 0; i < 9; i++) status.countMinute(provider, now + i * MIN);
    lab[0].containers![0].running = false;
    status.countMinute(provider, now + 9 * MIN);
    mutes.createMute(mutes.muteSchema.parse({ kind: 'maintenance', name: 'x', hosts: ['nas'], startsAt: now, endsAt: now + DAY }), 'admin', now);
    status.countMinute(provider, now + 10 * MIN);
    const items = status.renderPage(provider, status.getPage(), now + HOUR).groups[0].items;
    assert.deepEqual(items.map((i) => i.uptime), [90, 100, 100, null]);
    assert.deepEqual([items[0].days.length, items[0].days.at(-1), items[0].days.at(-2)], [30, 90, null]);
  });

  it('never rounds a bad day up to 100', async () => {
    await save(page());
    db.getDb().prepare("INSERT INTO status_days (item, day, good, total) VALUES ('container:nas/plex', '2026-05-04', 43199, 43200)").run();
    assert.equal(status.renderPage(provider, status.getPage(), Date.parse('2026-05-04T12:00:00Z')).groups[0].items[0].uptime, 99.99);
  });

  it('knows days as people there do', () => {
    const now = Date.parse('2026-03-08T18:30:00Z');
    assert.deepEqual([status.dayOf(now, 'UTC'), status.dayOf(now, 'Asia/Manila')], ['2026-03-08', '2026-03-09']);
    assert.deepEqual(status.lastDays(3, 'Asia/Manila', now), ['2026-03-07', '2026-03-08', '2026-03-09']);
    // The clocks change on this day
    assert.deepEqual(status.lastDays(3, 'America/New_York', Date.parse('2026-03-09T12:00:00Z')), ['2026-03-07', '2026-03-08', '2026-03-09']);
  });

  it('takes the past of a host from its history', async () => {
    const now = Date.now();
    const put = db.getDb().prepare("INSERT INTO metrics_rollup (server_id, ts, n, up_n, simulated) VALUES ('id-nas', ?, 10, ?, 0)");
    const day = Math.floor(now / DAY) * DAY - 2 * DAY;
    for (let i = 0; i < 288; i++) put.run(day + i * 5 * MIN, i < 72 ? 0 : 10);
    await save(page());
    const items = status.renderPage(provider, status.getPage(), now).groups[0].items;
    assert.equal(items[2].days.at(-3), 75);
    assert.equal(items[0].uptime, null, 'containers have none');
    db.getDb().prepare('DELETE FROM metrics_rollup').run();
  });
});
