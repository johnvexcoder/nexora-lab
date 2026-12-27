import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { MetricSnapshot } from '../types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-metrics-'));
const TOKEN = 'scrape-token-for-tests-0123456789';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Stand-in for VictoriaMetrics: stores imports and evaluates *_over_time. */
class FakeVictoria {
  readonly samples = new Map<string, Map<number, number>>();
  readonly auth: Array<string | undefined> = [];
  imports = 0;
  fail = false;
  private readonly server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      this.auth.push(req.headers.authorization);
      if (this.fail) return void res.writeHead(503).end('storage is read-only');
      if (req.url === '/health') return void res.writeHead(200).end('OK');
      if (req.url === '/api/v1/import') {
        this.imports++;
        for (const line of body.split('\n')) {
          const { metric, values, timestamps } = JSON.parse(line);
          const key = `${metric.__name__}|${metric.host}`;
          const s = this.samples.get(key) ?? new Map<number, number>();
          values.forEach((v: number, i: number) => s.set(timestamps[i], v));
          this.samples.set(key, s);
        }
        return void res.writeHead(204).end();
      }
      const p = new URLSearchParams(body);
      const m = /^(avg|max)_over_time\((\w+)\{host=(~?)(".*")\}\[(\d+)s\]\)$/.exec(p.get('query') ?? '');
      if (req.url !== '/api/v1/query_range' || !m) return void res.writeHead(422).end(`cannot parse ${p.get('query')}`);
      const [, agg, name, regex, quoted, window] = m;
      const pattern = JSON.parse(quoted) as string;
      const matches = (h: string) => (regex ? new RegExp(`^(?:${pattern})$`).test(h) : h === pattern);
      const step = parseInt(p.get('step')!, 10);
      const result = [];
      for (const [key, s] of this.samples) {
        const series = key.slice(0, key.indexOf('|'));
        const host = key.slice(series.length + 1);
        if (series !== name || !matches(host)) continue;
        const values: Array<[number, string]> = [];
        for (let t = Number(p.get('start')); t <= Number(p.get('end')); t += step) {
          const inWindow = [...s].filter(([ts]) => ts > (t - Number(window)) * 1000 && ts <= t * 1000).map(([, v]) => v);
          if (inWindow.length) values.push([t, String(agg === 'max' ? Math.max(...inWindow) : inWindow.reduce((a, b) => a + b) / inWindow.length)]);
        }
        result.push({ metric: { host }, values });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'success', data: { resultType: 'matrix', result } }));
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

const vm = new FakeVictoria();
let db: typeof import('../db/database');
let store: typeof import('../metrics/sqliteStore');
let victoria: typeof import('../metrics/victoria');
let history: typeof import('../metrics/history');
let config: typeof import('../config')['config'];
let vmUrl = '';

function snap(serverId: string, timestamp: number, over: Partial<MetricSnapshot> = {}): MetricSnapshot {
  return {
    serverId, timestamp, cpu: 20, cpuCores: 4, ramUsedGb: 8, ramTotalGb: 16, diskUsedGb: 100, diskTotalGb: 400,
    tempC: 50, netUpMbps: 10, netDownMbps: 40, load: 1, uptimeSeconds: 1000, processes: 100,
    status: 'online', reachability: 'accessible', health: 95, sensors: [], ...over,
  };
}

/** Samples every `step` over [from, to). */
function fill(host: string, from: number, to: number, step: number, over: (ts: number) => Partial<MetricSnapshot> = () => ({}), simulated = false): void {
  const rows: MetricSnapshot[] = [];
  for (let ts = from; ts < to; ts += step) rows.push(snap(host, ts, over(ts)));
  db.insertMetrics(rows, simulated);
}

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false',
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', METRICS_EXPORT_TOKEN: '',
  });
  vmUrl = await vm.start();
  ({ config } = await import('../config'));
  db = await import('../db/database');
  store = await import('../metrics/sqliteStore');
  victoria = await import('../metrics/victoria');
  history = await import('../metrics/history');
});

after(() => {
  vm.stop();
  db.closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.getDb().exec('DELETE FROM metrics; DELETE FROM metrics_rollup; DELETE FROM metrics_export;');
  vm.samples.clear();
  vm.auth.length = 0;
  vm.imports = 0;
  vm.fail = false;
  Object.assign(config.victoriaMetrics, { url: '', username: '', password: '', retentionDays: 365 });
  config.mockMode = false;
});

describe('time grid', () => {
  it('keeps every range under the point limit on round, aligned buckets', async () => {
    const { planGrid, RANGE_MS, RANGES } = await import('../metrics/grid');
    const now = Date.UTC(2026, 11, 27, 12, 34, 56);
    for (const range of RANGES) {
      const g = planGrid(now - RANGE_MS[range], now, 15_000);
      assert.ok(g.count <= 302, `${range}: ${g.count} points`);
      assert.equal(g.from % g.stepMs, 0);
      assert.ok(g.from <= now - RANGE_MS[range] && g.to >= now);
      assert.equal(g.to - g.from, g.count * g.stepMs);
    }
  });
});

describe('SQLite history', () => {
  it('reports an offline host as missing data and lost availability, not as 0% CPU', async () => {
    const now = Date.now();
    const start = Math.floor(now / HOUR) * HOUR - 4 * HOUR;
    fill('a', start, start + 4 * HOUR, MIN, (ts) => (ts < start + 2 * HOUR ? {} : { status: 'offline', cpu: 0, ramUsedGb: 0, tempC: 0 }));
    const { values, grid } = await history.queryHistory({ metrics: ['cpu', 'up', 'temp'], hostIds: ['a'], from: start, to: start + 4 * HOUR });
    const half = Math.round((2 * HOUR) / grid.stepMs);
    const cpu = values.get('cpu')!.get('a')!;
    assert.ok(cpu.slice(0, half).every((v) => v === 20));
    assert.ok(cpu.slice(half, half * 2).every((v) => v === null));
    assert.equal(values.get('up')!.get('a')![half + 1], 0);
    assert.equal(values.get('up')!.get('a')![0], 100);
  });

  it('treats a missing temperature sensor as no data', async () => {
    const now = Date.now();
    fill('a', now - HOUR, now, MIN, () => ({ tempC: 0 }));
    const { values } = await history.queryHistory({ metrics: ['temp', 'cpu'], hostIds: ['a'], from: now - HOUR, to: now });
    assert.ok(values.get('temp')!.get('a')!.every((v) => v === null));
    assert.ok(values.get('cpu')!.get('a')!.some((v) => v === 20));
  });

  it('gives the same answer from rollups as from raw samples', () => {
    const start = Math.floor((Date.now() - 6 * HOUR) / HOUR) * HOUR;
    const grid = { from: start, to: start + 4 * HOUR, stepMs: 30 * MIN, count: 8 };
    fill('a', start, start + 4 * HOUR, 10_000, (ts) => ({
      cpu: (ts / 10_000) % 97,
      status: ts % (40 * MIN) < 7 * MIN ? 'offline' : 'online',
    }));
    const ask = (agg: 'avg' | 'max') => {
      const v = store.querySqlite({ metrics: ['cpu', 'ram', 'up'], hostIds: ['a'], grid, agg });
      return [...v.values()].map((m) => m.get('a'));
    };
    const raw = { avg: ask('avg'), max: ask('max') };
    assert.ok(store.rollupMetrics(start + 5 * HOUR) > 0);
    db.getDb().exec('DELETE FROM metrics');
    assert.deepEqual({ avg: ask('avg'), max: ask('max') }, raw);
  });

  it('rolls up only finished windows, once, and catches up after downtime', () => {
    const base = Math.floor((Date.now() - 3 * HOUR) / HOUR) * HOUR;
    fill('a', base, base + 12 * MIN, 10_000);
    assert.equal(store.rollupMetrics(base + 12 * MIN), 2, 'the window still being written is left alone');
    assert.equal(store.rollupMetrics(base + 12 * MIN), 0);
    fill('a', base + 12 * MIN, base + HOUR, 10_000);
    assert.equal(store.rollupMetrics(base + 2 * HOUR), 10);
    const total = db.getDb().prepare('SELECT SUM(n) AS n FROM metrics_rollup').get() as { n: number };
    assert.equal(total.n, 360, 'every sample is counted exactly once');
  });

  it('does not multiply fleet traffic by the number of samples in a bucket', async () => {
    const now = Date.now();
    for (const h of ['a', 'b']) fill(h, now - 15 * MIN, now, 5_000);
    const points = await history.fleetHistory(['a', 'b'], 3, '15m', now);
    assert.ok(points.length > 50);
    assert.ok(points.every((p) => p.network === 80 && p.cpu === 20 && p.mem === 50));
  });

  it('removes demo history, and only that, when a lab goes live', () => {
    const now = Date.now();
    fill('demo', now - 2 * HOUR, now - HOUR, MIN, undefined, true);
    fill('real', now - 2 * HOUR, now - HOUR, MIN);
    store.rollupMetrics(now);
    assert.ok(store.purgeSimulatedMetrics() > 60);
    const hosts = db.getDb().prepare('SELECT server_id FROM metrics UNION SELECT server_id FROM metrics_rollup').all();
    assert.deepEqual(hosts, [{ server_id: 'real' }]);
  });
});

describe('demo history', () => {
  it('covers the whole rollup window, refills after a pause, and never touches real rows', async () => {
    const { seedDemoHistory } = await import('../services/demoHistory');
    const now = Date.now();
    const kept = Math.floor((now - 5 * DAY) / (5 * MIN)) * 5 * MIN;
    db.getDb().prepare(`INSERT INTO metrics_rollup (server_id, ts, n, up_n, cpu, cpu_max) VALUES ('pve0', ?, 1, 1, 77, 77)`).run(kept);

    assert.ok(seedDemoHistory(now - 2 * DAY) > 10_000);
    assert.ok(seedDemoHistory(now) > 10_000, 'the two days the demo was off are filled');
    store.rollupMetrics(now);
    const real = db.getDb().prepare(`SELECT cpu, simulated FROM metrics_rollup WHERE server_id = 'pve0' AND ts = ?`).get(kept);
    assert.deepEqual(real, { cpu: 77, simulated: 0 });

    config.mockMode = true;
    const { values } = await history.queryHistory({ metrics: ['cpu'], hostIds: ['pve0'], from: now - 28 * DAY, to: now });
    assert.ok(values.get('cpu')!.get('pve0')!.slice(0, -1).every((v) => v !== null), 'no holes in the demo chart');
  });
});

describe('VictoriaMetrics', () => {
  const drain = async () => {
    while (await victoria.exportBatch()) { /* next batch */ }
  };

  it('backfills existing history, then continues from its cursor', async () => {
    const now = Date.now();
    const start = Math.floor((now - 30 * HOUR) / HOUR) * HOUR;
    fill('a', start, start + 2 * HOUR, 30_000);
    store.rollupMetrics(start + 3 * HOUR);
    db.getDb().exec('DELETE FROM metrics'); // raw retention has passed
    fill('a', now - 10 * MIN, now, 10_000);

    config.victoriaMetrics.url = vmUrl;
    await drain();
    const cpu = vm.samples.get('nexora_host_cpu_percent|a')!;
    assert.equal(cpu.size, 24 + 60, '2 hours of rollups and 10 minutes of samples');
    assert.equal(vm.samples.get('nexora_host_network_receive_bytes_per_second|a')!.get([...cpu.keys()][0]), 5_000_000);

    const before = vm.imports;
    await drain();
    assert.equal(vm.imports, before, 'nothing new, nothing sent');
    fill('a', now, now + 30_000, 10_000);
    await drain();
    assert.equal(cpu.size, 24 + 60 + 3);
  });

  it('keeps samples through an outage and sends them afterwards', async () => {
    const now = Date.now();
    config.victoriaMetrics.url = vmUrl;
    fill('a', now - 20 * MIN, now - 10 * MIN, 10_000);
    await drain();
    vm.fail = true;
    fill('a', now - 10 * MIN, now, 10_000);
    await assert.rejects(drain(), /503: storage is read-only/);
    assert.equal(victoria.victoriaStatus().pendingRows, 60);
    vm.fail = false;
    await drain();
    assert.equal(vm.samples.get('nexora_host_cpu_percent|a')!.size, 120);
    assert.equal(victoria.victoriaStatus().pendingRows, 0);
  });

  it('notices a dead server even with nothing to send', async () => {
    config.victoriaMetrics.url = vmUrl;
    assert.equal(await victoria.exportBatch(), false);
    vm.fail = true;
    await assert.rejects(victoria.exportBatch(), /503/);
  });

  it('exports an offline host only as down, and never exports demo data', async () => {
    const now = Date.now();
    config.victoriaMetrics.url = vmUrl;
    fill('off', now - MIN, now, 10_000, () => ({ status: 'offline', cpu: 0 }));
    fill('demo', now - MIN, now, 10_000, undefined, true);
    await drain();
    assert.deepEqual([...vm.samples.keys()], ['nexora_host_up|off']);
    config.mockMode = true;
    assert.equal(victoria.victoriaEnabled(), false);
  });

  it('answers old windows from VictoriaMetrics, matching what SQLite would say', async () => {
    const now = Date.now();
    const start = Math.floor((now - 3 * DAY) / DAY) * DAY;
    const tricky = 'node.1|"x"\\';
    fill(tricky, start, start + DAY, 5 * MIN, (ts) => ({ cpu: (ts / MIN) % 90, netDownMbps: 12.5 }));
    fill('nodeX1', start, start + DAY, 5 * MIN);
    const q = { metrics: ['cpu' as const, 'netDown' as const, 'up' as const], hostIds: [tricky, 'nodeX1'], from: start, to: start + DAY };
    const local = await history.queryHistory(q);
    assert.equal(local.source, 'local');

    Object.assign(config.victoriaMetrics, { url: vmUrl, username: 'nexora', password: 's3cret' });
    await drain();
    // Samples sit exactly on bucket edges here; (t-step, t] vs [t, t+step) would shift them
    for (const s of vm.samples.values()) for (const [ts, v] of [...s]) { s.delete(ts); s.set(ts + 1, v); }
    const remote = await history.queryHistory(q);
    assert.equal(remote.source, 'victoriametrics');
    assert.deepEqual(remote.grid, local.grid);
    assert.deepEqual(remote.values, local.values);
    assert.ok(vm.auth.every((a) => a === `Basic ${Buffer.from('nexora:s3cret').toString('base64')}`));
  });

  it('keeps backfilled averages in their own bucket', async () => {
    const start = Math.floor((Date.now() - 10 * DAY) / DAY) * DAY;
    fill('a', start, start + DAY, MIN, (ts) => ({ cpu: ((ts - start) / MIN) % 97, status: ts - start < HOUR ? 'offline' : 'online' }));
    store.rollupMetrics(start + 2 * DAY);
    db.getDb().exec('DELETE FROM metrics');
    const q = { metrics: ['cpu', 'up'] as Array<'cpu' | 'up'>, hostIds: ['a'], from: start, to: start + DAY };
    const local = await history.queryHistory(q);
    config.victoriaMetrics.url = vmUrl;
    await drain();
    db.getDb().exec('DELETE FROM metrics_rollup');
    const remote = await history.queryHistory(q);
    assert.equal(remote.source, 'victoriametrics');
    assert.deepEqual(remote.values, local.values);
  });

  it('widens the buckets when zooming into backfilled averages', async () => {
    const start = Math.floor((Date.now() - 10 * DAY) / DAY) * DAY;
    fill('a', start, start + 6 * HOUR, 30_000);
    store.rollupMetrics(start + DAY);
    db.getDb().exec('DELETE FROM metrics');
    config.victoriaMetrics.url = vmUrl;
    await drain();
    const { grid, values } = await history.queryHistory({ metrics: ['cpu'], hostIds: ['a'], from: start + HOUR, to: start + 2 * HOUR });
    assert.equal(grid.stepMs, 5 * MIN);
    assert.deepEqual(values.get('cpu')!.get('a'), new Array(12).fill(20));
  });

  it('shows local history while the server does not have it yet', async () => {
    const start = Math.floor((Date.now() - 10 * DAY) / DAY) * DAY;
    fill('a', start, start + 2 * HOUR, 30_000);
    store.rollupMetrics(start + DAY);
    config.victoriaMetrics.url = vmUrl;
    for (const [span, step] of [[HOUR, 5 * MIN], [DAY, 5 * MIN], [5 * DAY, 30 * MIN]]) {
      const { grid, values, degraded } = await history.queryHistory({ metrics: ['cpu'], hostIds: ['a'], from: start, to: start + span });
      assert.equal(grid.stepMs, step);
      assert.equal(degraded, false);
      assert.equal(values.get('cpu')!.get('a')!.filter((v) => v === 20).length, Math.min(span, 2 * HOUR) / step);
    }
  });

  it('keeps recent charts local and falls back to rollups when it is down', async () => {
    const now = Date.now();
    config.victoriaMetrics.url = vmUrl;
    fill('a', now - 3 * DAY, now, 5 * MIN);
    store.rollupMetrics(now);
    const recent = await history.queryHistory({ metrics: ['cpu'], hostIds: ['a'], from: now - DAY, to: now });
    assert.deepEqual([recent.source, recent.degraded], ['local', false]);
    assert.equal(vm.auth.length, 0, 'a 24-hour chart never calls the long-term store');

    vm.fail = true;
    const old = await history.queryHistory({ metrics: ['cpu'], hostIds: ['a'], from: now - 3 * DAY, to: now });
    assert.deepEqual([old.source, old.degraded], ['local', true]);
    assert.ok(old.values.get('cpu')!.get('a')!.filter((v) => v === 20).length > 60);
  });

  it('offers only ranges the store can answer', () => {
    assert.deepEqual(history.availableRanges(), ['15m', '1h', '6h', '24h', '7d', '30d']);
    config.victoriaMetrics.url = vmUrl;
    assert.deepEqual(history.availableRanges().slice(-2), ['90d', '1y']);
  });
});

describe('metrics over HTTP', () => {
  let base = '';
  let server: http.Server;

  before(async () => {
    const { createApp } = await import('../app');
    const { TelemetryEngine } = await import('../telemetry/engine');
    const { MockMetricsProvider } = await import('../providers/mockMetricsProvider');
    const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
    const { seedDefaultSettings, setSetting } = await import('../security/settings');
    seedDefaultSettings();
    setSetting('access.guest.enabled', true);
    server = http.createServer(createApp({ metrics: new MockMetricsProvider(new TelemetryEngine()), notifications: new MockNotificationsProvider() }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  const get = async (p: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${p}`, { headers });
    const text = await res.text();
    return { status: res.status, type: res.headers.get('content-type') ?? '', text, json: () => JSON.parse(text) };
  };

  it('returns aligned series with stats and a comparable previous window', async () => {
    const now = Date.now();
    fill('pve0', now - 2 * HOUR, now - HOUR, 10_000, () => ({ cpu: 10 }));
    fill('pve0', now - HOUR, now, 10_000, () => ({ cpu: 30 }));
    const r = (await get('/api/metrics/query?metric=cpu&range=1h&compare=1&host=pve0')).json();
    assert.equal(r.series.length, 1);
    assert.equal(r.series[0].values.length, (r.to - r.from) / r.stepMs);
    assert.equal(r.series[0].stats.max, 30);
    assert.equal(r.previous.series[0].values.length, r.series[0].values.length);
    assert.equal(r.previous.series[0].stats.min, 10);
    assert.equal(r.from - r.previous.from, HOUR, 'shifted by the window, not by the padded grid');
  });

  it('compares windows even when the older one only has 5-minute data', async () => {
    const now = Date.now();
    fill('pve0', now - 34 * HOUR, now, MIN);
    store.rollupMetrics(now);
    db.getDb().prepare('DELETE FROM metrics WHERE ts < ?').run(now - 24 * HOUR);
    const r = (await get(`/api/metrics/query?metric=cpu&from=${now - 20 * HOUR}&to=${now - 14 * HOUR}&compare=1&host=pve0`)).json();
    assert.equal(r.stepMs, 5 * MIN);
    assert.equal(r.from - r.previous.from, 6 * HOUR);
    for (const w of [r, r.previous]) assert.ok(w.series[0].values.slice(1, -1).every((v: number) => v === 20));
  });

  it('rejects malformed queries and windows outside retention', async () => {
    const now = Date.now();
    for (const bad of ['metric=nope', 'metric=cpu&range=5y', 'metric=cpu&from=1', `metric=cpu&from=${now}&to=${now - HOUR}`, 'metric=cpu&agg=sum', 'metric=cpu;drop']) {
      assert.equal((await get(`/api/metrics/query?${bad}`)).status, 400, bad);
    }
    const old = await get(`/api/metrics/query?metric=cpu&from=${now - 400 * DAY}&to=${now - 399 * DAY}`);
    assert.deepEqual([old.status, old.json().error], [400, 'outside_retention']);
  });

  it('requires a signed-in user or guest access', async () => {
    const { setSetting } = await import('../security/settings');
    setSetting('access.guest.enabled', false);
    assert.equal((await get('/api/metrics/catalog')).status, 403);
    assert.equal((await get('/api/metrics/query?metric=cpu')).status, 403);
    setSetting('access.guest.enabled', true);
    assert.equal((await get('/api/metrics/catalog')).status, 200);
  });

  it('finds history when a host is addressed by an alias', async () => {
    const now = Date.now();
    fill('docker01', now - 30 * MIN, now, 10_000);
    const { setSetting } = await import('../security/settings');
    setSetting('access.guest.scopes', JSON.stringify(['serverStatus', 'cpu']));
    assert.equal((await get('/api/servers/docker-docker01/history?range=1h')).status, 404, 'a VM, and those are not shared');
    setSetting('access.guest.scopes', JSON.stringify(['serverStatus', 'cpu', 'vms']));
    const r = (await get('/api/servers/docker-docker01/history?range=1h')).json();
    assert.ok(r.points.length > 100 && r.points[5].cpu === 20);
  });

  it('keeps the Prometheus endpoint off without a token and closed without the right one', async () => {
    assert.equal((await get('/metrics')).status, 404);
    config.metricsExportToken = TOKEN;
    assert.equal((await get('/metrics')).status, 401);
    assert.equal((await get('/metrics', { authorization: 'Bearer wrong' })).status, 401);
    const ok = await get('/metrics', { authorization: `Bearer ${TOKEN}` });
    config.metricsExportToken = '';
    assert.equal(ok.status, 200);
    assert.match(ok.type, /^text\/plain; version=0\.0\.4/);
    assert.match(ok.text, /^nexora_host_up\{host="pve0"\} 1$/m);
    assert.match(ok.text, /^nexora_container_running\{host="docker01",/m);
    const samples = ok.text.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.slice(0, l.lastIndexOf(' ')));
    assert.equal(new Set(samples).size, samples.length, 'no duplicate series');
    for (const l of samples) assert.match(l, /^[a-z_0-9]+\{([a-z]+="(?:[^"\\\n]|\\.)*",?)*\}$/);
  });
});
