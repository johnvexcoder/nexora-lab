import { config } from '../config';
import { rawRetentionMs } from '../db/database';
import { METRIC_KEYS, type Aggregate, type MetricKey } from './catalog';
import { planGrid, RANGE_MS, RANGES, ROLLUP_MS, type Grid, type HistoryRange } from './grid';
import { querySqlite, rollupMetrics, type GridQuery, type GridValues } from './sqliteStore';
import { describeVictoriaError, queryVictoria, startVictoriaExport, victoriaEnabled } from './victoria';

/**
 * Everything that reads history goes through here. SQLite answers whatever it
 * still holds as raw samples (so live charts never wait on another service);
 * older windows come from VictoriaMetrics when it is configured, and from the
 * local rollups otherwise or while it is down.
 */

const DAY_MS = 86_400_000;

export type HistorySource = 'local' | 'victoriametrics';

export interface HistoryResult {
  grid: Grid;
  values: GridValues;
  source: HistorySource;
  /** True when the long-term store failed and local rollups answered instead. */
  degraded: boolean;
}

export interface HistoryQuery {
  metrics: MetricKey[];
  hostIds: string[];
  from: number;
  to: number;
  agg?: Aggregate;
  maxPoints?: number;
  /** Buckets no finer than this. */
  minStep?: number;
}

/** Time between two samples of a host. */
export function samplingMs(): number {
  return config.mockMode ? config.telemetryIntervalMs : config.proxmox.enabled ? config.proxmox.pollIntervalMs : 5_000;
}

/** Twice the sampling interval, so a healthy series has no empty buckets. */
function minStepMs(): number {
  return Math.max(15_000, samplingMs() * 2);
}

/** Longest window worth asking for. */
export function retentionMs(): number {
  const local = Math.max(rawRetentionMs(), config.historyRollupDays * DAY_MS);
  return victoriaEnabled() ? Math.max(local, config.victoriaMetrics.retentionDays * DAY_MS) : local;
}

export function availableRanges(): HistoryRange[] {
  return RANGES.filter((r) => RANGE_MS[r] <= retentionMs());
}

/**
 * Rollups sent to VictoriaMetrics are 5 minutes apart. In finer buckets they
 * turn into lone points with nothing to connect to, so ask for wider ones.
 */
function needsWiderBuckets(values: GridValues): boolean {
  let any = false;
  for (const hosts of values.values()) {
    for (const v of hosts.values()) {
      let lone = 0;
      for (let i = 0; i < v.length; i++) {
        if (v[i] === null) continue;
        any = true;
        if ((v[i - 1] ?? null) === null && (v[i + 1] ?? null) === null && ++lone >= 3) return true;
      }
    }
  }
  return !any;
}

/**
 * Fill empty buckets from the local history. VictoriaMetrics answers "success"
 * while a backlog is still being sent, for about ten seconds after new samples
 * arrive, and when its volume was replaced; what SQLite has should still show.
 */
function fillFromLocal(q: GridQuery, values: GridValues): void {
  if (q.grid.stepMs % ROLLUP_MS !== 0 || q.grid.to <= Date.now() - config.historyRollupDays * DAY_MS) return;
  const holes = (v: Array<number | null>) => v.includes(null);
  if (![...values.values()].some((hosts) => [...hosts.values()].some(holes))) return;
  const local = querySqlite(q);
  for (const [metric, hosts] of values) {
    for (const [host, v] of hosts) {
      const from = local.get(metric)!.get(host)!;
      for (let i = 0; i < v.length; i++) v[i] ??= from[i];
    }
  }
}

let lastWarningAt = 0;

export async function queryHistory(q: HistoryQuery): Promise<HistoryResult> {
  const { metrics, hostIds, agg = 'avg', maxPoints, minStep = 0 } = q;
  // One bucket of slack: a 24h window planned a moment ago is still "recent"
  const recent = q.from >= Date.now() - rawRetentionMs() - ROLLUP_MS;
  const long = !recent && victoriaEnabled();

  if (long) {
    const ask = async (min: number) => {
      const grid = planGrid(q.from, q.to, Math.max(minStep, min), maxPoints);
      return { grid, values: await queryVictoria({ metrics, hostIds, grid, agg }) };
    };
    try {
      let answer = await ask(minStepMs());
      if (answer.grid.stepMs < ROLLUP_MS && needsWiderBuckets(answer.values)) answer = await ask(ROLLUP_MS);
      fillFromLocal({ metrics, hostIds, grid: answer.grid, agg }, answer.values);
      return { ...answer, source: 'victoriametrics', degraded: false };
    } catch (err) {
      if (Date.now() - lastWarningAt > 60_000) {
        lastWarningAt = Date.now();
        console.warn(`[metrics] VictoriaMetrics query failed, using local rollups: ${describeVictoriaError(err)}`);
      }
    }
  }
  const grid = planGrid(q.from, q.to, Math.max(minStep, recent ? minStepMs() : ROLLUP_MS), maxPoints);
  return { grid, values: querySqlite({ metrics, hostIds, grid, agg }), source: 'local', degraded: long };
}

/* ── Shapes the older endpoints return ──────────────────────────────── */

export type HistoryPoint = { ts: number } & Record<MetricKey, number | null>;

/** Every metric of one host, for the host page. Empty buckets stay null. */
export async function hostHistory(hostId: string, range: HistoryRange, now = Date.now()): Promise<{ points: HistoryPoint[]; stepMs: number }> {
  const { grid, values } = await queryHistory({ metrics: [...METRIC_KEYS], hostIds: [hostId], from: now - RANGE_MS[range], to: now });
  const points = Array.from({ length: grid.count }, (_, i) => {
    const point = { ts: grid.from + i * grid.stepMs } as HistoryPoint;
    for (const m of METRIC_KEYS) point[m] = values.get(m)!.get(hostId)![i];
    return point;
  });
  // Charts start where the data does instead of at an empty left half
  const first = points.findIndex((p) => p.up !== null);
  return { points: first === -1 ? [] : points.slice(first), stepMs: grid.stepMs };
}

export interface StatsHistoryPoint {
  ts: number;
  cpu: number;
  mem: number;
  network: number;
  containers: number;
}

/** Fleet-wide sparklines: mean CPU and memory, total inbound traffic. */
export async function fleetHistory(hostIds: string[], containers: number, range: HistoryRange, now = Date.now()): Promise<StatsHistoryPoint[]> {
  const { grid, values } = await queryHistory({ metrics: ['cpu', 'ram', 'netDown'], hostIds, from: now - RANGE_MS[range], to: now, maxPoints: 60 });
  const at = (m: MetricKey, i: number) => hostIds.map((h) => values.get(m)!.get(h)![i]).filter((v): v is number => v !== null);
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

  const points: StatsHistoryPoint[] = [];
  for (let i = 0; i < grid.count; i++) {
    const cpu = at('cpu', i);
    const prev = points.at(-1);
    if (cpu.length === 0) {
      // A sparkline has no room for gaps: hold the last value once data started
      if (prev) points.push({ ...prev, ts: grid.from + i * grid.stepMs });
      continue;
    }
    const mem = at('ram', i);
    points.push({
      ts: grid.from + i * grid.stepMs,
      cpu: Math.round(mean(cpu) * 10) / 10,
      mem: mem.length ? Math.round(mean(mem) * 10) / 10 : (prev?.mem ?? 0),
      network: Math.round(at('netDown', i).reduce((a, b) => a + b, 0)),
      containers,
    });
  }
  return points;
}

/* ── Background work ────────────────────────────────────────────────── */

/** Start rollups, and the export when a long-term store is configured. */
export function startMetricsHistory(): () => void {
  const roll = () => {
    try {
      rollupMetrics();
    } catch (err) {
      console.error('[metrics] rollup failed:', err instanceof Error ? err.message : err);
    }
  };
  roll();
  const timer = setInterval(roll, 60_000);
  timer.unref();
  const stopExport = victoriaEnabled() ? startVictoriaExport() : () => {};
  return () => {
    clearInterval(timer);
    stopExport();
  };
}

