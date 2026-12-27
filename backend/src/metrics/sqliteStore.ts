import { getDb } from '../db/database';
import { METRICS, ROLLUP_METRICS, type Aggregate, type MetricKey } from './catalog';
import { ROLLUP_MS, type Grid } from './grid';

/** metric → host id → one value per grid bucket (null = no data). */
export type GridValues = Map<MetricKey, Map<string, Array<number | null>>>;

export interface GridQuery {
  metrics: MetricKey[];
  hostIds: string[];
  grid: Grid;
  agg: Aggregate;
}

export function emptyValues(metrics: MetricKey[], hostIds: string[], count: number): GridValues {
  return new Map(metrics.map((m) => [m, new Map(hostIds.map((h) => [h, new Array<number | null>(count).fill(null)]))]));
}

export function roundTo(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** End of the newest rolled-up bucket (0 when there are none yet). */
export function rollupHead(now = Date.now()): number {
  // `ts <= now` so rows written while the clock ran ahead can't stall rollups
  const row = getDb().prepare('SELECT MAX(ts) AS ts FROM metrics_rollup WHERE ts <= ?').get(now) as { ts: number | null };
  return row.ts == null ? 0 : row.ts + ROLLUP_MS;
}

/**
 * Fold completed 5-minute windows of raw samples into `metrics_rollup`.
 * Idempotent, and it catches up after downtime because raw samples outlive
 * the gap. Returns the number of rows written.
 */
export function rollupMetrics(now = Date.now()): number {
  const db = getDb();
  // Leave the newest window a few seconds for samples still being written
  const to = Math.floor((now - 10_000) / ROLLUP_MS) * ROLLUP_MS;
  const from = rollupHead(to - 1);
  if (from >= to) return 0;

  const up = `status <> 'offline'`;
  const columns = ROLLUP_METRICS.flatMap((k) => [METRICS[k].rollup!, `${METRICS[k].rollup}_max`]);
  const values = ROLLUP_METRICS.flatMap((k) => {
    const live = `CASE WHEN ${up} THEN ${METRICS[k].raw} END`;
    return [`AVG(${live})`, `MAX(${live})`];
  });
  return db
    .prepare(
      `INSERT OR REPLACE INTO metrics_rollup (server_id, ts, n, up_n, simulated, ${columns.join(', ')})
       SELECT server_id, CAST(ts / ${ROLLUP_MS} AS INTEGER) * ${ROLLUP_MS} AS bucket,
              COUNT(*), SUM(${up}), MAX(simulated), ${values.join(', ')}
       FROM metrics WHERE ts >= ? AND ts < ?
       GROUP BY server_id, bucket`,
    )
    .run(from, to).changes;
}

/** Answer a grid query from rollups and raw samples in one pass. */
export function querySqlite({ metrics, hostIds, grid, agg }: GridQuery): GridValues {
  const out = emptyValues(metrics, hostIds, grid.count);
  if (hostIds.length === 0 || metrics.length === 0) return out;

  // Rollups only answer whole 5-minute buckets; raw samples cover the rest
  const head = grid.stepMs % ROLLUP_MS === 0 ? rollupHead() : 0;
  const rawFrom = Math.max(grid.from, Math.min(head, grid.to));
  const hosts = hostIds.map(() => '?').join(', ');

  const rollupCols = metrics.map((m) => {
    const col = METRICS[m].rollup;
    return col === null
      ? `up_n * 100.0 / n AS ${m}, CASE WHEN up_n > 0 THEN 100.0 ELSE 0.0 END AS ${m}_mx, n AS ${m}_w`
      : `${col} AS ${m}, ${col}_max AS ${m}_mx, CASE WHEN ${col} IS NOT NULL THEN up_n END AS ${m}_w`;
  });
  const rawCols = metrics.map((m) => {
    const value = m === 'up' ? METRICS.up.raw : `CASE WHEN status <> 'offline' THEN ${METRICS[m].raw} END`;
    return `${value} AS ${m}, ${value} AS ${m}_mx, CASE WHEN ${value} IS NOT NULL THEN 1 END AS ${m}_w`;
  });
  const outer = metrics.map((m) => (agg === 'max' ? `MAX(${m}_mx) AS ${m}` : `SUM(${m} * ${m}_w) / SUM(${m}_w) AS ${m}`));

  const rows = getDb()
    .prepare(
      `SELECT server_id, CAST((ts - ?) / ${grid.stepMs} AS INTEGER) AS bucket, ${outer.join(', ')}
       FROM (
         SELECT server_id, ts, ${rollupCols.join(', ')} FROM metrics_rollup
           WHERE server_id IN (${hosts}) AND ts >= ? AND ts < ?
         UNION ALL
         SELECT server_id, ts, ${rawCols.join(', ')} FROM metrics
           WHERE server_id IN (${hosts}) AND ts >= ? AND ts < ?
       )
       GROUP BY server_id, bucket`,
    )
    .all(grid.from, ...hostIds, grid.from, rawFrom, ...hostIds, rawFrom, grid.to) as Array<
    { server_id: string; bucket: number } & Partial<Record<MetricKey, number | null>>
  >;

  for (const row of rows) {
    if (row.bucket < 0 || row.bucket >= grid.count) continue;
    for (const m of metrics) {
      const v = row[m];
      if (v != null) out.get(m)!.get(row.server_id)![row.bucket] = roundTo(v, METRICS[m].decimals);
    }
  }
  return out;
}

/**
 * Drop demo history when a lab that was tried in demo mode goes live, so
 * simulated hosts never show up next to (or get exported as) real ones.
 */
export function purgeSimulatedMetrics(): number {
  const db = getDb();
  return db.transaction(
    () =>
      db.prepare('DELETE FROM metrics WHERE simulated = 1').run().changes +
      db.prepare('DELETE FROM metrics_rollup WHERE simulated = 1').run().changes,
  )();
}
