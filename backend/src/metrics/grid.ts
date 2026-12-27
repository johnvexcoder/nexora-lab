/** Time ranges and the bucket grid every history query is answered on. */

export const RANGE_MS = {
  '15m': 15 * 60_000,
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '90d': 90 * 86_400_000,
  '1y': 365 * 86_400_000,
} as const;

export type HistoryRange = keyof typeof RANGE_MS;
export const RANGES = Object.keys(RANGE_MS) as HistoryRange[];

export function isHistoryRange(value: unknown): value is HistoryRange {
  return typeof value === 'string' && Object.hasOwn(RANGE_MS, value);
}

/** Bucket width of the SQLite rollups. */
export const ROLLUP_MS = 5 * 60_000;

const STEPS_MS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400, 172_800, 604_800].map((s) => s * 1000);

export interface Grid {
  /** Start of the first bucket and end of the last one, aligned to `stepMs`. */
  from: number;
  to: number;
  stepMs: number;
  count: number;
}

/**
 * Pick a round bucket width that keeps a window under `maxPoints`, and align
 * the window to it so successive refreshes hit the same buckets.
 *
 * @param minStepMs lower bound: twice the sampling interval, or the rollup
 *                  width where only rollups are left
 */
export function planGrid(from: number, to: number, minStepMs: number, maxPoints = 300): Grid {
  const wanted = Math.max(minStepMs, (to - from) / maxPoints);
  const stepMs = STEPS_MS.find((s) => s >= wanted) ?? Math.ceil(wanted / 604_800_000) * 604_800_000;
  const start = Math.floor(from / stepMs) * stepMs;
  const count = Math.max(1, Math.ceil((to - start) / stepMs));
  return { from: start, to: start + count * stepMs, stepMs, count };
}
