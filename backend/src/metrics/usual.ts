import type { AnomalyMetric, Sensitivity } from '../alerts/model';
import { ROLLUP_MS, type Grid } from './grid';
import { queryHistory } from './history';

/**
 * What is usual for a host at a time of day, from its own last two weeks.
 *
 * For every half hour of the day: take the highest and lowest 5-minute average
 * around that time on each of the past days, and ignore the single most extreme
 * day. So a nightly backup, a weekend or a weekly job is usual, last Tuesday's
 * incident is not, and a change that lasts counts as usual after two days.
 */

const DAY_MS = 86_400_000;
const SLOT_MS = 30 * 60_000;
const SLOTS_PER_DAY = DAY_MS / SLOT_MS;
export const USUAL_DAYS = 14;
/** Fewer days than this say nothing about what is usual. */
export const MIN_DAYS = 3;
/** With at least this many days, one of them may be an exception. */
const DAYS_FOR_EXCEPTION = 6;
/** A window's worth of 5-minute points: two weeks before 30 days. */
const MAX_POINTS = 20_000;

/** How far past the usual range counts as unusual, in units of the usual wobble. */
const TOLERANCE: Record<Sensitivity, number> = { high: 0.75, medium: 1.5, low: 3 };

/**
 * The least wobble assumed: absolute, and as a share of the level. Without it
 * an idle host would raise an alarm over 1% CPU.
 */
const LEAST_WOBBLE: Record<AnomalyMetric, [absolute: number, share: number]> = {
  cpu: [8, 0.15],
  ram: [2, 0.03],
  temp: [2, 0.03],
  netDown: [2, 0.2],
  netUp: [2, 0.2],
  load: [0.5, 0.2],
};

const CEILING: Partial<Record<AnomalyMetric, number>> = { cpu: 100, ram: 100 };

export interface UsualRange {
  low: number;
  high: number;
}

/** Half hours since the epoch in local time, so 02:00 stays 02:00 across a clock change. */
function localSlot(ts: number): number {
  return (ts - new Date(ts).getTimezoneOffset() * 60_000) / SLOT_MS;
}

/** Usual range over time, from 5-minute averages that reach back before it. */
export function usualRange(metric: AnomalyMetric, values: ReadonlyArray<number | null>, grid: Pick<Grid, 'from' | 'stepMs'>, sensitivity: Sensitivity = 'medium'): (ts: number) => UsualRange | null {
  const base = Math.floor(localSlot(grid.from));
  const size = Math.ceil((values.length * grid.stepMs) / SLOT_MS) + SLOTS_PER_DAY;
  const highs = new Float64Array(size).fill(NaN);
  const lows = new Float64Array(size).fill(NaN);
  let slot = 0;
  for (let i = 0; i < values.length; i++) {
    const ts = grid.from + i * grid.stepMs;
    // Every quarter hour: some time zones are 45 minutes off
    if (i === 0 || ts % (SLOT_MS / 2) === 0) slot = Math.floor(localSlot(ts)) - base;
    const v = values[i];
    if (v === null || slot < 0 || slot >= size) continue;
    if (!(highs[slot] >= v)) highs[slot] = v;
    if (!(lows[slot] <= v)) lows[slot] = v;
  }

  // Around a time of day, not at it: jobs don't start on the minute
  const near = (list: Float64Array, at: number, pick: (...v: number[]) => number): number => {
    const around = [list[at - 1], list[at], list[at + 1]].filter((v) => v !== undefined && !Number.isNaN(v));
    return around.length > 0 ? pick(...around) : NaN;
  };

  const known = new Map<number, UsualRange | null>();
  const rangeOf = (at: number): UsualRange | null => {
    const before = known.get(at);
    if (before !== undefined) return before;
    const dayHighs: number[] = [];
    const dayLows: number[] = [];
    const wobbles: number[] = [];
    for (let day = 1; day <= USUAL_DAYS; day++) {
      const then = at - day * SLOTS_PER_DAY;
      const high = near(highs, then, Math.max);
      if (Number.isNaN(high)) continue;
      const low = near(lows, then, Math.min);
      dayHighs.push(high);
      dayLows.push(low);
      wobbles.push((high - low) / 2);
    }
    let range: UsualRange | null = null;
    if (dayHighs.length >= MIN_DAYS) {
      const skip = dayHighs.length >= DAYS_FOR_EXCEPTION ? 1 : 0;
      const high = dayHighs.sort((a, b) => b - a)[skip];
      const low = dayLows.sort((a, b) => a - b)[skip];
      const [absolute, share] = LEAST_WOBBLE[metric];
      const wobble = Math.max(wobbles.sort((a, b) => a - b)[wobbles.length >> 1], absolute, share * high);
      const margin = TOLERANCE[sensitivity] * wobble;
      range = { low: Math.max(0, low - margin), high: Math.min(CEILING[metric] ?? Infinity, high + margin) };
    }
    known.set(at, range);
    return range;
  };

  return (ts) => {
    // Between the middles of two half hours, so the range has no steps
    const at = localSlot(ts) - base - 0.5;
    const left = Math.floor(at);
    const a = rangeOf(left);
    const b = rangeOf(left + 1);
    if (!a || !b) return a ?? b;
    const f = at - left;
    return { low: a.low + (b.low - a.low) * f, high: a.high + (b.high - a.high) * f };
  };
}

/** 5-minute averages of one host over [from, to), with the days before them. */
async function averages(metric: AnomalyMetric, hostId: string, from: number, to: number) {
  const start = from - USUAL_DAYS * DAY_MS - 2 * SLOT_MS;
  const { grid, values } = await queryHistory({ metrics: [metric], hostIds: [hostId], from: start, to, minStep: ROLLUP_MS, maxPoints: MAX_POINTS });
  return { grid, values: values.get(metric)!.get(hostId)! };
}

/* ── For rules ──────────────────────────────────────────────────────── */

const CACHE_MS = 30 * 60_000;
const cache = new Map<string, { until: number; at: (ts: number) => UsualRange | null }>();

/** The usual range around now. Only past days feed it, so it keeps for a while. */
export async function usualNow(metric: AnomalyMetric, hostId: string, sensitivity: Sensitivity, now: number): Promise<(ts: number) => UsualRange | null> {
  const key = `${metric}|${sensitivity}|${hostId}`;
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.at;
  const { grid, values } = await averages(metric, hostId, now, now);
  const at = usualRange(metric, values, grid, sensitivity);
  for (const [k, entry] of cache) if (entry.until <= now) cache.delete(k);
  cache.set(key, { until: now + CACHE_MS, at });
  return at;
}

export function forgetUsual(): void {
  cache.clear();
}

/* ── For charts ─────────────────────────────────────────────────────── */

/** Shorter spikes than this are noise, not news. */
export const UNUSUAL_MS = 15 * 60_000;

export interface UnusualPeriod {
  from: number;
  to: number;
  direction: 'above' | 'below';
  /** The value furthest from usual, and the usual range right then. */
  value: number;
  usual: UsualRange;
}

export interface UsualSeries {
  low: Array<number | null>;
  high: Array<number | null>;
  periods: UnusualPeriod[];
}

/** Stretches of at least `minMs` where every 5-minute average is out of range, in one direction. */
export function unusualPeriods(values: ReadonlyArray<number | null>, grid: Pick<Grid, 'from' | 'stepMs'>, at: (ts: number) => UsualRange | null, since: number, until: number, minMs: number): UnusualPeriod[] {
  const periods: UnusualPeriod[] = [];
  let open: (UnusualPeriod & { excess: number }) | null = null;
  const close = () => {
    if (open && open.to - open.from >= minMs) {
      const { excess: _, ...period } = open;
      periods.push(period);
    }
    open = null;
  };
  for (let i = Math.max(0, Math.floor((since - grid.from) / grid.stepMs)); i < values.length; i++) {
    const ts = grid.from + i * grid.stepMs;
    // The last average is still being filled
    if (ts + grid.stepMs > until) break;
    const v = values[i];
    const usual = v === null ? null : at(ts + grid.stepMs / 2);
    const direction = !usual ? null : v! > usual.high ? 'above' : v! < usual.low ? 'below' : null;
    if (!direction || !usual) {
      close();
      continue;
    }
    if (open && open.direction !== direction) close();
    const excess: number = direction === 'above' ? v! - usual.high : usual.low - v!;
    open ??= { from: ts, to: ts, direction, value: v!, usual, excess };
    open.to = ts + grid.stepMs;
    if (excess > open.excess) Object.assign(open, { value: v!, usual, excess });
  }
  close();
  return periods;
}

/** The band and the unusual periods of one host, on the grid of a chart. */
export async function usualSeries(metric: AnomalyMetric, hostId: string, chart: Grid, now: number, sensitivity: Sensitivity = 'medium'): Promise<UsualSeries> {
  const { grid, values } = await averages(metric, hostId, chart.from, Math.min(chart.to, now));
  const at = usualRange(metric, values, grid, sensitivity);
  const low: Array<number | null> = [];
  const high: Array<number | null> = [];
  // A chart point can stand for hours: average the range over it, like the line
  const samples = Math.min(12, Math.max(1, Math.round(chart.stepMs / SLOT_MS)));
  for (let i = 0; i < chart.count; i++) {
    let [lo, hi, n] = [0, 0, 0];
    for (let s = 0; s < samples; s++) {
      const range = at(chart.from + (i + (s + 0.5) / samples) * chart.stepMs);
      if (!range) continue;
      lo += range.low;
      hi += range.high;
      n++;
    }
    low.push(n > 0 ? Math.round((lo / n) * 100) / 100 : null);
    high.push(n > 0 ? Math.round((hi / n) * 100) / 100 : null);
  }
  return { low, high, periods: unusualPeriods(values, grid, at, chart.from, now, UNUSUAL_MS) };
}
