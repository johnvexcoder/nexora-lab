import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import type { RuleInput } from '../alerts/model';
import type { MetricSnapshot, ServerRuntime } from '../types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-alerts-'));
const ADMIN_PASSWORD = 'Zq7!mN4pRt9W';
const SEC = 1_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** A fixed "now" on a whole 5 minutes, so tests don't depend on the clock. */
const T0 = Math.floor(Date.now() / (5 * MIN)) * 5 * MIN;

let db: typeof import('../db/database');
let model: typeof import('../alerts/model');
let store: typeof import('../alerts/store');
let engineModule: typeof import('../alerts/engine');
let incidents: typeof import('../alerts/incidents');
let mutes: typeof import('../alerts/mutes');
let channels: typeof import('../alerts/channels');
let deliver: typeof import('../alerts/deliver');
let usual: typeof import('../metrics/usual');
let logs: typeof import('../logs/store');
let logDb: typeof import('../logs/db');
let integrations: typeof import('../services/integrations');
let settings: typeof import('../security/settings');
let smtp: typeof import('../security/smtp');
let bus: typeof import('../services/notificationBus');
let config: typeof import('../config')['config'];

/** Hosts the dashboard shows, changed freely by the tests. */
let hosts: Array<{ id: string; key?: string; status: string; lastSeen?: number; containers?: Array<{ name: string; running: boolean; health?: string }> }> = [];
const provider = {
  getServers: () => hosts.map((h) => ({ spec: { id: h.id, name: h.id, hostname: h.id, profile: { containers: 0 } }, agentHostId: h.key, status: h.status, lastSeen: h.lastSeen, containers: h.containers, sensors: [] }) as unknown as ServerRuntime),
  getGlobalHealth: () => ({ activeAlerts: 0 }),
} as unknown as import('../providers/types').MetricsProvider;

/** Stand-in for everything that takes a POST: ntfy, Gotify, Discord, Slack, Telegram, webhooks. */
const inbox: Array<{ path: string; headers: http.IncomingHttpHeaders; body: any; raw: string }> = [];
let answer: { status: number; headers?: Record<string, string> } = { status: 200 };
const chat = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    inbox.push({ path: req.url!, headers: req.headers, raw, body: JSON.parse(raw) });
    res.writeHead(answer.status, answer.headers).end('{"secret":"do not repeat this"}');
  });
});
let chatUrl = '';

let server: http.Server;
let base = '';
let cookie = '';
let csrf = '';

async function api(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(base + p, { method, headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function loginAs(username: string, password: string): Promise<{ cookie: string; csrf: string }> {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200);
  const jar = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return { cookie: jar.join('; '), csrf: decodeURIComponent(jar.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '') };
}

const sample = (serverId: string, timestamp: number, over: Partial<MetricSnapshot> = {}): MetricSnapshot => ({
  serverId, timestamp, cpu: 10, cpuCores: 4, ramUsedGb: 4, ramTotalGb: 16, diskUsedGb: 10, diskTotalGb: 100, tempC: 40, netUpMbps: 1, netDownMbps: 1,
  load: 0.5, uptimeSeconds: 1, processes: 1, status: 'online', reachability: 'accessible', health: 100, sensors: [], ...over,
});

/** Samples every 15 s over [from, to). */
function record(host: string, from: number, to: number, over: Partial<MetricSnapshot> = {}): void {
  const rows = [];
  for (let ts = from; ts < to; ts += 15 * SEC) rows.push(sample(host, ts, over));
  db.insertMetrics(rows, false);
}

const rule = (over: Partial<RuleInput> & Pick<RuleInput, 'condition'>): RuleInput => model.ruleSchema.parse({ name: 'Test rule', severity: 'warning', ...over });
const cpuAbove = (minutes = 5): RuleInput['condition'] => ({ kind: 'metric', metric: 'cpu', op: 'above', value: 90, minutes });
const add = (over: Partial<RuleInput> & Pick<RuleInput, 'condition'>, now = T0) => store.createRule(rule(over), 'test', now)!;

const world = (now: number, watchingSince = 0) => new engineModule.AlertEngine(provider, watchingSince).world(now);
const evaluate = async (input: RuleInput, now: number, watchingSince = 0) => {
  const { evaluate: run } = await import('../alerts/evaluate');
  return run({ ...input, id: 'x', createdBy: '', createdAt: 0, updatedAt: 0 }, world(now, watchingSince));
};
const states = async (input: RuleInput, now: number, watchingSince = 0) => Object.fromEntries((await evaluate(input, now, watchingSince)).map((r) => [[r.host.key, r.resource].filter(Boolean).join('/'), r.state]));

const allIncidents = () => db.getDb().prepare('SELECT * FROM incidents ORDER BY id').all() as Array<import('../alerts/incidents').IncidentRow>;
const deliveries = () => db.getDb().prepare('SELECT channel_id, event, status, error, incident_id, message FROM alert_deliveries ORDER BY id').all() as Array<{ channel_id: string; event: string; status: string; error: string | null; incident_id: number | null; message: string }>;

function addChannel(name: string, kind: import('../alerts/channels').ChannelKind, conf: Record<string, unknown>, secrets: Record<string, string> = {}, route: Partial<import('../alerts/channels').Route> = {}): string {
  const { id } = integrations.createIntegration({ name, kind, enabled: true, config: conf, secrets });
  channels.setRoute(id, channels.routeSchema.parse(route));
  return id;
}

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: ADMIN_PASSWORD,
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '', SMTP_HOST: '',
  });
  ({ config } = await import('../config'));
  db = await import('../db/database');
  model = await import('../alerts/model');
  store = await import('../alerts/store');
  engineModule = await import('../alerts/engine');
  incidents = await import('../alerts/incidents');
  mutes = await import('../alerts/mutes');
  channels = await import('../alerts/channels');
  deliver = await import('../alerts/deliver');
  usual = await import('../metrics/usual');
  logs = await import('../logs/store');
  logDb = await import('../logs/db');
  integrations = await import('../services/integrations');
  settings = await import('../security/settings');
  smtp = await import('../security/smtp');
  bus = await import('../services/notificationBus');

  const { bootstrapSecurity } = await import('../security/boot');
  const { createApp } = await import('../app');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  db.getDb();
  bootstrapSecurity();
  const feed = new MockNotificationsProvider();
  bus.registerNotificationBus((n) => feed.ingest(n), () => undefined);
  server = http.createServer(createApp({ metrics: provider, notifications: feed }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => chat.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  chatUrl = `http://127.0.0.1:${(chat.address() as AddressInfo).port}`;
  ({ cookie, csrf } = await loginAs('admin', ADMIN_PASSWORD));
});

after(() => {
  for (const s of [server, chat]) {
    s.closeAllConnections();
    s.close();
  }
  logDb.closeLogDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.getDb().exec(`DELETE FROM metrics; DELETE FROM metrics_rollup; DELETE FROM alerts; DELETE FROM incidents; DELETE FROM alert_rules; DELETE FROM alert_mutes;
    DELETE FROM alert_deliveries; DELETE FROM alert_routes; DELETE FROM alert_containers; DELETE FROM integrations; DELETE FROM notifications;`);
  logDb.logDb().exec('DELETE FROM logs; DELETE FROM log_counts; DELETE FROM log_streams; DELETE FROM log_hosts;');
  logs.forgetStreams();
  usual.forgetUsual();
  hosts = [{ id: 'web', status: 'online' }];
  inbox.length = 0;
  answer = { status: 200 };
  config.mockMode = false;
  settings.setSetting('alerts.baseUrl', '');
  settings.setSetting('security.smtpHost', '');
});

describe('threshold rules', () => {
  it('fires when every minute was over the limit, not on a spike', async () => {
    const r = rule({ condition: cpuAbove() });
    record('web', T0 - 10 * MIN, T0 - MIN);
    record('web', T0 - MIN, T0, { cpu: 99 });
    assert.deepEqual(await states(r, T0), { web: 'hold' }, 'one hot minute is neither trouble nor all clear');
    db.getDb().exec('DELETE FROM metrics');
    record('web', T0 - 10 * MIN, T0 - 5 * MIN);
    record('web', T0 - 5 * MIN, T0, { cpu: 95 });
    const [reading] = await evaluate(r, T0);
    assert.equal(reading.state, 'firing');
    assert.equal(reading.value, 95);
    assert.equal(reading.summary, 'CPU above 90% for 5 minutes');
    assert.equal(reading.since, T0 - 5 * MIN);
  });

  it('clears only once the last minutes are all fine', async () => {
    const r = rule({ condition: cpuAbove() });
    record('web', T0 - 10 * MIN, T0 - 3 * MIN, { cpu: 95 });
    record('web', T0 - 3 * MIN, T0);
    assert.deepEqual(await states(r, T0), { web: 'hold' });
    record('web', T0, T0 + 3 * MIN);
    assert.deepEqual(await states(r, T0 + 3 * MIN), { web: 'clear' });
  });

  it('does not judge a host it hears nothing from', async () => {
    const r = rule({ condition: cpuAbove() });
    record('web', T0 - 10 * MIN, T0 - 3 * MIN, { cpu: 95 });
    assert.deepEqual(await states(r, T0), { web: 'hold' }, 'no fresh samples');
    assert.deepEqual(await states(r, T0 + 5 * MIN), { web: 'gone' }, 'none at all');
    record('web', T0 + 5 * MIN, T0 + 6 * MIN, { cpu: 95 });
    assert.deepEqual(await states(r, T0 + 6 * MIN), { web: 'hold' }, 'one minute of data says nothing about five');
  });

  it('covers all hosts, some, or all but some', async () => {
    hosts = ['a', 'b', 'c'].map((id) => ({ id, status: 'online' }));
    for (const { id } of hosts) record(id, T0 - 5 * MIN, T0);
    const covered = async (over: Partial<RuleInput>) => Object.keys(await states(rule({ condition: cpuAbove(), ...over }), T0));
    assert.deepEqual(await covered({}), ['a', 'b', 'c']);
    assert.deepEqual(await covered({ hosts: ['b'] }), ['b']);
    assert.deepEqual(await covered({ hosts: ['b'], except: true }), ['a', 'c']);
  });
});

describe('absence rules', () => {
  const offline = (over: Partial<RuleInput> = {}) => rule({ condition: { kind: 'absence', subject: 'host', containers: '', minutes: 2 }, ...over });
  const stopped = (containers = '') => rule({ condition: { kind: 'absence', subject: 'container', containers, minutes: 2 } });

  it('fires for a host that went away, and not for one that never was there', async () => {
    record('web', T0 - 10 * MIN, T0 - 3 * MIN);
    hosts = [{ id: 'web', status: 'offline' }, { id: 'spare', status: 'offline' }];
    const readings = await evaluate(offline(), T0);
    assert.deepEqual(readings.map((r) => r.state), ['firing', 'hold']);
    assert.equal(readings[0].since, T0 - 3 * MIN - 15 * SEC, 'its last sample');
    hosts[0].status = 'degraded';
    assert.equal((await states(offline(), T0)).web, 'clear', 'struggling is not gone');
  });

  it('counts from the last contact, not from when it was noticed', async () => {
    const { evaluate: run } = await import('../alerts/evaluate');
    const engine = new engineModule.AlertEngine(provider, 0);
    const check = async (at: number) => (await run({ ...offline(), id: 'x', createdBy: '', createdAt: 0, updatedAt: 0 }, engine.world(at)))[0];
    hosts = [{ id: 'web', status: 'online', lastSeen: T0 }];
    assert.equal((await check(T0 + 55 * SEC)).state, 'clear');
    hosts[0].status = 'offline';
    assert.equal((await check(T0 + 115 * SEC)).state, 'clear');
    const late = await check(T0 + 2 * MIN);
    assert.deepEqual([late.state, late.since], ['firing', T0]);
    // Its agent is silent, but Proxmox still sees it running
    hosts[0].status = 'online';
    assert.equal((await check(T0 + 80 * SEC)).state, 'clear');
    assert.equal((await check(T0 + 10 * MIN)).state, 'clear');
  });

  it('remembers from history when a host was last there', async () => {
    db.getDb().prepare('INSERT INTO metrics_rollup (server_id, ts, n, up_n) VALUES (?, ?, 20, 20)').run('web', T0 - 5 * DAY);
    hosts = [{ id: 'web', status: 'offline' }];
    assert.deepEqual(await states(offline(), T0), { web: 'firing' });
  });

  it('does not blame hosts for its own restart', async () => {
    record('web', T0 - HOUR, T0 - 30 * MIN);
    hosts = [{ id: 'web', status: 'offline' }];
    assert.deepEqual(await states(offline(), T0, T0 - MIN), { web: 'hold' }, 'we only just came back ourselves');
    assert.deepEqual(await states(offline(), T0, T0 - 2 * MIN), { web: 'firing' });
  });

  it('watches containers that ran before, by name', async () => {
    const { noteContainers } = await import('../alerts/evaluate');
    const see = (at: number, running: Record<string, boolean>, status = 'online') => {
      hosts = [{ id: 'web', status, containers: Object.entries(running).map(([name, r]) => ({ name, running: r })) }];
      noteContainers(model.hostsOf(provider), at);
    };
    see(T0, { app: true, db: true, job: false });
    see(T0 + MIN, { app: false, db: true, job: false });
    assert.deepEqual(await states(stopped(), T0 + 2 * MIN), { 'web/app': 'hold', 'web/db': 'clear' }, 'a container that never ran is not missed');
    assert.deepEqual(await states(stopped(), T0 + 3 * MIN), { 'web/app': 'firing', 'web/db': 'clear' });
    assert.deepEqual(await states(stopped('!a*'), T0 + 3 * MIN), { 'web/db': 'clear' });
    assert.deepEqual(await states(stopped('APP, x'), T0 + 3 * MIN), { 'web/app': 'firing' });

    see(T0 + 4 * MIN, { app: false, db: false, job: false }, 'offline');
    assert.deepEqual(await states(stopped(), T0 + 9 * MIN), { 'web/app': 'hold', 'web/db': 'hold' }, 'nobody knows while the host is down');
    see(T0 + 10 * MIN, { db: true, job: false });
    assert.deepEqual(await states(stopped(), T0 + 10 * MIN), { 'web/db': 'clear' }, 'a removed container is forgotten');
  });
});

describe('container health rules', () => {
  it('fires once a container has failed its health check for long enough', async () => {
    const { noteContainers } = await import('../alerts/evaluate');
    const sick = (containers = '') => rule({ condition: { kind: 'absence', subject: 'health', containers, minutes: 5 } });
    const see = (at: number, health: string, status = 'online') => {
      hosts = [{ id: 'web', status, containers: [{ name: 'app', running: true, health }, { name: 'plain', running: true }] }];
      noteContainers(model.hostsOf(provider), at);
    };
    see(T0, 'healthy');
    assert.deepEqual(await states(sick(), T0), { 'web/app': 'clear' }, 'one without a health check has no say');
    see(T0 + MIN, 'unhealthy');
    assert.deepEqual(await states(sick(), T0 + 2 * MIN), { 'web/app': 'hold' });
    assert.deepEqual(await states(sick(), T0 + 6 * MIN), { 'web/app': 'firing' });
    assert.deepEqual(await states(sick('!app'), T0 + 6 * MIN), {});
    see(T0 + 7 * MIN, 'unhealthy', 'offline');
    assert.deepEqual(await states(sick(), T0 + 7 * MIN), { 'web/app': 'hold' });
    see(T0 + 8 * MIN, 'starting');
    assert.deepEqual(await states(sick(), T0 + 8 * MIN), { 'web/app': 'clear' });
  });
});

describe('log rules', () => {
  const NGINX = { source: 'journal', unit: 'nginx', container: '', image: '', project: '', service: '' };
  const lines = (host: string, n: number, at: number, text = 'connection refused', level = 3) =>
    logs.insertLines(host, [NGINX], Array.from({ length: n }, (_, i) => [0, (at + i) * 1_000, level, text] as [number, number, number, string]));
  const logRule = (over: Partial<Extract<RuleInput['condition'], { kind: 'log' }>> = {}, more: Partial<RuleInput> = {}) =>
    rule({ condition: { kind: 'log', query: 'level:error "connection refused"', op: 'atLeast', count: 5, minutes: 5, ...over }, ...more });

  it('counts matching lines per host', async () => {
    hosts = [{ id: 'web', key: 'agent-1', status: 'online' }, { id: 'db', status: 'online' }];
    lines('agent-1', 5, T0 - 4 * MIN);
    lines('agent-1', 50, T0 - 4 * MIN, 'connection refused', 6);
    lines('agent-1', 50, T0 - 4 * MIN, 'all good');
    lines('db', 4, T0 - 4 * MIN);
    const readings = await evaluate(logRule(), T0);
    assert.deepEqual(readings.map((r) => [r.host.key, r.state, r.value]), [['agent-1', 'firing', 5], ['db', 'clear', 4]]);
    assert.equal(readings[0].summary, 'At least 5 matching lines in 5 minutes');
    assert.deepEqual(await states(logRule(), T0 + 2 * MIN), { 'agent-1': 'clear', db: 'clear' }, 'old lines drop out');
    assert.deepEqual(await states(logRule({ query: 'host:web refused level:error' }), T0), { 'agent-1': 'firing', db: 'clear' }, 'names in the query work as on the Logs page');
  });

  it('notices silence, but not its own', async () => {
    const quiet = logRule({ query: 'unit:nginx', op: 'fewerThan', count: 1, minutes: 10 });
    lines('web', 1, T0 - 5 * MIN, 'hello', 6);
    assert.deepEqual(await states(quiet, T0), { '': 'clear' });
    assert.deepEqual(await states(quiet, T0 + 6 * MIN), { '': 'firing' });
    assert.deepEqual(await states(quiet, T0 + 6 * MIN, T0), { '': 'hold' }, 'we have not listened long enough');
    const perHost = { ...quiet, hosts: ['web'] };
    assert.deepEqual(await states(perHost, T0 + 6 * MIN), { web: 'firing' });
    hosts[0].status = 'offline';
    assert.deepEqual(await states(perHost, T0 + 6 * MIN), { web: 'hold' }, 'a host that is down has its own rule');
  });

  it('finds past alerts, by text and by level alone', async () => {
    const { preview } = await import('../alerts/preview');
    const past = async (input: RuleInput) => (await preview(input, world(T0))).past!;
    const at = Math.floor(T0 / MIN) * MIN - 3 * HOUR;
    lines('web', 6, at);
    lines('web', 4, at - 5 * HOUR);
    // The first counts lines, the second reads the counts per minute
    for (const query of ['level:error "connection refused"', 'level:error']) {
      const found = await past(logRule({ query }));
      assert.deepEqual(found.periods, [{ host: 'web', hostName: 'web', from: at, to: at + 5 * MIN }], query);
      assert.equal(found.complete, true);
    }
    assert.deepEqual((await past(logRule({ count: 7 }))).periods, []);
  });

  it('refuses a query that makes no sense', () => {
    assert.throws(() => logRule({ query: 'level:loud' }), /no level/);
  });
});

describe('usual range', () => {
  const STEP = 5 * MIN;
  const days = 15;
  const grid = { from: T0 - days * DAY, stepMs: STEP };
  /** Two weeks of a quiet host, busy from 02:00 to 03:00 UTC every night. */
  const history = (tweak: (day: number, hour: number) => number | null | undefined = () => undefined) =>
    Array.from({ length: (days * DAY) / STEP }, (_, i) => {
      const ts = grid.from + i * STEP;
      const hour = (ts % DAY) / HOUR;
      // Whole days, or a test that runs around noon spreads one bad day over two
      const day = Math.floor(T0 / DAY) - Math.floor(ts / DAY);
      const t = tweak(day, hour);
      return t !== undefined ? t : (hour >= 2 && hour < 3 ? 70 : 10) + (i % 5);
    });
  const midnight = Math.floor(T0 / DAY) * DAY - DAY;

  it('knows the time of day', () => {
    const at = usual.usualRange('cpu', history(), grid);
    const night = at(midnight + 2.5 * HOUR)!;
    const noon = at(midnight + 12 * HOUR)!;
    assert.ok(night.high > 74 && night.high <= 100, `night ${JSON.stringify(night)}`);
    assert.ok(noon.high > 14 && noon.high < 30, `noon ${JSON.stringify(noon)}`);
    assert.ok(noon.low >= 0 && noon.low < 10);
  });

  it('forgets one bad day, and takes a lasting change for normal', () => {
    const noon = midnight + 12 * HOUR;
    const once = usual.usualRange('cpu', history((day, h) => (day === 5 && h >= 11 && h < 13 ? 95 : undefined)), grid)(noon)!;
    assert.ok(once.high < 30, `one outlier must not widen the range: ${JSON.stringify(once)}`);
    const lasting = usual.usualRange('cpu', history((day, h) => (day >= 1 && day <= 4 && h >= 11 && h < 13 ? 50 : undefined)), grid)(noon)!;
    assert.ok(lasting.high >= 50, `several days are the new normal: ${JSON.stringify(lasting)}`);
  });

  it('says nothing without a few days to go by', () => {
    const at = (known: number) => usual.usualRange('cpu', history((day) => (day > known ? null : undefined)), grid)(midnight + 12 * HOUR);
    assert.equal(at(2), null);
    assert.notEqual(at(6), null);
  });

  it('is stricter when it should be sensitive', () => {
    const high = (s: 'low' | 'medium' | 'high') => usual.usualRange('cpu', history(), grid, s)(midnight + 12 * HOUR)!.high;
    assert.ok(high('high') < high('medium') && high('medium') < high('low'));
  });

  it('finds stretches, not single points', () => {
    const at = () => ({ low: 0, high: 20 });
    const values = [10, 50, 10, 50, 60, 55, 10, 50, null, 50, 50, 50];
    const found = usual.unusualPeriods(values, { from: 0, stepMs: STEP }, at, 0, values.length * STEP, 15 * MIN);
    assert.deepEqual(found.map((p) => [p.from / STEP, p.to / STEP, p.value, p.direction]), [[3, 6, 60, 'above'], [9, 12, 50, 'above']]);
  });

  it('drives a rule and the band in the explorer', async () => {
    const put = db.getDb().prepare('INSERT INTO metrics_rollup (server_id, ts, n, up_n, cpu, cpu_max) VALUES (?, ?, 20, 20, ?, ?)');
    db.getDb().transaction(() => history((day, h) => (T0 - (day * DAY) - 1 >= 0 ? undefined : h)).forEach((v, i) => put.run('web', grid.from + i * STEP, v, v)))();
    const r = rule({ condition: { kind: 'anomaly', metric: 'cpu', direction: 'above', sensitivity: 'medium', minutes: 15 } });
    assert.deepEqual(await states(r, T0), { web: 'clear' });
    db.getDb().prepare('UPDATE metrics_rollup SET cpu = 99 WHERE ts >= ?').run(T0 - 15 * MIN);
    usual.forgetUsual();
    const [reading] = await evaluate(r, T0);
    assert.equal(reading.state, 'firing');
    assert.match(reading.summary, /^CPU above its usual \d+% to \d+% for 15 minutes$/);
    assert.deepEqual(await states({ ...r, condition: { ...r.condition, direction: 'below' } as RuleInput['condition'] }, T0), { web: 'clear' });

    const params = new URLSearchParams({ metric: 'cpu', from: String(T0 - HOUR), to: String(T0), stepMs: String(STEP), band: 'web', host: 'web' });
    const { status, json } = await api('GET', `/api/metrics/usual?${params}`);
    assert.equal(status, 200);
    const [web] = json.hosts;
    assert.equal(web.high.length, 12);
    assert.ok(web.high.every((v: number) => v > 10 && v < 99));
    assert.deepEqual(web.periods.map((p: any) => [p.from, p.to, p.direction, p.value]), [[T0 - 15 * MIN, T0, 'above', 99]]);
    params.set('metric', 'disk');
    assert.equal((await api('GET', `/api/metrics/usual?${params}`)).status, 400, 'storage only grows');
  });
});

describe('incidents', () => {
  const HOT = { cpu: 99 };

  it('opens one, waits a moment, tells people once, and says when it is over', async () => {
    const id = addChannel('Chat', 'discord', {}, { url: `${chatUrl}/hook` });
    add({ name: 'High CPU', condition: cpuAbove(1), note: 'Look at the transcoder first.' });
    const engine = new engineModule.AlertEngine(provider, 0);
    record('web', T0 - 2 * MIN, T0, HOT);
    await engine.tick(T0);
    const [incident] = allIncidents();
    assert.equal(incident.title, 'High CPU: web');
    assert.equal(incident.status, 'open');
    assert.deepEqual(deliveries(), [], 'nothing goes out right away');

    record('web', T0, T0 + 30 * SEC, HOT);
    await engine.tick(T0 + 30 * SEC);
    record('web', T0 + 30 * SEC, T0 + MIN, HOT);
    await engine.tick(T0 + MIN);
    assert.deepEqual(deliveries().map((d) => [d.channel_id, d.event]), [[id, 'firing']]);
    const message = JSON.parse(deliveries()[0].message);
    assert.match(message.text, /web: CPU above 90% for 1 minute, now 99%/);
    assert.match(message.text, /Look at the transcoder first\./);

    record('web', T0 + MIN, T0 + 3 * MIN);
    await engine.tick(T0 + 3 * MIN);
    assert.equal(allIncidents()[0].status, 'resolved');
    assert.deepEqual(deliveries().map((d) => d.event), ['firing', 'resolved']);
    const feed = db.getNotifications(10);
    assert.deepEqual(feed.map((n) => [n.title, n.severity, n.incident_id]), [['Resolved: High CPU: web', 'success', incident.id], ['High CPU: web', 'warning', incident.id]]);
  });

  it('keeps quiet about trouble that is over before the first message', async () => {
    addChannel('Chat', 'discord', {}, { url: `${chatUrl}/hook` });
    add({ condition: cpuAbove(1) });
    const engine = new engineModule.AlertEngine(provider, 0);
    record('web', T0 - 2 * MIN, T0, HOT);
    await engine.tick(T0);
    db.getDb().exec('DELETE FROM metrics');
    record('web', T0 - 2 * MIN, T0 + 15 * SEC);
    await engine.tick(T0 + 15 * SEC);
    await engine.tick(T0 + MIN);
    assert.equal(allIncidents()[0].status, 'resolved');
    assert.deepEqual(deliveries(), []);
    assert.equal(db.getUnreadCount(), 0);
  });

  /** Feed readings straight in, to test what incidents make of them. */
  const say = (r: ReturnType<typeof add>, host: string, state: 'firing' | 'clear', now: number, muted = false, resource = '') =>
    incidents.applyReadings(r, [{ host: { key: host, name: host }, resource, state, value: 1, summary: 's', since: now }], () => muted, now);

  it('puts what breaks together into one incident', () => {
    const cpu = add({ name: 'CPU', condition: cpuAbove() });
    const down = add({ name: 'Down', severity: 'critical', condition: { kind: 'absence', subject: 'host', containers: '', minutes: 2 } });
    say(cpu, 'a', 'firing', T0);
    say(down, 'a', 'firing', T0 + MIN); // same host
    say(down, 'b', 'firing', T0 + 2 * MIN); // same rule
    say(cpu, 'c', 'firing', T0 + 30 * MIN); // same rule, but much later
    const [first, second] = allIncidents();
    assert.equal(allIncidents().length, 2);
    assert.equal(first.title, 'Down: a and 2 more');
    assert.equal(first.severity, 'critical');
    assert.equal(second.title, 'CPU: c');
    say(cpu, 'a', 'clear', T0 + 31 * MIN);
    say(down, 'a', 'clear', T0 + 31 * MIN);
    assert.equal(allIncidents()[0].status, 'open', 'b is still down');
    say(down, 'b', 'clear', T0 + 32 * MIN);
    assert.equal(allIncidents()[0].status, 'resolved');
  });

  it('continues an incident that comes straight back, but not one somebody closed', () => {
    const r = add({ condition: cpuAbove() });
    say(r, 'a', 'firing', T0);
    say(r, 'a', 'clear', T0 + MIN);
    say(r, 'a', 'firing', T0 + 5 * MIN);
    assert.equal(allIncidents().length, 1);
    assert.equal(allIncidents()[0].status, 'open');
    incidents.closeIncident(allIncidents()[0].id, 'ann', T0 + 6 * MIN);
    say(r, 'a', 'firing', T0 + 7 * MIN);
    assert.equal(allIncidents().length, 1, 'still firing is not news');
    assert.equal(allIncidents()[0].resolved_by, 'ann');
    say(r, 'a', 'clear', T0 + 8 * MIN);
    say(r, 'a', 'firing', T0 + 9 * MIN);
    assert.equal(allIncidents().length, 2);
  });

  it('writes again when it gets worse, soon; when it only grows, later', async () => {
    addChannel('Chat', 'discord', {}, { url: `${chatUrl}/hook` });
    const warn = add({ name: 'Warn', condition: cpuAbove(), enabled: true });
    const crit = add({ name: 'Crit', severity: 'critical', condition: cpuAbove() });
    hosts = [];
    const engine = new engineModule.AlertEngine(provider, T0);
    const tick = (at: number) => engine.tick(at);
    const events = () => deliveries().map((d) => d.event);
    say(warn, 'a', 'firing', T0);
    await tick(T0 + 30 * SEC);
    assert.deepEqual(events(), ['firing']);
    say(warn, 'b', 'firing', T0 + MIN);
    await tick(T0 + 2 * MIN);
    assert.deepEqual(events(), ['firing'], 'one more of the same can wait');
    await tick(T0 + 6 * MIN);
    assert.deepEqual(events(), ['firing', 'update']);
    say(crit, 'a', 'firing', T0 + 6.5 * MIN);
    await tick(T0 + 7 * MIN);
    assert.deepEqual(events(), ['firing', 'update', 'update'], 'worse cannot');
  });

  it('reminds until somebody takes it', async () => {
    addChannel('Pager', 'discord', {}, { url: `${chatUrl}/hook` }, { repeatMinutes: 60 });
    const r = add({ condition: cpuAbove() });
    hosts = [];
    const engine = new engineModule.AlertEngine(provider, T0 + 10 * HOUR);
    say(r, 'a', 'firing', T0);
    await engine.tick(T0 + MIN);
    await engine.tick(T0 + 50 * MIN);
    assert.equal(deliveries().length, 1);
    await engine.tick(T0 + 62 * MIN);
    await engine.tick(T0 + 63 * MIN);
    assert.deepEqual(deliveries().map((d) => d.event), ['firing', 'reminder']);
    incidents.acknowledge(allIncidents()[0].id, 'ann', T0 + 64 * MIN);
    await engine.tick(T0 + 5 * HOUR);
    assert.equal(deliveries().length, 2);
  });

  it('keeps silenced alerts out, until the silence ends', () => {
    const r = add({ condition: cpuAbove() });
    say(r, 'a', 'firing', T0, true);
    assert.equal(allIncidents().length, 0);
    assert.equal(incidents.firingAlerts().length, 1, 'but it is on record');
    say(r, 'a', 'firing', T0 + MIN, false);
    assert.equal(allIncidents().length, 1);
  });

  it('ends alerts whose rule or host is gone', async () => {
    const r = add({ condition: cpuAbove(1) });
    record('web', T0 - 2 * MIN, T0, HOT);
    const engine = new engineModule.AlertEngine(provider, 0);
    await engine.tick(T0);
    hosts = [];
    await engine.tick(T0 + 5 * MIN);
    assert.equal(incidents.firingAlerts().length, 1, 'a list can be short for a moment');
    await engine.tick(T0 + 11 * MIN);
    assert.equal(incidents.firingAlerts().length, 0);

    say(r, 'x', 'firing', T0);
    store.updateRule(r.id, { ...rule({ condition: cpuAbove(1) }), enabled: false });
    await engine.tick(T0 + 12 * MIN);
    assert.equal(incidents.firingAlerts().length, 0);
    assert.match(String((db.getDb().prepare('SELECT resolution FROM alerts ORDER BY id DESC').get() as any).resolution), /switched off/);
  });
});

describe('silences and maintenance', () => {
  const at = (iso: string) => Date.parse(iso);
  const nightly = { startsAt: 0, endsAt: null, repeat: { days: [0, 1, 2, 3, 4, 5, 6], start: '23:30', minutes: 60, timeZone: 'Europe/Berlin' } };

  it('repeats at local time, past midnight', () => {
    // 23:30 in Berlin is 22:30 UTC in winter
    assert.deepEqual(mutes.currentOrNext(nightly, at('2026-01-10T12:00:00Z')), { from: at('2026-01-10T22:30:00Z'), to: at('2026-01-10T23:30:00Z') });
    assert.deepEqual(mutes.currentOrNext(nightly, at('2026-01-10T23:10:00Z')), { from: at('2026-01-10T22:30:00Z'), to: at('2026-01-10T23:30:00Z') });
    assert.deepEqual(mutes.currentOrNext(nightly, at('2026-07-10T12:00:00Z'))!.from, at('2026-07-10T21:30:00Z'), 'and an hour earlier in summer');
    const sundays = { ...nightly, repeat: { ...nightly.repeat, days: [0], start: '02:30' } };
    assert.equal(mutes.currentOrNext(sundays, at('2026-01-05T00:00:00Z'))!.from, at('2026-01-11T01:30:00Z'));
    // 02:30 does not exist on 29 March 2026 in Berlin
    assert.equal(mutes.currentOrNext(sundays, at('2026-03-28T12:00:00Z'))!.from, at('2026-03-29T01:30:00Z'));
    assert.equal(mutes.currentOrNext({ ...nightly, endsAt: at('2026-01-10T12:00:00Z') }, at('2026-01-10T12:00:00Z')), null);
  });

  it('matches hosts and rules together', () => {
    mutes.createMute(mutes.muteSchema.parse({ kind: 'silence', name: 'x', hosts: ['a'], rules: ['r1'], endsAt: T0 + HOUR }), 'ann', T0);
    const quiet = mutes.muteCheck(T0 + MIN);
    assert.deepEqual([quiet('r1', 'a'), quiet('r1', 'b'), quiet('r2', 'a')], [true, false, false]);
    assert.equal(mutes.muteCheck(T0 + HOUR)('r1', 'a'), false);
  });

  it('refuses a silence without an end', () => {
    assert.equal(mutes.muteSchema.safeParse({ kind: 'silence', name: 'x', endsAt: null }).success, false);
    assert.equal(mutes.muteSchema.safeParse({ kind: 'maintenance', name: 'x', endsAt: null, repeat: { ...nightly.repeat, timeZone: 'Mars/Base' } }).success, false);
  });
});

describe('channels', () => {
  const message: import('../alerts/channels').Message = {
    event: 'firing', severity: 'critical', title: 'Down: <db> & "co"', text: 'a @everyone\nb', at: T0, url: 'https://nexora.lan/alerts/incidents/7',
  };
  const sendTo = (id: string) => channels.send(channels.listChannels().find((c) => c.id === id)!, message);

  it('speaks every dialect', async () => {
    await sendTo(addChannel('n', 'ntfy', { url: chatUrl, topic: 'lab' }, { token: 'tk_1' }));
    await sendTo(addChannel('g', 'gotify', { url: `${chatUrl}/gotify/` }, { token: 'gt' }));
    await sendTo(addChannel('d', 'discord', {}, { url: `${chatUrl}/discord` }));
    await sendTo(addChannel('s', 'slack', {}, { url: `${chatUrl}/slack` }));
    await sendTo(addChannel('t', 'telegram', { chatId: '42', apiUrl: chatUrl }, { botToken: '1:abc' }));
    await sendTo(addChannel('w', 'webhook', { url: `${chatUrl}/hook` }, { signingKey: 'k', authorization: 'Bearer z' }));
    const [ntfy, gotify, discord, slack, telegram, webhook] = inbox;

    assert.deepEqual([ntfy.path, ntfy.headers.authorization, ntfy.body.topic, ntfy.body.priority, ntfy.body.click], ['/', 'Bearer tk_1', 'lab', 5, message.url]);
    assert.deepEqual([gotify.path, gotify.headers['x-gotify-key'], gotify.body.priority], ['/gotify/message', 'gt', 8]);
    assert.deepEqual(discord.body.allowed_mentions, { parse: [] });
    assert.equal(discord.body.embeds[0].url, message.url);
    assert.equal(slack.body.attachments[0].title, 'Down: &lt;db&gt; &amp; "co"');
    assert.equal(telegram.path, '/bot1%3Aabc/sendMessage');
    assert.ok(telegram.body.text.startsWith('🔴 <b>Down: &lt;db&gt; &amp; "co"</b>\n\na @everyone'), telegram.body.text);
    assert.equal(webhook.headers.authorization, 'Bearer z');
    assert.equal(webhook.headers['x-nexora-signature'], `sha256=${crypto.createHmac('sha256', 'k').update(webhook.raw).digest('hex')}`);
    assert.equal(webhook.body.event, 'firing');
  });

  it('gives up on what cannot work and retries the rest, without repeating secrets', async () => {
    const id = addChannel('t', 'telegram', { chatId: '42', apiUrl: chatUrl }, { botToken: 'sekrit' });
    const channel = { id };
    const row = () => db.getDb().prepare('SELECT status, attempts, error, next_at FROM alert_deliveries ORDER BY id DESC').get() as { status: string; attempts: number; error: string; next_at: number };

    answer = { status: 401 };
    deliver.enqueue(channel, message, null);
    await deliver.deliverDue();
    assert.deepEqual([row().status, row().error], ['failed', 'answered 401 Unauthorized']);
    assert.equal(channels.listChannels()[0].lastError, 'answered 401 Unauthorized');

    answer = { status: 429, headers: { 'Retry-After': '120' } };
    deliver.enqueue(channel, message, null);
    await deliver.deliverDue();
    assert.equal(row().status, 'pending');
    assert.ok(row().next_at > Date.now() + 100 * SEC);
    // A later message waits its turn
    deliver.enqueue(channel, { ...message, event: 'resolved' }, null);
    const calls = inbox.length;
    await deliver.deliverDue();
    assert.equal(inbox.length, calls);

    answer = { status: 200 };
    db.getDb().exec("UPDATE alert_deliveries SET next_at = 0 WHERE status = 'pending'");
    await deliver.deliverDue();
    assert.deepEqual(deliveries().map((d) => d.status), ['failed', 'sent', 'sent']);
    assert.equal(channels.listChannels()[0].lastError, null);

    answer = { status: 302, headers: { Location: `${chatUrl}/elsewhere` } };
    await assert.rejects(sendTo(id), /redirect/);
    const dead = addChannel('x', 'webhook', { url: 'http://127.0.0.1:1/path-with-sekrit' });
    await assert.rejects(sendTo(dead), (err: Error) => /could not be reached/.test(err.message) && !err.message.includes('sekrit'));
  });

  it('does not send to cloud metadata, and to its own machine only in development', async () => {
    const { refusal } = await import('../security/outbound');
    const port = new URL(chatUrl).port;
    const hook = (url: string) => sendTo(addChannel(url, 'webhook', { url }));
    const never = ['http://169.254.169.254/latest', 'http://[::ffff:169.254.169.254]/', 'http://[fe80::1]/', 'http://[fd00:ec2::254]/', `http://0.0.0.0:${port}/`, `http://0:${port}/`, `http://[::]:${port}/`];
    // Other ways to write 127.0.0.1, and a name that only turns into it on lookup
    const own = [chatUrl, `http://2130706433:${port}/`, `http://0x7f.1:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, 'http://[::1]/', `http://localhost:${port}/`];

    for (const url of never) await assert.rejects(hook(url), (err: import('../alerts/channels').DeliveryError) => err.permanent && /does not send/.test(err.message), url);
    config.deploymentProfile = 'lan';
    try {
      for (const url of never) await assert.rejects(hook(url), /does not send/, url);
      for (const url of own) await assert.rejects(hook(url), (err: import('../alerts/channels').DeliveryError) => err.permanent && /own machine/.test(err.message), url);
      // The local network is where these services are
      for (const ip of ['192.168.1.20', '10.0.0.5', '172.17.0.1', '100.64.0.7', 'fd12::5', '1.1.1.1']) assert.equal(refusal(ip), null, ip);
    } finally {
      config.deploymentProfile = 'development';
    }
    assert.equal(inbox.length, 0);
    await hook(`http://localhost:${port}/hook`);
    assert.equal(inbox.length, 1);
  });

  it('checks every address a name has', async (t) => {
    const { guardedLookup } = await import('../security/outbound');
    const dns = (await import('node:dns')).default;
    let found: import('node:dns').LookupAddress[] = [];
    t.mock.method(dns, 'lookup', ((_host: string, options: { all?: boolean }, done: (...args: unknown[]) => void) => (options.all ? done(null, found) : done(null, found[0].address, found[0].family))) as never);
    const look = (all: boolean) => new Promise((resolve) => guardedLookup('gotify.lan', { all }, (err, address) => resolve(err ? err.message : address)));

    found = [{ address: '192.168.1.20', family: 4 }];
    assert.deepEqual([await look(false), await look(true)], ['192.168.1.20', found]);
    found = [{ address: '192.168.1.20', family: 4 }, { address: '169.254.169.254', family: 4 }];
    assert.match(String(await look(true)), /does not send/);
  });

  it('routes by severity and host, and tells only those who knew that it is over', async () => {
    hosts = [];
    const all = addChannel('all', 'discord', {}, { url: `${chatUrl}/1` }, { minSeverity: 'info' });
    const critical = addChannel('critical', 'discord', {}, { url: `${chatUrl}/2` }, { minSeverity: 'critical' });
    const other = addChannel('other host', 'discord', {}, { url: `${chatUrl}/3` }, { minSeverity: 'info', hosts: ['zz'] });
    const firstOnly = addChannel('first only', 'discord', {}, { url: `${chatUrl}/4` }, { minSeverity: 'info', resolved: false });
    void [critical, other];
    const r = add({ condition: cpuAbove() });
    const engine = new engineModule.AlertEngine(provider, T0 + HOUR);
    const say = (state: 'firing' | 'clear', now: number) => incidents.applyReadings(r, [{ host: { key: 'a', name: 'a' }, resource: '', state, value: 1, summary: 's', since: now }], () => false, now);
    say('firing', T0);
    await engine.tick(T0 + MIN);
    const late = addChannel('late', 'discord', {}, { url: `${chatUrl}/5` }, { minSeverity: 'info' });
    say('clear', T0 + 2 * MIN);
    await engine.tick(T0 + 2 * MIN);
    assert.deepEqual(new Set(deliveries().filter((d) => d.event === 'firing').map((d) => d.channel_id)), new Set([all, firstOnly]));
    assert.deepEqual(deliveries().filter((d) => d.event === 'resolved').map((d) => d.channel_id), [all]);
    assert.ok(!deliveries().some((d) => d.channel_id === late));
  });

  it('sends nothing for real in a demo', async () => {
    config.mockMode = true;
    const list = channels.listChannels();
    assert.ok(list.length > 0);
    for (const c of list) await channels.send(c, message);
    deliver.announceSystem('Login', 'x', 'info');
    assert.equal(inbox.length, 0);
    assert.equal(deliveries().length, 0);
  });

  it('carries messages about Nexora itself only where asked', () => {
    const yes = addChannel('a', 'discord', {}, { url: chatUrl }, { system: true });
    addChannel('b', 'discord', {}, { url: chatUrl });
    deliver.announceSystem('Login', 'x', 'info');
    assert.deepEqual(deliveries().map((d) => [d.channel_id, d.event]), [[yes, 'system']]);
  });
});

describe('mail', () => {
  /** Speaks as real servers do: many lines at once, and secrets only after STARTTLS. */
  function mailServer(credentials: { key: string; cert: string }, encrypts = true) {
    const seen: string[] = [];
    let secure = false;
    const converse = (socket: net.Socket) => {
      let buffer = '';
      let body = false;
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => {
        buffer += chunk;
        for (let end = buffer.indexOf('\r\n'); end !== -1; end = buffer.indexOf('\r\n')) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          seen.push(line);
          if (body) {
            if (line !== '.') continue;
            body = false;
            socket.write('250 2.0.0 queued\r\n');
          } else if (line.startsWith('EHLO')) socket.write(`250-mail.test\r\n250-SIZE 1000\r\n${secure || !encrypts ? '250-AUTH PLAIN LOGIN' : '250-STARTTLS'}\r\n250 8BITMIME\r\n`);
          else if (line === 'STARTTLS') {
            socket.write('220 go ahead\r\n');
            socket.removeAllListeners('data');
            secure = true;
            converse(new tls.TLSSocket(socket, { isServer: true, ...credentials }));
            return;
          } else if (!secure && encrypts) socket.write('530 5.7.0 Must issue a STARTTLS command first\r\n');
          else if (line === 'AUTH LOGIN') socket.write('334 VXNlcm5hbWU6\r\n');
          else if (line === Buffer.from('bot').toString('base64')) socket.write('334 UGFzc3dvcmQ6\r\n');
          else if (line === Buffer.from('pw').toString('base64')) socket.write('235 ok\r\n');
          else if (line.startsWith('RCPT') && line.includes('nobody')) socket.write('550 5.1.1 no such user\r\n');
          else if (line === 'DATA') {
            body = true;
            socket.write('354 go\r\n');
          } else socket.write('250 ok\r\n');
        }
      });
    };
    const srv = net.createServer((s) => {
      secure = false;
      converse(s);
      s.write('220-welcome\r\n220 mail.test ESMTP\r\n');
    });
    return { srv, seen };
  }

  it('gets through STARTTLS and multi-line replies', async () => {
    const { getServerCredentials } = await import('../security/agentPki');
    const { keyPem, certPem } = getServerCredentials();
    const { srv, seen } = mailServer({ key: keyPem, cert: certPem });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const opts = { host: '127.0.0.1', port: (srv.address() as AddressInfo).port, user: 'bot', password: 'pw', from: 'lab@test.lan', tls: 'any' as const };
      const text = `${'line '.repeat(60)}\n.\nend`;
      await smtp.sendEmail({ ...opts, to: 'me@test.lan', subject: '🔴 Down: web\r\nBcc: evil@test.lan', text });
      assert.ok(seen.includes('MAIL FROM:<lab@test.lan>') && seen.includes('RCPT TO:<me@test.lan>'));
      assert.ok(!seen.some((l) => l.startsWith('Bcc:')), 'a title cannot add headers');
      const subject = seen.slice(seen.findIndex((l) => l.startsWith('Subject:'))).filter((l, i) => i === 0 || l.startsWith(' ')).join('');
      const decoded = [...subject.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((m) => Buffer.from(m[1], 'base64').toString()).join('');
      assert.equal(decoded, '🔴 Down: web Bcc: evil@test.lan');
      const body = seen.slice(seen.indexOf('', seen.findIndex((l) => l.startsWith('Subject:'))) + 1, seen.indexOf('.'));
      assert.ok(body.every((l) => l.length <= 76));
      assert.equal(Buffer.from(body.join(''), 'base64').toString(), text);
      await assert.rejects(smtp.sendEmail({ ...opts, to: 'nobody@test.lan', subject: 'x', text }), /SMTP error: 550/);
      await assert.rejects(smtp.sendEmail({ ...opts, port: 1, to: 'me@test.lan', subject: 'x', text }), /ECONNREFUSED/);
    } finally {
      srv.close();
    }
  });

  it('gives the password only to a server it can be sure about', async () => {
    const { getServerCredentials } = await import('../security/agentPki');
    const { keyPem, certPem } = getServerCredentials();
    const password = Buffer.from('pw').toString('base64');
    const attempt = async (encrypts: boolean, tls?: 'verify' | 'any' | 'none') => {
      const { srv, seen } = mailServer({ key: keyPem, cert: certPem }, encrypts);
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
      const result = await smtp
        .sendEmail({ host: '127.0.0.1', port: (srv.address() as AddressInfo).port, user: 'bot', password: 'pw', from: 'lab@test.lan', to: 'me@test.lan', subject: 'x', text: 'x', tls })
        .then(() => 'sent', (err: Error) => err.message);
      srv.close();
      return { result, told: seen.includes(password) };
    };
    // Without a choice, it is the strict one
    const stranger = await attempt(true);
    assert.match(stranger.result, /certificate is not trusted/);
    assert.equal(stranger.told, false);
    for (const mode of ['verify', 'any'] as const) {
      const clear = await attempt(false, mode);
      assert.match(clear.result, /offers no encryption/);
      assert.equal(clear.told, false);
    }
    assert.deepEqual(await attempt(true, 'any'), { result: 'sent', told: true });
    assert.deepEqual(await attempt(false, 'none'), { result: 'sent', told: true });
  });
});

describe('alerts API', () => {
  const body = { name: 'High CPU', severity: 'warning', condition: { kind: 'metric', metric: 'cpu', op: 'above', value: 90, minutes: 5 } };

  it('manages rules, with reasons when it refuses', async () => {
    const created = await api('POST', '/api/alerts/rules', body);
    assert.equal(created.status, 201);
    const { id } = created.json.rule;
    assert.equal((await api('PUT', `/api/alerts/rules/${id}`, { ...body, enabled: false })).json.rule.enabled, false);
    const list = await api('GET', '/api/alerts/rules');
    assert.deepEqual(list.json.rules.map((r: any) => [r.name, r.enabled, r.createdBy, r.firing]), [['High CPU', false, 'admin', 0]]);
    assert.deepEqual(list.json.hosts, [{ key: 'web', id: 'web', name: 'web', containers: [] }]);
    const bad = await api('POST', '/api/alerts/rules', { ...body, name: '', condition: { kind: 'log', query: 'level:loud', op: 'atLeast', count: 1, minutes: 5 } });
    assert.equal(bad.status, 400);
    assert.match(bad.json.message, /name: give it a name/);
    assert.match(bad.json.message, /no level "loud"/);
    assert.equal((await api('DELETE', `/api/alerts/rules/${id}`)).status, 200);
    assert.equal((await api('DELETE', `/api/alerts/rules/${id}`)).status, 404);
  });

  it('previews what a rule would do', async () => {
    const real = Math.floor(Date.now() / (5 * MIN)) * 5 * MIN;
    const put = db.getDb().prepare('INSERT INTO metrics_rollup (server_id, ts, n, up_n, cpu, cpu_max) VALUES (?, ?, 20, 20, ?, ?)');
    for (let i = 1; i <= 288; i++) put.run('web', real - i * 5 * MIN, i >= 100 && i < 106 ? 95 : 10, 99);
    const { json } = await api('POST', '/api/alerts/rules/preview', { ...body, condition: { ...body.condition, minutes: 20 } });
    assert.deepEqual(json.past.periods, [{ host: 'web', hostName: 'web', from: real - 105 * 5 * MIN, to: real - 99 * 5 * MIN }]);
    assert.equal(json.now.length, 1);
  });

  it('puts what agents report into words', async () => {
    const { readable } = await import('../alerts/timeline');
    assert.equal(readable('cpu_high is 96.2% (high)'), 'CPU high, 96.2%');
    assert.equal(readable('max_temp is 61°C (normal)'), 'Highest temperature back to normal, 61°C');
    assert.equal(readable('Disk sda is failing (high)'), 'Disk sda is failing (high)');
  });

  it('lets people work on an incident, and tells its story', async () => {
    const now = Date.now();
    const r = add({ ...body, name: 'High CPU', note: 'Check fans' } as RuleInput, now);
    incidents.applyReadings(r, [{ host: { key: 'web', name: 'web' }, resource: '', state: 'firing', value: 97, summary: 's', since: now }], () => false, now);
    db.insertNotification({ id: 'n1', title: 'Container Stopped', message: 'app stopped\nImage: x', severity: 'warning', timestamp: now - MIN, read: 0, server_id: 'web', incident_id: null });
    const [{ id }] = allIncidents();
    assert.equal((await api('GET', '/api/health/global')).json.activeAlerts, 1);
    assert.equal((await api('POST', `/api/alerts/incidents/${id}/acknowledge`)).status, 200);
    assert.equal((await api('POST', `/api/alerts/incidents/${id}/acknowledge`)).status, 409);
    assert.equal((await api('POST', `/api/alerts/incidents/${id}/notes`, { text: 'on it' })).status, 200);
    const one = (await api('GET', `/api/alerts/incidents/${id}`)).json;
    assert.deepEqual(one.timeline.map((e: any) => [e.kind, e.actor ?? null]), [['event', null], ['opened', null], ['acknowledged', 'admin'], ['note', 'admin']]);
    assert.deepEqual(one.notes, ['Check fans']);
    assert.equal(one.alerts[0].metric, 'cpu');
    const active = (await api('GET', '/api/alerts/incidents?status=active&host=web')).json;
    assert.deepEqual([active.incidents.length, active.open, active.acknowledged], [1, 0, 1]);
    assert.equal((await api('GET', '/api/alerts/incidents?host=other')).json.incidents.length, 0);
    assert.equal((await api('POST', `/api/alerts/incidents/${id}/close`)).status, 200);
    assert.equal((await api('GET', '/api/alerts/incidents?status=active')).json.incidents.length, 0);
  });

  it('keeps channel secrets to itself', async () => {
    const made = await api('POST', '/api/alerts/channels', { name: 'Chat', kind: 'gotify', config: { url: chatUrl }, secrets: { token: 'sekrit-1' } });
    assert.equal(made.status, 201);
    const get = async () => (await api('GET', '/api/alerts/channels')).json;
    assert.ok(!JSON.stringify(await get()).includes('sekrit'));
    assert.deepEqual((await get()).channels[0].secretFields, ['token']);
    // Saving without the token keeps it
    const change = { name: 'Renamed', kind: 'gotify', config: { url: chatUrl }, route: { minSeverity: 'critical' } };
    assert.equal((await api('PUT', `/api/alerts/channels/${made.json.id}`, change)).status, 200);
    assert.deepEqual((await api('POST', `/api/alerts/channels/${made.json.id}/test`)).json, { ok: true, simulated: false });
    assert.equal(inbox[0].headers['x-gotify-key'], 'sekrit-1');
    assert.equal((await get()).channels[0].route.minSeverity, 'critical');
    const without = await api('PUT', `/api/alerts/channels/${made.json.id}`, { ...change, secrets: { token: '' } });
    assert.equal(without.status, 400, 'gotify needs one');
    for (const wrong of [{ kind: 'ntfy', config: { topic: 'a b' } }, { kind: 'webhook', config: { url: 'file:///etc/passwd' } }, { kind: 'email', config: { to: 'x' } }, { kind: 'discord' }]) {
      assert.equal((await api('POST', '/api/alerts/channels', { name: 'x', ...wrong })).status, 400, JSON.stringify(wrong));
    }
    assert.equal((await api('PUT', '/api/alerts/settings', { baseUrl: 'javascript:alert(1)' })).status, 400);
    assert.equal((await api('PUT', '/api/alerts/settings', { baseUrl: 'https://nexora.lan/' })).status, 200);
    assert.equal((await get()).baseUrl, 'https://nexora.lan');
  });

  it('offers the mail server from Settings as a channel', async () => {
    settings.setSetting('security.smtpHost', '127.0.0.1');
    settings.setSetting('security.smtpFrom', 'lab@test.lan');
    const { channels: list } = (await api('GET', '/api/alerts/channels')).json;
    assert.deepEqual(list.map((c: any) => [c.id, c.builtIn, c.config.to, c.route.system]), [['smtp', true, 'lab@test.lan', true]]);
    await api('PUT', '/api/alerts/channels/smtp', { name: 'x', kind: 'email', enabled: false });
    assert.equal((await api('GET', '/api/alerts/channels')).json.channels[0].enabled, false);
    assert.equal((await api('DELETE', '/api/alerts/channels/smtp')).status, 400);
  });

  it('gives every role its share', async () => {
    const { createUser } = await import('../security/users');
    const now = Date.now();
    const r = add(rule({ name: 'Errors', condition: { kind: 'log', query: 'level:error secret-project', op: 'atLeast', count: 1, minutes: 5 } }), now);
    incidents.applyReadings(r, [{ host: { key: 'web', name: 'web' }, resource: '', state: 'firing', value: 1, summary: 's', since: now }], () => false, now);
    const [{ id }] = allIncidents();
    incidents.acknowledge(id, 'admin');

    const tries: Array<[string, string, unknown?]> = [
      ['GET', `/api/alerts/incidents/${id}`], ['GET', '/api/alerts/rules'], ['POST', '/api/alerts/mutes', { kind: 'silence', name: 'x', endsAt: now + HOUR }],
      ['POST', `/api/alerts/incidents/${id}/notes`, { text: 'x' }], ['POST', '/api/alerts/rules', body], ['GET', '/api/alerts/channels'], ['POST', '/api/alerts/channels', {}],
    ];
    const as = async (role: string) => {
      let who = { cookie: '', csrf: '' };
      if (role) {
        createUser({ username: role.toLowerCase(), password: ADMIN_PASSWORD, role: role as 'VIEWER' });
        who = await loginAs(role.toLowerCase(), ADMIN_PASSWORD);
      }
      const out = [];
      for (const [method, p, payload] of tries) out.push((await api(method, p, payload, { cookie: who.cookie, 'x-csrf-token': who.csrf })).status);
      return out;
    };
    assert.deepEqual(await as('VIEWER'), [200, 200, 403, 403, 403, 403, 403]);
    assert.deepEqual(await as('OPERATOR'), [200, 200, 201, 200, 403, 403, 403]);
    assert.deepEqual((await as('')).slice(0, 2), [403, 401], 'guest mode is off');

    settings.setSetting('access.guest.enabled', 'true');
    settings.setSetting('access.guest.scopes', JSON.stringify(['serverStatus']));
    assert.equal((await as(''))[0], 403, 'guests need the notifications scope');
    settings.setSetting('access.guest.scopes', JSON.stringify(['notifications']));
    const seen = await api('GET', `/api/alerts/incidents/${id}`, undefined, { cookie: '' });
    assert.equal(seen.status, 200);
    assert.equal(seen.json.acknowledgedBy, 'somebody', 'guests learn no names');
    assert.ok(!JSON.stringify(seen.json).includes('secret-project') && !JSON.stringify(seen.json).includes('"admin"'));
    assert.equal((await as(''))[1], 401);
    settings.setSetting('access.guest.enabled', 'false');
  });

  it('keeps channels, notes and names from people who may not see them', async () => {
    const { createUser } = await import('../security/users');
    const now = Date.now();
    addChannel('Private Discord', 'discord', {}, { url: `${chatUrl}/hook` });
    add(rule({ name: 'High CPU', note: 'Use the spare key', condition: cpuAbove() }), now - 5 * MIN);
    record('web', now - 12 * MIN, now + 2 * MIN, { cpu: 97 });
    answer = { status: 404 };
    const engine = new engineModule.AlertEngine(provider, 0);
    await engine.tick(now - 5 * MIN);
    await engine.tick(now - 4 * MIN);
    await deliver.deliverDue();
    const [{ id }] = allIncidents();
    incidents.addEvent(id, 'note', now, 'Spare key is under the mat', 'admin');
    incidents.closeIncident(id, 'admin');
    await engine.tick(now + MIN);
    db.getDb().prepare(`INSERT INTO agents (id, host_id, host_name, api_key_prefix, api_key_hash, status, created_at, updated_at) VALUES ('a1', 'web', 'web', 'p', 'h', 'online', 0, 0)`).run();
    db.getDb().prepare(`INSERT INTO agent_events (id, agent_id, timestamp, severity, plugin, resource, message) VALUES ('e1', 'a1', ?, 'warning', 'linux', 'x', 'vpn.service failed')`).run(now);

    const read = async (headers: Record<string, string>) => {
      const one = await api('GET', `/api/alerts/incidents/${id}`, undefined, headers);
      assert.equal(one.status, 200);
      return { text: JSON.stringify(one.json), message: one.json.timeline.find((e: any) => e.kind === 'message') };
    };
    const admin = await read({});
    assert.deepEqual([admin.message.channels[0].name, admin.message.channels[0].error], ['Private Discord', 'answered 404 Not Found']);

    createUser({ username: 'reader', password: ADMIN_PASSWORD, role: 'VIEWER' });
    const who = await loginAs('reader', ADMIN_PASSWORD);
    const viewer = await read({ cookie: who.cookie });
    assert.deepEqual(viewer.message.channels, [{ name: null, status: 'failed', error: null }]);
    assert.match(viewer.text, /under the mat/);
    assert.match(viewer.text, /vpn\.service/);

    settings.setSetting('access.guest.enabled', 'true');
    settings.setSetting('access.guest.scopes', JSON.stringify(['notifications']));
    const guest = await read({ cookie: '' });
    const feed = JSON.stringify((await api('GET', '/api/notifications', undefined, { cookie: '' })).json);
    settings.setSetting('access.guest.enabled', 'false');
    assert.match(feed, /High CPU/);
    assert.match(feed, /Resolved/);
    for (const [where, text] of [['incident', guest.text], ['feed', feed]]) {
      assert.doesNotMatch(text, /spare key|admin|Discord|\b404\b|vpn/i, where); // \b: ids are full of digits
    }
  });

  it('lets a demo play with everything but channels', async () => {
    config.mockMode = true;
    const rejected = await api('POST', '/api/alerts/channels', { name: 'x', kind: 'webhook', config: { url: chatUrl } });
    assert.equal(rejected.json.error, 'demo_mode_restricted');
    const { json } = await api('GET', '/api/alerts/channels');
    assert.equal(json.demo, true);
    assert.deepEqual((await api('POST', `/api/alerts/channels/${json.channels[0].id}/test`)).json, { ok: true, simulated: true });
    assert.equal((await api('POST', '/api/alerts/rules', body)).status, 201);
    assert.equal((await api('POST', '/api/alerts/mutes', { kind: 'silence', name: 'x', endsAt: Date.now() + HOUR })).status, 201);
    assert.equal(store.listRules().length, 1);
    config.mockMode = false;
    assert.equal(store.listRules().length, 0, 'none of it is real');
    store.purgeSimulatedAlerts();
    config.mockMode = true;
    assert.equal(store.listRules().length, 0);
  });
});
