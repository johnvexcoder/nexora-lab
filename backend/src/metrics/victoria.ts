import { config } from '../config';
import { getDb, type MetricRow } from '../db/database';
import { METRICS, ROLLUP_METRICS, type MetricKey } from './catalog';
import { emptyValues, roundTo, type GridQuery, type GridValues } from './sqliteStore';
import { ROLLUP_MS } from './grid';

/**
 * Optional long-term store: a VictoriaMetrics single-node server.
 *
 * Nothing is buffered in memory. SQLite already holds every recent sample, so
 * the exporter only keeps a cursor into it: an outage, a restart, or enabling
 * VictoriaMetrics on an existing install all resolve to "continue from the
 * cursor". Where raw samples have been pruned meanwhile, rollups fill the gap.
 */

const BATCH_ROWS = 5_000;
const EXPORT_INTERVAL_MS = 10_000;
const MAX_BACKOFF_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const GIB = 1024 ** 3;

export function victoriaEnabled(): boolean {
  // Demo telemetry never leaves the local database
  return config.victoriaMetrics.url !== '' && !config.mockMode;
}

async function request(path: string, init: RequestInit): Promise<Response> {
  const { url, username, password } = config.victoriaMetrics;
  const headers = new Headers(init.headers);
  if (username) headers.set('Authorization', `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`);
  const res = await fetch(`${url}${path}`, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`VictoriaMetrics answered ${res.status}${body ? `: ${body}` : ''}`);
  }
  return res;
}

function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === 'TimeoutError') return `no answer within ${REQUEST_TIMEOUT_MS / 1000}s`;
  const cause = err.cause as { code?: string; message?: string } | undefined;
  return cause?.code ?? cause?.message ?? err.message;
}

/* ── Export ─────────────────────────────────────────────────────────── */

/** Collects samples per series and renders the JSON-lines import format. */
class ImportBody {
  private readonly series = new Map<string, { metric: Record<string, string>; values: number[]; timestamps: number[] }>();

  add(name: string, host: string, ts: number, value: number | null | undefined): void {
    if (value == null || !Number.isFinite(value)) return;
    const key = `${name}\n${host}`;
    let s = this.series.get(key);
    if (!s) this.series.set(key, (s = { metric: { __name__: name, host }, values: [], timestamps: [] }));
    s.values.push(value);
    s.timestamps.push(ts);
  }

  toString(): string {
    return [...this.series.values()].map((s) => JSON.stringify(s)).join('\n');
  }
}

const pct = (used: number, total: number) => (total > 0 ? (used / total) * 100 : null);

/** One raw sample. An offline host only reports that it is down. */
function addRaw(body: ImportBody, r: MetricRow): void {
  const add = (name: string, value: number | null) => body.add(name, r.server_id, r.ts, value);
  const up = r.status !== 'offline';
  add(METRICS.up.series, up ? 1 : 0);
  if (!up) return;
  add(METRICS.cpu.series, r.cpu);
  add(METRICS.ram.series, pct(r.ram_used_gb, r.ram_total_gb));
  add('nexora_host_memory_used_bytes', r.ram_total_gb > 0 ? r.ram_used_gb * GIB : null);
  add('nexora_host_memory_total_bytes', r.ram_total_gb > 0 ? r.ram_total_gb * GIB : null);
  add(METRICS.disk.series, pct(r.disk_used_gb, r.disk_total_gb));
  add('nexora_host_disk_used_bytes', r.disk_total_gb > 0 ? r.disk_used_gb * GIB : null);
  add('nexora_host_disk_total_bytes', r.disk_total_gb > 0 ? r.disk_total_gb * GIB : null);
  add(METRICS.temp.series, r.temp_c > 0 ? r.temp_c : null);
  add(METRICS.netDown.series, r.net_down_mbps / METRICS.netDown.scale);
  add(METRICS.netUp.series, r.net_up_mbps / METRICS.netUp.scale);
  add(METRICS.load.series, r.load);
  add('nexora_host_uptime_seconds', r.uptime_seconds);
  add('nexora_host_processes', r.processes);
}

type RollupRow = { server_id: string; ts: number; n: number; up_n: number } & Record<string, number | null>;

interface Cursor {
  last_id: number;
  last_ts: number;
}

function readCursor(): Cursor {
  const row = getDb().prepare('SELECT last_id, last_ts FROM metrics_export WHERE target = ?').get(config.victoriaMetrics.url) as Cursor | undefined;
  return row ?? { last_id: 0, last_ts: 0 };
}

function writeCursor(c: Cursor): void {
  getDb()
    .prepare(
      `INSERT INTO metrics_export (target, last_id, last_ts) VALUES (?, ?, ?)
       ON CONFLICT(target) DO UPDATE SET last_id = excluded.last_id, last_ts = excluded.last_ts`,
    )
    .run(config.victoriaMetrics.url, c.last_id, c.last_ts);
}

/**
 * Copy the next batch. Returns false once everything has been exported.
 * The cursor moves only after the server accepted the batch; repeating one
 * after a crash rewrites identical samples, which is harmless.
 */
export async function exportBatch(): Promise<boolean> {
  const db = getDb();
  const cursor = readCursor();
  const rows = db.prepare('SELECT * FROM metrics WHERE id > ? AND simulated = 0 ORDER BY id LIMIT ?').all(cursor.last_id, BATCH_ROWS) as MetricRow[];

  // History older than the oldest unexported sample survives only as rollups
  const rawStart = rows.length > 0 ? rows[0].ts : Date.now();
  const gapEnd = rawStart - ROLLUP_MS;
  const gap =
    gapEnd <= cursor.last_ts
      ? []
      : (db
          .prepare('SELECT * FROM metrics_rollup WHERE ts > ? AND ts <= ? AND simulated = 0 ORDER BY ts LIMIT ?')
          .all(cursor.last_ts, gapEnd, BATCH_ROWS) as RollupRow[]);

  const body = new ImportBody();
  if (gap.length > 0) {
    // Finish whole timestamps: the cursor is a time, so a split one would be skipped
    const lastTs = gap[gap.length - 1].ts;
    const complete = gap.length < BATCH_ROWS ? gap : gap.filter((r) => r.ts < lastTs);
    for (const r of complete) {
      body.add(METRICS.up.series, r.server_id, r.ts, r.up_n / r.n);
      for (const k of ROLLUP_METRICS) {
        const v = r[METRICS[k].rollup!];
        body.add(METRICS[k].series, r.server_id, r.ts, v == null ? null : v / METRICS[k].scale);
      }
    }
    await request('/api/v1/import', { method: 'POST', body: body.toString() });
    writeCursor({ last_id: cursor.last_id, last_ts: complete[complete.length - 1].ts });
    return true;
  }

  if (rows.length === 0) {
    // Nothing to send, but "healthy" must still mean the server answered
    await request('/health', { method: 'GET' });
    return false;
  }
  for (const r of rows) addRaw(body, r);
  await request('/api/v1/import', { method: 'POST', body: body.toString() });
  const last = rows[rows.length - 1];
  writeCursor({ last_id: last.id, last_ts: Math.max(cursor.last_ts, last.ts) });
  return rows.length === BATCH_ROWS;
}

const state = { healthy: false, lastError: null as string | null, lastExportAt: 0, failures: 0 };

export interface VictoriaStatus {
  healthy: boolean;
  lastError: string | null;
  lastExportAt: number | null;
  /** Samples still waiting in SQLite. */
  pendingRows: number;
}

export function victoriaStatus(): VictoriaStatus {
  const { last_id } = readCursor();
  const row = getDb().prepare('SELECT COUNT(*) AS c FROM metrics WHERE id > ? AND simulated = 0').get(last_id) as { c: number };
  return { healthy: state.healthy, lastError: state.lastError, lastExportAt: state.lastExportAt || null, pendingRows: row.c };
}

function noteResult(err: unknown): void {
  if (err === null) {
    if (!state.healthy) console.log(`[metrics] VictoriaMetrics export is running (${config.victoriaMetrics.url})`);
    Object.assign(state, { healthy: true, lastError: null, lastExportAt: Date.now(), failures: 0 });
    return;
  }
  const message = describe(err);
  if (state.failures === 0) console.warn(`[metrics] VictoriaMetrics export failed: ${message}. Samples stay in SQLite and are sent once it is back.`);
  Object.assign(state, { healthy: false, lastError: message, failures: state.failures + 1 });
}

/** Run the export loop. Returns a function that stops it. */
export function startVictoriaExport(intervalMs = EXPORT_INTERVAL_MS): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const run = async (): Promise<void> => {
    try {
      while (!stopped && (await exportBatch())) {
        // keep going until the backlog is empty
      }
      noteResult(null);
    } catch (err) {
      noteResult(err);
    }
    if (stopped) return;
    const delay = state.failures > 0 ? Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** Math.min(state.failures, 5)) : intervalMs;
    timer = setTimeout(() => void run(), delay);
    timer.unref();
  };
  void run();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/* ── Query ──────────────────────────────────────────────────────────── */

/** `a|b` as a PromQL regex matcher; quotes and backslashes are safe. */
export function hostMatcher(hostIds: string[]): string {
  if (hostIds.length === 1) return `host=${JSON.stringify(hostIds[0])}`;
  return `host=~${JSON.stringify(hostIds.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'))}`;
}

interface MatrixResponse {
  status: string;
  data?: { result?: Array<{ metric: Record<string, string>; values: Array<[number, string]> }> };
}

async function queryOne(metric: MetricKey, { hostIds, grid, agg }: GridQuery, out: GridValues): Promise<void> {
  const def = METRICS[metric];
  const params = new URLSearchParams({
    query: `${agg}_over_time(${def.series}{${hostMatcher(hostIds)}}[${grid.stepMs / 1000}s])`,
    // Each point looks back over (t - step, t]. Evaluating 1 ms before the
    // bucket's end makes that [start, end), the same buckets SQLite uses;
    // rollups sit exactly on a bucket's start and would land one early.
    start: String((grid.from + grid.stepMs - 1) / 1000),
    end: String((grid.to - 1) / 1000),
    step: `${grid.stepMs / 1000}s`,
    nocache: '1',
  });
  const res = await request('/api/v1/query_range', { method: 'POST', body: params });
  const json = (await res.json()) as MatrixResponse;
  if (json.status !== 'success') throw new Error('VictoriaMetrics rejected the query');

  for (const series of json.data?.result ?? []) {
    const values = out.get(metric)!.get(series.metric.host);
    if (!values) continue;
    for (const [ts, raw] of series.values) {
      const i = Math.round((ts * 1000 - grid.from) / grid.stepMs) - 1;
      const v = Number(raw);
      if (i >= 0 && i < values.length && Number.isFinite(v)) values[i] = roundTo(v * def.scale, def.decimals);
    }
  }
}

export async function queryVictoria(q: GridQuery): Promise<GridValues> {
  const out = emptyValues(q.metrics, q.hostIds, q.grid.count);
  if (q.hostIds.length > 0) await Promise.all(q.metrics.map((m) => queryOne(m, q, out)));
  return out;
}

export { describe as describeVictoriaError };
