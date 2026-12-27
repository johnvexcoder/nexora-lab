import { formatRate } from '@/lib/fleetModel';
import type { HistoryMetric, MetricSeries, MetricsQueryResult, UsualResult } from '@/types';

/** Pure logic behind the metrics explorer. */

export const MAX_PLOTTED = 5;

/** Host per colour slot. A host keeps its slot, and so its colour, while plotted. */
export type Slots = Array<string | null>;

export const EMPTY_SLOTS: Slots = new Array<null>(MAX_PLOTTED).fill(null);

/** Seat `wanted` hosts, leaving those already seated where they are. */
export function assignSlots(previous: Slots, wanted: string[]): Slots {
  const keep = new Set(wanted.slice(0, MAX_PLOTTED));
  const slots = EMPTY_SLOTS.map((_, i) => {
    const id = previous[i] ?? null;
    return id !== null && keep.delete(id) ? id : null;
  });
  for (const id of keep) slots[slots.indexOf(null)] = id;
  return slots;
}

export function toggleSlot(slots: Slots, id: string): Slots {
  if (slots.includes(id)) return slots.map((s) => (s === id ? null : s));
  const free = slots.indexOf(null);
  return free === -1 ? slots : slots.map((s, i) => (i === free ? id : s));
}

/** `?hosts=` value. Empty places are kept so colours survive a shared link. */
export function formatSlots(slots: Slots): string {
  const text = slots.map((s) => (s === null ? '' : encodeURIComponent(s))).join(',').replace(/,+$/, '');
  return text || ',';
}

export function parseSlots(value: string | null): Slots | null {
  if (!value) return null;
  const seen = new Set<string>();
  const parts = value.split(',').slice(0, MAX_PLOTTED).map((part) => {
    let id: string;
    try {
      id = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (!id || seen.has(id)) return null;
    seen.add(id);
    return id;
  });
  return EMPTY_SLOTS.map((_, i) => parts[i] ?? null);
}

/** What to plot before anyone chose: the busiest hosts, or the least available. */
export function defaultHosts(metric: HistoryMetric, series: MetricSeries[]): string[] {
  const direction = metric === 'up' ? 1 : -1;
  return series
    .filter((s) => s.stats.avg !== null)
    .sort((a, b) => direction * (a.stats.avg! - b.stats.avg!) || a.name.localeCompare(b.name))
    .slice(0, MAX_PLOTTED)
    .map((s) => s.hostId);
}

/**
 * Whether the earlier window holds enough to compare with. Near the edge of
 * retention it may contain an hour out of a month, which is not a baseline.
 */
export function isComparable(current: MetricSeries, before: MetricSeries): boolean {
  const filled = (s: MetricSeries) => s.values.filter((v) => v !== null).length;
  return filled(before) > 0 && filled(before) >= filled(current) / 2;
}

export function parseCustomWindow(from: string | null, to: string | null): { from: number; to: number } | null {
  if (!from || !to) return null;
  const window = { from: Number(from), to: Number(to) };
  return Number.isSafeInteger(window.from) && Number.isSafeInteger(window.to) && window.from >= 0 && window.to - window.from >= 60_000 ? window : null;
}

export function formatMetric(metric: HistoryMetric, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  switch (metric) {
    case 'up':
      // Never round a short outage up to a perfect score
      return `${value >= 100 ? '100' : (Math.floor(value * 100) / 100).toFixed(2)}%`;
    case 'netDown':
    case 'netUp':
      return Math.abs(value) < 10 ? `${value.toFixed(1)} Mb/s` : formatRate(value);
    case 'temp':
      return `${value.toFixed(1)} °C`;
    case 'load':
      return value.toFixed(2);
    default:
      return `${value.toFixed(1)}%`;
  }
}

/** Signed change against the previous window, in the metric's own unit. */
export function formatDelta(metric: HistoryMetric, now: number | null, before: number | null): string {
  if (now === null || before === null) return '—';
  const delta = now - before;
  const network = metric === 'netDown' || metric === 'netUp';
  const size = Math.abs(delta);
  const text = network
    ? formatMetric(metric, size)
    : metric === 'temp'
      ? `${size.toFixed(1)} °C`
      : metric === 'load'
        ? size.toFixed(2)
        : `${size.toFixed(metric === 'up' ? 2 : 1)} pts`;
  if (/^0(\.0+)?(?![\d.])/.test(text)) return 'no change';
  return `${delta > 0 ? '+' : '−'}${text}`;
}

export function formatStep(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 1) return `${ms / 1000} s`;
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${minutes / 60} h`;
  const days = minutes / 1440;
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const SECONDS = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The span one point stands for: "Tue 23 Dec, 14:00 – 15:00". */
export function formatBucket(ts: number, stepMs: number): string {
  const start = new Date(ts);
  if (stepMs < 60_000) return `${DAY.format(start)}, ${SECONDS.format(start)}`;
  const end = new Date(ts + stepMs);
  const sameDay = DAY.format(start) === DAY.format(end);
  return `${DAY.format(start)}, ${TIME.format(start)} – ${sameDay ? '' : `${DAY.format(end)}, `}${TIME.format(end)}`;
}

export function formatWindow(from: number, to: number): string {
  const a = new Date(from);
  const b = new Date(to);
  const sameDay = DAY.format(a) === DAY.format(b);
  return `${DAY.format(a)}, ${TIME.format(a)} – ${sameDay ? '' : `${DAY.format(b)}, `}${TIME.format(b)}`;
}

/** Points with a gap on both sides: a line can't show them, a dot can. */
export function isolatedPoints(values: Array<number | null>): Set<number> {
  const out = new Set<number>();
  values.forEach((v, i) => {
    if (v !== null && (values[i - 1] ?? null) === null && (values[i + 1] ?? null) === null) out.add(i);
  });
  return out;
}

const HTML: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Host names come from the network; chart tooltips are HTML strings. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML[c]);
}

/* ── The usual range ────────────────────────────────────────────────── */

export interface TimeGrid {
  from: number;
  to: number;
  stepMs: number;
}

/**
 * A grid to ask for the usual range on: the steps of the chart, but widened so
 * that a window that moves every few seconds asks again every five minutes.
 */
export function usualGrid({ from, to, stepMs }: TimeGrid): TimeGrid {
  const block = stepMs * Math.ceil(300_000 / stepMs);
  return { from: Math.floor(from / block) * block, to: Math.ceil(to / block) * block, stepMs };
}

/** One host's usual range on the grid of a chart, or null when it answers another question. */
export function alignBand(usual: (UsualResult & TimeGrid) | undefined, chart: Pick<MetricsQueryResult, 'metric' | 'from' | 'to' | 'stepMs'>, hostId: string): { low: Array<number | null>; high: Array<number | null> } | null {
  const host = usual?.hosts.find((h) => h.hostId === hostId);
  if (!usual || !host?.low || !host.high || usual.metric !== chart.metric || usual.stepMs !== chart.stepMs) return null;
  const shift = Math.round((chart.from - usual.from) / chart.stepMs);
  const count = Math.round((chart.to - chart.from) / chart.stepMs);
  const on = (list: Array<number | null>) => Array.from({ length: count }, (_, i) => list[i + shift] ?? null);
  const band = { low: on(host.low), high: on(host.high) };
  return band.high.some((v) => v !== null) ? band : null;
}
