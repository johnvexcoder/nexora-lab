import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { LogLine } from '../logs/service';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-logs-'));
const ADMIN_PASSWORD = 'Zq7!mN4pRt9W';
const HOST = 'agent-host-1';
const MIN = 60_000;
const DAY = 86_400_000;
const now = Date.now();
/** Unix microseconds, `ms` before now. */
const ago = (ms: number) => (now - ms) * 1_000;

const NGINX = { source: 'journal', unit: 'nginx', container: '', image: '', project: '', service: '' };
const SSHD = { ...NGINX, unit: 'sshd' };
const WEB = { source: 'container', unit: '', container: 'web', image: 'web:1', project: 'shop', service: 'front' };

let query: typeof import('../logs/query');
let store: typeof import('../logs/store');
let service: typeof import('../logs/service');
let victoria: typeof import('../logs/victoriaLogs');
let logDb: typeof import('../logs/db');
let config: typeof import('../config')['config'];
let server: http.Server;
let base = '';
let cookie = '';
let csrf = '';
let agentKey = '';

/** Stand-in for VictoriaLogs: keeps what is sent and answers by time range only. */
class FakeVictoriaLogs {
  rows: Array<Record<string, string>> = [];
  queries: string[] = [];
  fail = false;
  started = 1_000;
  /** Queries it still answers before it fails. */
  answers = Infinity;
  private readonly server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (this.fail) return void res.writeHead(503).end('read-only');
      if (req.url === '/metrics') return void res.end(`process_cpu_seconds_total 1\nprocess_start_time_seconds ${this.started}\n`);
      if (req.url!.startsWith('/insert/jsonline?')) {
        this.rows.push(...body.split('\n').map((l) => JSON.parse(l)).map((r) => ({ ...r, _msg: r._msg || 'missing _msg field' })));
        return void res.end();
      }
      const q = new URLSearchParams(body).get('query')!;
      this.queries.push(q);
      if (this.answers-- <= 0) return void res.writeHead(503).end('too slow');
      const [, from, to] = /^_time:\[(\S+), (\S+)\)/.exec(q)!;
      const hits = this.rows.filter((r) => r._time >= from && r._time < to).sort((a, b) => (a._time < b._time ? 1 : -1));
      if (q.includes('max(_time) as last')) {
        return void res.end(hits.map(({ host, source, unit, container, project, _time }) => JSON.stringify({ host, source, unit, container, project, last: _time })).join('\n'));
      }
      if (q.endsWith('| fields _time')) return void res.end(hits.map(({ _time }) => JSON.stringify({ _time })).join('\n'));
      if (q.includes('| stats')) {
        const { host, source, unit, container, severity } = hits[0] ?? {};
        return void res.end(hits.length ? JSON.stringify({ _time: hits[0]._time.slice(0, 11) + '00:00:00Z', host, source, unit, container, severity, n: String(hits.length) }) : '');
      }
      res.end(hits.slice(0, Number(/ limit (\d+)/.exec(q)![1])).map((r) => JSON.stringify(r)).join('\n'));
    });
  });
  async start(): Promise<string> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }
}
const vl = new FakeVictoriaLogs();
let vlUrl = '';

const filterOf = (q: string) => query.compileLogQuery(query.parseLogQuery(q));
const factsOf: import('../logs/store').FactsOf = (s) => ({ ...s, host: [s.host] });
const everything = { fromUs: 0, toUs: (now + MIN) * 1_000 };

async function find(q: string, opts: Partial<{ fromUs: number; toUs: number; limit: number; forward: boolean }> = {}): Promise<string[]> {
  const { lines } = await store.searchLines(filterOf(q), factsOf, { ...everything, limit: 100, ...opts }, new store.Budget(Infinity));
  return lines.map((l) => l.msg);
}

async function api(p: string, init: RequestInit = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(base + p, { ...init, headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json', ...init.headers } });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const send = (body: unknown, key = agentKey) => api('/api/agent/logs', { method: 'POST', headers: { 'x-agent-key': key, cookie: '' }, body: JSON.stringify(body) });

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: ADMIN_PASSWORD,
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '',
  });
  vlUrl = await vl.start();
  ({ config } = await import('../config'));
  query = await import('../logs/query');
  store = await import('../logs/store');
  service = await import('../logs/service');
  victoria = await import('../logs/victoriaLogs');
  logDb = await import('../logs/db');

  const { getDb } = await import('../db/database');
  const { bootstrapSecurity } = await import('../security/boot');
  const { createApp } = await import('../app');
  const { AgentMetricsProvider } = await import('../providers/agentMetricsProvider');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  getDb();
  bootstrapSecurity();
  server = http.createServer(createApp({ metrics: new AgentMetricsProvider(), notifications: new MockNotificationsProvider() }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }) });
  const jar = login.headers.getSetCookie().map((c) => c.split(';')[0]);
  cookie = jar.join('; ');
  csrf = decodeURIComponent(jar.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '');
  const created = await api('/api/admin/agents', { method: 'POST', body: JSON.stringify({ hostId: HOST, hostName: 'box1' }) });
  agentKey = created.json.apiKey ?? created.json.key;
  assert.ok(agentKey, `no agent key in ${JSON.stringify(created)}`);
});

after(() => {
  server.closeAllConnections();
  server.close();
  vl.stop();
  logDb.closeLogDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  logDb.logDb().exec('DELETE FROM logs; DELETE FROM log_counts; DELETE FROM log_streams; DELETE FROM log_hosts; DELETE FROM log_outbox; DELETE FROM log_meta;');
  store.forgetStreams();
  Object.assign(config.logs, { historyDays: 7, maxMb: 1_024 });
  Object.assign(config.victoriaLogs, { url: '', retentionDays: 90 });
  config.mockMode = false;
  Object.assign(vl, { rows: [], queries: [], fail: false });
});

describe('log query', () => {
  const parse = (q: string) => query.parseLogQuery(q);

  it('reads words, phrases, exclusions and fields', () => {
    const q = parse('timeout "connection refused" -health host:docker01 level:error,crit -unit:"my unit",cron');
    assert.deepEqual(q.terms, [{ text: 'timeout', negate: false }, { text: 'connection refused', negate: false }, { text: 'health', negate: true }]);
    assert.deepEqual(q.fields.host, { include: ['docker01'], exclude: [] });
    assert.deepEqual(q.fields.level, { include: ['error', 'critical'], exclude: [] });
    assert.deepEqual(q.fields.unit, { include: [], exclude: ['my unit', 'cron'] });
  });

  it('treats anything that only looks like a field as text', () => {
    assert.deepEqual(parse('http://x:80 status:500 host: - 12:30').terms.map((t) => t.text), ['http://x:80', 'status:500', 'host:', '-', '12:30']);
    assert.deepEqual(parse('"host:web"').terms, [{ text: 'host:web', negate: false }]);
    assert.deepEqual(parse('"never closed').terms, [{ text: 'never closed', negate: false }]);
  });

  it('refuses what it cannot mean, in words', () => {
    assert.throws(() => parse('level:loud'), /no level "loud"/);
    assert.throws(() => parse('a '.repeat(30)), /20 words/);
    assert.throws(() => parse('a'.repeat(2_000)), /1000 characters/);
  });

  it('matches names with wildcards and any case', () => {
    const hits = (q: string, unit: string) => filterOf(q).streamMisses({ host: ['h'], unit, container: '', source: 'journal', project: '' }).length === 0;
    assert.ok(hits('unit:nginx*', 'nginx-proxy') && hits('unit:*proxy', 'nginx-proxy') && hits('unit:NG*x*y', 'nginx-proxy') && hits('unit:*', 'x'));
    assert.ok(!hits('unit:nginx', 'nginx-proxy') && !hits('unit:ab*ba', 'aba') && !hits('-unit:ng*', 'nginx'));
  });
});

describe('log store', () => {
  it('finds lines by text, field and level, newest first', async () => {
    store.insertLines(HOST, [NGINX, WEB], [[0, ago(3_000), 6, 'GET /index 200'], [1, ago(2_000), 3, 'Connection REFUSED by db'], [0, ago(1_000), 4, 'slow 100% of requests']]);
    assert.deepEqual(await find(''), ['slow 100% of requests', 'Connection REFUSED by db', 'GET /index 200']);
    assert.deepEqual(await find('refused'), ['Connection REFUSED by db']);
    assert.deepEqual(await find('"connection refused"'), ['Connection REFUSED by db']);
    assert.deepEqual(await find('-refused -index'), ['slow 100% of requests']);
    assert.deepEqual(await find('100%'), ['slow 100% of requests'], '% is text, not a wildcard');
    assert.deepEqual(await find('1_0'), [], '_ is text, not a wildcard');
    assert.deepEqual(await find('container:web'), ['Connection REFUSED by db']);
    assert.deepEqual(await find('project:shop level:error'), ['Connection REFUSED by db']);
    assert.deepEqual(await find('level:error,warning', { forward: true }), ['Connection REFUSED by db', 'slow 100% of requests']);
    assert.deepEqual(await find('-level:info unit:nginx'), ['slow 100% of requests']);
    assert.deepEqual(await find('host:elsewhere'), []);
  });

  it('ignores case beyond A-Z too', async () => {
    store.insertLines(HOST, [NGINX], [[0, ago(2_000), 6, 'Dienst BEENDET: Überlauf'], [0, ago(1_000), 6, 'ОШИБКА сети']]);
    assert.deepEqual(await find('überlauf beendet'), ['Dienst BEENDET: Überlauf']);
    assert.deepEqual(await find('ошибка'), ['ОШИБКА сети']);
    assert.deepEqual(await find('-ошибка'), ['Dienst BEENDET: Überlauf']);
  });

  it('keeps every line with the same time, and none twice when a batch is sent again', async () => {
    const t = ago(5_000);
    const batch = [[0, t, 6, 'a'], [0, t, 6, 'b'], [0, t, 6, 'a'], [1, t, 6, 'a'], [0, t + 1, 6, 'c']] as Array<[number, number, number, string]>;
    assert.equal(store.insertLines(HOST, [NGINX, WEB], batch).lines.length, 5);
    const again = store.insertLines(HOST, [NGINX, WEB], batch);
    assert.equal(again.lines.length, 0);
    assert.equal(again.duplicates, 5);
    assert.deepEqual((await find('')).sort(), ['a', 'a', 'a', 'b', 'c']);
    assert.equal(store.storeSize().lines, 5);
  });

  it('pages through a long window without gaps or repeats, also on a tight time budget', async () => {
    const entries = Array.from({ length: 50_000 }, (_, i) => [0, ago(50_000 * 20) + i * 20_000, 6, `line ${i}${i % 100 ? '' : ' rare'}`] as [number, number, number, string]);
    store.insertLines(HOST, [NGINX], entries);
    const seen: string[] = [];
    let toUs = everything.toUs;
    for (let i = 0; i < 1_000; i++) {
      // A budget of zero stops before the first slice; a tiny one after some
      const page = await store.searchLines(filterOf('rare'), factsOf, { fromUs: 0, toUs, limit: 30 }, new store.Budget(i % 2 ? 1 : Infinity));
      seen.push(...page.lines.map((l) => l.msg));
      if (page.complete && page.lines.length < 30) break;
      assert.ok(page.reached <= toUs);
      toUs = page.reached;
    }
    assert.equal(seen.length, 500);
    assert.equal(new Set(seen).size, 500);
    assert.equal(seen[0], 'line 49900 rare');
  });

  it('ignores lines older than it keeps and pulls wrong clocks back to now', async () => {
    const r = store.insertLines(HOST, [NGINX], [[0, ago(8 * DAY), 6, 'ancient'], [0, (now + DAY) * 1_000, 6, 'from tomorrow']], false, now);
    assert.equal(r.expired, 1);
    assert.equal(r.lines[0].id, now * 1_000);
  });

  it('deletes by age, then by size, oldest first', async () => {
    store.insertLines(HOST, [NGINX, SSHD], [[1, ago(3 * DAY), 6, 'old'], [0, ago(1_000), 6, 'new']]);
    config.logs.historyDays = 2;
    assert.equal(await store.pruneLogs(now), 1);
    assert.deepEqual(await find(''), ['new']);
    assert.equal(store.storeSize().lines, 1);
    assert.equal(store.insertLines(HOST, [SSHD], [[0, ago(2.5 * DAY), 6, 'late']]).expired, 1);

    const text = 'x'.repeat(1_000);
    for (let b = 0; b < 20; b++) store.insertLines(HOST, [NGINX], Array.from({ length: 1_000 }, (_, i) => [0, ago((20 - b) * MIN) + i, 6, `${text}${i}`] as [number, number, number, string]));
    config.logs.maxMb = 10;
    const deleted = await store.pruneLogs(now);
    assert.ok(deleted > 5_000 && deleted < 15_000, `deleted ${deleted}`);
    const left = store.storeSize();
    assert.ok(left.bytes < 10 * 1024 * 1024, `${left.bytes} bytes left`);
    assert.deepEqual(await find('new'), ['new'], 'the newest line is still there');
    assert.equal(await store.pruneLogs(now), 0, 'and it stays under the limit');
  });

  it('forgets demo lines when a demo goes live, and only those', async () => {
    store.insertLines('docker01', [WEB], [[0, ago(2_000), 6, 'demo']], true);
    store.insertLines(HOST, [NGINX], [[0, ago(1_000), 6, 'real']]);
    assert.equal(store.purgeSimulatedLogs(), 1);
    assert.deepEqual(await find(''), ['real']);
    assert.equal(store.storeSize().lines, 1);
  });
});

describe('log counts', () => {
  it('match the search, with and without text, and tell what other choices would show', async () => {
    const entries: Array<[number, number, number, string]> = [];
    for (let i = 0; i < 300; i++) entries.push([i % 3, ago(i * 10_000 + 500), i % 10 === 0 ? 3 : 6, i % 2 ? 'odd one' : 'even one']);
    store.insertLines(HOST, [NGINX, SSHD, WEB], entries);
    const dir = new service.Directory({ getServers: () => [] } as never);
    for (const q of ['', 'odd', 'level:error', 'unit:nginx', 'unit:nginx level:error odd', 'container:web -even']) {
      for (const span of [15 * MIN, 60 * MIN, DAY]) {
        const w = service.planBuckets({ from: now - span, to: now });
        assert.deepEqual(service.planBuckets(w), w, 'planning twice changes nothing');
        const s = await service.stats(filterOf(q), dir, w);
        const found = await find(q, { fromUs: w.from * 1_000, toUs: w.to * 1_000, limit: 1_000 });
        assert.equal(s.total, found.length, `${q || 'all'} over ${span}`);
        assert.equal(s.buckets.flat().reduce((a, b) => a + b, 0), s.total);
        assert.ok(s.buckets.length <= 120 && s.complete);
      }
    }
    const s = await service.stats(filterOf('unit:nginx level:error'), dir, { from: now - DAY, to: now });
    assert.deepEqual(s.facets.unit, [{ value: 'nginx', count: 10 }, { value: 'sshd', count: 10 }]);
    assert.deepEqual(s.facets.level.map((l) => l.count), [0, 10, 0, 90, 0]);
    assert.deepEqual(s.facets.container, []);
  });
});

describe('VictoriaLogs', () => {
  it('gets every real line once, and answers for what SQLite no longer has', async () => {
    store.insertLines(HOST, [NGINX], [[0, ago(6 * DAY), 3, 'before it was set up']]);
    config.victoriaLogs.url = vlUrl;
    store.insertLines('docker01', [WEB], [[0, ago(4 * DAY), 6, 'demo']], true);
    store.insertLines(HOST, [NGINX, WEB], [[0, ago(5 * DAY), 6, 'older'], [1, ago(1_000), 6, 'recent']]);
    vl.fail = true;
    await assert.rejects(victoria.exportLogBatch(), /503/);
    assert.equal(victoria.victoriaLogsStatus().pendingLines, 3);
    vl.fail = false;
    await victoria.exportLogBatch();
    assert.equal(victoria.victoriaLogsStatus().pendingLines, 0);
    assert.deepEqual(vl.rows.map((r) => r._msg), ['before it was set up', 'older', 'recent']);
    assert.deepEqual({ ...vl.rows[2], _time: 0 }, { _time: 0, _msg: 'recent', host: HOST, source: 'container', level: 'info', severity: '6', container: 'web', image: 'web:1', project: 'shop', service: 'front' });

    config.logs.historyDays = 2;
    await store.pruneLogs(now);
    const dir = new service.Directory({ getServers: () => [] } as never);
    const all = { fromUs: ago(30 * DAY), toUs: (now + MIN) * 1_000 };
    const found = await service.search(filterOf(''), dir.facts, { ...all, limit: 10 });
    assert.deepEqual(found.lines.map((l) => l.msg), ['recent', 'older', 'before it was set up']);
    assert.equal(found.lines[2].id, ago(6 * DAY), 'times survive the round trip');
    assert.equal((await service.stats(filterOf(''), dir, { from: now - 30 * DAY, to: now })).total, 3);

    vl.queries = [];
    assert.deepEqual((await service.search(filterOf(''), dir.facts, { ...all, limit: 1 })).lines.map((l) => l.msg), ['recent']);
    assert.equal(vl.queries.length, 0, 'not asked when SQLite has enough');

    vl.fail = true;
    const partial = await service.search(filterOf(''), dir.facts, { ...all, limit: 10 });
    assert.deepEqual([partial.lines.length, partial.degraded], [1, true]);
  });

  it('gives an empty line back empty', async () => {
    config.victoriaLogs.url = vlUrl;
    store.insertLines(HOST, [NGINX], [[0, ago(DAY), 6, '']]);
    await victoria.exportLogBatch();
    const { lines } = await victoria.searchVictoriaLogs(filterOf(''), factsOf, { fromUs: ago(DAY), toUs: ago(DAY) + 1, limit: 10 });
    assert.deepEqual(lines.map((l) => l.msg), ['']);
  });

  it('writes queries that quote what people type', () => {
    store.insertLines(HOST, [NGINX, SSHD, WEB], [[0, ago(3), 6, 'a'], [1, ago(2), 6, 'b'], [2, ago(1), 6, 'c']]);
    const ql = (q: string) => victoria.toLogsQL(filterOf(q), factsOf, 1_800_000_000_000_001, 1_800_000_060_000_000).map((s) => s.replace(/^_time:\S+ \S+ /, ''));
    assert.equal(victoria.toTime(1_800_000_000_000_001), '2027-01-15T08:00:00.000001Z');
    assert.equal(victoria.fromTime('2027-01-15T08:00:00.000001Z'), 1_800_000_000_000_001);
    assert.equal(victoria.fromTime('2027-01-15T08:00:00.000001000Z'), 1_800_000_000_000_001);
    assert.equal(victoria.fromTime('2027-01-15T08:00:00Z'), 1_800_000_000_000_000);
    const ours = 'source:in("journal","container")';
    assert.deepEqual(ql(''), [`(${ours})`]);
    assert.deepEqual(ql('A.b" | delete -"c d"'), [`(${ours}) | format "<lc:_msg>" as lower | filter lower:*"a.b\\""* lower:*"|"* lower:*"delete"* !lower:*"c d"*`]);
    assert.deepEqual(ql('unit:nginx level:error'), [`(host:="${HOST}" source:=journal unit:in("nginx") severity:in("3"))`]);
    assert.deepEqual(ql('unit:none'), [], 'nothing to ask');
  });

  it('splits a filter that names more sources than one query can', () => {
    const units = Array.from({ length: 900 }, (_, i) => ({ ...NGINX, unit: `a-rather-long-service-name-${i}` }));
    store.insertLines(HOST, units, units.map((_, i) => [i, ago(i), 6, 'x']));
    const queries = victoria.toLogsQL(filterOf('-unit:*-7'), factsOf, ago(DAY), ago(0));
    assert.ok(queries.length > 1 && queries.every((q) => Buffer.byteLength(q) < 16_384 - 300));
    const named = queries.flatMap((q) => q.match(/a-rather-long-service-name-\d+/g)!);
    assert.deepEqual([named.length, new Set(named).size, named.includes('a-rather-long-service-name-7')], [899, 899, false]);
  });

  it('sends lines again when the server restarts before they are safe on its disk', async () => {
    config.victoriaLogs.url = vlUrl;
    const messages = () => vl.rows.map((r) => r._msg);
    vl.rows = [];
    store.insertLines(HOST, [NGINX], [[0, ago(3_000), 6, 'safe']]);
    await victoria.exportLogBatch(now);
    await victoria.exportLogBatch(now + 2 * MIN);
    store.insertLines(HOST, [NGINX], [[0, ago(2_000), 6, 'on disk in time'], [0, ago(1_000), 6, 'lost in the crash']]);
    await victoria.exportLogBatch(now + 2 * MIN);
    assert.deepEqual(messages(), ['safe', 'on disk in time', 'lost in the crash']);
    vl.started++;
    vl.rows.pop();
    await victoria.exportLogBatch(now + 2 * MIN + 1_000);
    assert.deepEqual(messages(), ['safe', 'on disk in time', 'lost in the crash'], 'only the missing line, once');
    await victoria.exportLogBatch(now + 4 * MIN);
    assert.equal((logDb.logDb().prepare('SELECT COUNT(*) AS c FROM log_outbox').get() as { c: number }).c, 0);
  });

  it('reads on past lines the server has twice', async () => {
    config.victoriaLogs.url = vlUrl;
    vl.rows = [];
    store.insertLines(HOST, [NGINX], Array.from({ length: 10 }, (_, i) => [0, ago(10 - i), 6, `line ${i}`]));
    await victoria.exportLogBatch();
    vl.rows.push(...vl.rows.slice(3));
    const page = (forward: boolean) => victoria.searchVictoriaLogs(filterOf(''), factsOf, { fromUs: ago(DAY), toUs: ago(-MIN), limit: 6, forward });
    assert.deepEqual((await page(false)).lines.map((l) => l.msg), [9, 8, 7, 6, 5, 4].map((i) => `line ${i}`));
  });

  it('gives what it has when the server stops answering halfway, and goes on from there', async () => {
    config.victoriaLogs.url = vlUrl;
    vl.rows = [];
    store.insertLines(HOST, [NGINX], [[0, ago(6 * DAY), 6, 'old'], [0, ago(3_000), 6, 'new']]);
    await victoria.exportLogBatch();
    const window = { fromUs: ago(7 * DAY), toUs: ago(0), limit: 10 };
    vl.answers = 1;
    const part = await victoria.searchVictoriaLogs(filterOf(''), factsOf, window);
    assert.deepEqual([part.lines.map((l) => l.msg), part.complete, part.reached], [['new'], false, ago(DAY)]);
    await assert.rejects(victoria.searchVictoriaLogs(filterOf(''), factsOf, window), /503/, 'no answer at all is an error');
    vl.answers = Infinity;
    const rest = await victoria.searchVictoriaLogs(filterOf(''), factsOf, { ...window, toUs: part.reached });
    assert.deepEqual([rest.lines.map((l) => l.msg), rest.complete, rest.reached], [['old'], true, ago(7 * DAY)]);
  });

  it('finds old lines again after logs.db was lost', async () => {
    config.victoriaLogs.url = vlUrl;
    vl.rows = [];
    store.insertLines(HOST, [WEB], [[0, ago(DAY), 6, 'from before']]);
    await victoria.exportLogBatch();
    logDb.logDb().exec('DELETE FROM logs; DELETE FROM log_counts; DELETE FROM log_streams; DELETE FROM log_outbox; DELETE FROM log_meta;');
    store.forgetStreams();
    await victoria.exportLogBatch();
    const dir = new service.Directory({ getServers: () => [] } as never);
    const found = await service.search(filterOf('container:web project:shop'), dir.facts, { fromUs: ago(30 * DAY), toUs: ago(0), limit: 10 });
    assert.deepEqual(dir.lines(found.lines).map((l) => [l.message, l.container]), [['from before', 'web']]);
  });
});

describe('log API', () => {
  const batch = (entries: unknown[], over = {}) => ({ hostId: HOST, streams: [{ source: 'journal', unit: 'nginx' }, { source: 'container', container: 'web', image: 'web:1' }], entries, status: { journal: 'ok', containers: 'denied' }, ...over });

  it('takes batches from agents and says clearly which ones it cannot', async () => {
    assert.deepEqual(await send(batch([[0, ago(2_000), 6, 'one'], [1, ago(1_000), 3, 'two']])), { status: 200, json: { ok: true, accepted: 2, duplicates: 0, expired: 0 } });
    assert.equal((await send(batch([]))).status, 200, 'a batch can carry only the status');
    assert.equal((await send(batch([[7, ago(1), 6, 'x']]))).status, 422);
    assert.equal((await send(batch([[0, 'soon', 6, 'x']]))).status, 422);
    assert.equal((await send(batch([], { hostId: 'someone-else' }))).status, 403);
    assert.equal((await send(batch([]), 'wrong')).status, 401);
    const { json } = await api('/api/logs/overview');
    assert.deepEqual(json.hosts.map((h: any) => [h.name, h.status]), [['box1', { journal: 'ok', containers: 'denied' }]]);
  });

  it('searches by host name, pages, and shows a line in its surroundings', async () => {
    await send(batch(Array.from({ length: 30 }, (_, i) => [i % 2, ago(30_000 - i * 1_000), 6, `line ${i}`])));
    const first = (await api('/api/logs/search?q=host:box1&range=15m&limit=20')).json;
    assert.equal(first.lines.length, 20);
    assert.equal(first.lines[0].message, 'line 29');
    assert.equal(first.lines[0].host.name, 'box1');
    const second = (await api(`/api/logs/search?q=host:box1&from=${first.from}&to=${first.to}&limit=20&before=${first.next}`)).json;
    assert.deepEqual([second.lines[0].message, second.lines.length, second.next], ['line 9', 10, null]);
    assert.deepEqual([second.from, second.to], [first.from, first.to]);

    const line: LogLine = first.lines[9]; // line 20
    const names = async (scope: string) => (await api(`/api/logs/context?id=${line.id}&stream=${line.stream}&scope=${scope}&count=2`)).json.lines.map((l: LogLine) => l.message);
    assert.deepEqual(await names('stream'), ['line 16', 'line 18', 'line 20', 'line 22', 'line 24']);
    assert.deepEqual(await names('host'), ['line 18', 'line 19', 'line 20', 'line 21', 'line 22']);
  });

  it('explains bad queries and needs a session or guest scope', async () => {
    const bad = await api('/api/logs/search?q=level:loud');
    assert.deepEqual([bad.status, bad.json.error], [400, 'invalid_query']);
    assert.match(bad.json.message, /loud/);
    assert.equal((await api('/api/logs/search?from=5')).status, 400);
    for (const p of ['overview', 'search', 'stats', 'saved', 'tail', 'context?id=1&stream=1']) {
      assert.equal((await api(`/api/logs/${p}`, { headers: { cookie: '' } })).status, 403, p);
    }
  });

  it('saves, lists and deletes searches', async () => {
    const save = (body: unknown) => api('/api/logs/saved', { method: 'POST', body: JSON.stringify(body) });
    assert.equal((await save({ name: 'Broken', query: 'level:loud' })).status, 400);
    assert.equal((await save({ name: ' ', query: 'x' })).status, 400);
    const saved = await save({ name: 'Errors', query: 'level:error' });
    assert.equal(saved.status, 201);
    assert.deepEqual((await api('/api/logs/saved')).json.queries.map((q: any) => [q.name, q.query, q.createdBy]), [['Errors', 'level:error', 'admin']]);
    assert.equal((await api(`/api/logs/saved/${saved.json.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await api(`/api/logs/saved/${saved.json.id}`, { method: 'DELETE' })).status, 404);
  });

  it('streams new lines live, filtered, after catching up', async () => {
    await send(batch([[0, ago(20_000), 6, 'nginx long ago'], [0, ago(4_000), 6, 'nginx missed'], [1, ago(3_000), 6, 'web missed']]));
    const gone = new AbortController();
    const res = await fetch(`${base}/api/logs/tail?q=unit:nginx&after=${ago(5_000)}`, { headers: { cookie }, signal: gone.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    assert.equal(res.headers.get('x-accel-buffering'), 'no');
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    const until = async (needle: string) => {
      while (!text.includes(needle)) text += (await reader.read()).value ?? assert.fail('the stream ended');
    };
    await until('nginx missed');
    await send(batch([[1, ago(200), 6, 'web live'], [0, ago(100), 6, 'nginx live']]));
    await until('nginx live');
    assert.ok(!text.includes('web') && !text.includes('long ago'));
    assert.match(text, /id: \d{16}\n/);
    const many = Array.from({ length: 1_000 }, (_, i) => [0, ago(90) + i, 6, `burst ${i}`]);
    await send(batch(many));
    await until('burst 999');
    assert.match(text, /event: dropped\ndata: \d+/);
    gone.abort();
  });
});

describe('demo logs', () => {
  it('fill a day, continue where they stopped, and stay out of VictoriaLogs', async () => {
    const { seedDemoLogs, emitDemoLogs } = await import('../services/demoLogs');
    config.mockMode = true;
    config.victoriaLogs.url = vlUrl;
    const seeded = seedDemoLogs(now - 60 * MIN);
    assert.ok(seeded > 20_000 && seeded < 150_000, `${seeded} lines`);
    const more = seedDemoLogs(now);
    assert.ok(more > 200 && more < seeded / 5, `${more} lines for the missing hour`);
    assert.ok((await find('level:error "connection refused" container:nextcloud', { fromUs: ago(6 * 60 * MIN) })).length > 10, 'an incident to look into');
    const before = store.storeSize().lines;
    emitDemoLogs([{ serverId: 'docker01', status: 'online' }, { serverId: 'docker03', status: 'offline' }] as never, now + 60_000);
    assert.ok(store.storeSize().lines > before);
    assert.equal((await find('container:nextcloud', { fromUs: (now + 1) * 1_000, toUs: (now + 5 * MIN) * 1_000 })).length, 0, 'a host that is down is silent');
    assert.equal((logDb.logDb().prepare('SELECT COUNT(*) AS c FROM log_outbox').get() as { c: number }).c, 0);
  });
});
