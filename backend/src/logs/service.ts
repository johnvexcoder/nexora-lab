import { config } from '../config';
import type { MetricsProvider } from '../providers/types';
import { LEVELS, compileLogQuery, levelOf, parseLogQuery, type Level, type LogFilter, type StreamFacts } from './query';
import {
  Budget, MINUTE_MS, allStreams, countLines, logHosts, oldestMinute, pruneLogs, searchLines,
  type CountRow, type FactsOf, type StoredLine, type StreamInfo,
} from './store';
import { countVictoriaLogs, describeVictoriaLogsError, searchVictoriaLogs, startLogExport, victoriaLogsEnabled } from './victoriaLogs';

/** What the API answers with: lines and counts from both stores, with names. */

const DAY_MS = 86_400_000;
/** One request reads for this long at most, then says how far it got. */
const SEARCH_MS = 2_000;
const MAX_BUCKETS = 120;
const MAX_FACET_VALUES = 50;
/** How far around a line its context is looked for. */
const CONTEXT_MS = DAY_MS;
const STEPS_MS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 10_800, 21_600, 43_200, 86_400].map((s) => s * 1_000);

export interface LogLine {
  /** Microseconds since the epoch; unique, and the cursor for paging. */
  id: number;
  ts: number;
  stream: number;
  level: Level;
  message: string;
  host: { id: string | null; name: string };
  source: string;
  unit: string;
  container: string;
}

export interface Window {
  /** Milliseconds; `to` is exclusive. */
  from: number;
  to: number;
}

/* ── Hosts ──────────────────────────────────────────────────────────── */

interface HostEntry {
  /** Server id for links, or null for a host the dashboard no longer has. */
  id: string | null;
  name: string;
  /** Everything `host:` accepts for it. */
  names: string[];
}

/** Names for the host ids lines are stored under, as the dashboard shows them now. */
export class Directory {
  private readonly hosts = new Map<string, HostEntry>();

  constructor(provider: MetricsProvider) {
    for (const h of logHosts()) this.hosts.set(h.host, { id: null, name: h.name, names: [h.host, h.name] });
    for (const s of provider.getServers()) {
      const key = s.agentHostId ?? s.spec.id;
      const known = this.hosts.get(key)?.names ?? [key];
      this.hosts.set(key, { id: s.spec.id, name: s.spec.hostname, names: [...new Set([...known, s.spec.id, s.spec.hostname, s.spec.name])] });
    }
  }

  get(host: string): HostEntry {
    return this.hosts.get(host) ?? { id: null, name: host, names: [host] };
  }

  readonly facts = (s: StreamInfo): StreamFacts => ({ host: this.get(s.host).names, unit: s.unit, container: s.container, source: s.source, project: s.project });

  line(l: StoredLine): LogLine | null {
    const s = allStreams().get(l.stream);
    if (!s) return null;
    const { id, name } = this.get(s.host);
    return { id: l.id, ts: Math.floor(l.id / 1_000), stream: l.stream, level: levelOf(l.level), message: l.msg, host: { id, name }, source: s.source, unit: s.unit, container: s.container };
  }

  lines(list: StoredLine[]): LogLine[] {
    return list.flatMap((l) => this.line(l) ?? []);
  }
}

/* ── Two stores, one answer ─────────────────────────────────────────── */

export function logRetentionMs(): number {
  return Math.max(config.logs.historyDays, victoriaLogsEnabled() ? config.victoriaLogs.retentionDays : 0) * DAY_MS;
}

/** Everything from here on is in SQLite, in microseconds. */
function localFrom(): number {
  return (oldestMinute() ?? Infinity) * MINUTE_MS * 1_000;
}

let lastWarningAt = 0;
function warn(err: unknown, signal?: AbortSignal): void {
  if (signal?.aborted) return; // whoever asked has left
  if (Date.now() - lastWarningAt < MINUTE_MS) return;
  lastWarningAt = Date.now();
  console.warn(`[logs] older lines are missing from an answer, VictoriaLogs is not available: ${describeVictoriaLogsError(err)}`);
}

export interface Answer {
  lines: StoredLine[];
  /** How far the search got, in microseconds. */
  reached: number;
  complete: boolean;
  /** VictoriaLogs should have been asked but didn't answer. */
  degraded: boolean;
}

export async function search(
  filter: LogFilter,
  facts: FactsOf,
  q: { fromUs: number; toUs: number; limit: number; forward?: boolean },
  signal?: AbortSignal,
): Promise<Answer> {
  const budget = new Budget(SEARCH_MS, signal);
  const split = victoriaLogsEnabled() ? Math.min(Math.max(localFrom(), q.fromUs), q.toUs) : q.fromUs;
  const local = { ...q, fromUs: split };
  const older = { ...q, toUs: split };

  if (split === q.fromUs) return { ...(await searchLines(filter, facts, local, budget)), degraded: false };

  if (q.forward) {
    let first: Omit<Answer, 'degraded'> = { lines: [], reached: q.fromUs, complete: true };
    let degraded = false;
    try {
      first = await searchVictoriaLogs(filter, facts, older, signal);
    } catch (err) {
      warn(err, signal);
      degraded = true;
    }
    if (!first.complete || first.lines.length >= q.limit) return { ...first, degraded };
    const rest = await searchLines(filter, facts, { ...local, limit: q.limit - first.lines.length }, budget);
    return { ...rest, lines: [...first.lines, ...rest.lines], degraded };
  }

  const recent = await searchLines(filter, facts, local, budget);
  if (!recent.complete || recent.lines.length >= q.limit) return { ...recent, degraded: false };
  try {
    const rest = await searchVictoriaLogs(filter, facts, { ...older, limit: q.limit - recent.lines.length }, signal);
    return { ...rest, lines: [...recent.lines, ...rest.lines], degraded: false };
  } catch (err) {
    warn(err, signal);
    return { ...recent, degraded: true };
  }
}

/* ── Counts ─────────────────────────────────────────────────────────── */

export interface FacetValue {
  value: string;
  count: number;
}

export interface Stats extends Window {
  stepMs: number;
  total: number;
  /** One entry per bucket, one count per level in the order of `levels`. */
  levels: readonly Level[];
  buckets: number[][];
  facets: Record<'host' | 'unit' | 'container' | 'level', FacetValue[]>;
  /** Milliseconds; buckets before this were not counted. */
  reached: number;
  complete: boolean;
  degraded: boolean;
}

/**
 * The window, widened to whole buckets. Search and counts both use this, so
 * they always talk about the same lines; planning twice changes nothing.
 */
export function planBuckets({ from, to }: Window): Window & { stepMs: number } {
  const align = (stepMs: number) => ({ from: Math.floor(from / stepMs) * stepMs, to: Math.ceil(to / stepMs) * stepMs, stepMs });
  for (const step of STEPS_MS) {
    const w = align(step);
    if ((w.to - w.from) / step <= MAX_BUCKETS) return w;
  }
  return align(Math.ceil((to - from) / (MAX_BUCKETS - 1) / DAY_MS) * DAY_MS);
}

export async function stats(filter: LogFilter, dir: Directory, window: Window, signal?: AbortSignal): Promise<Stats> {
  const { from, to, stepMs } = planBuckets(window);
  const first = from / stepMs;
  const buckets = Array.from({ length: (to - from) / stepMs }, () => new Array<number>(LEVELS.length).fill(0));
  const facets = { host: new Map<string, number>(), unit: new Map<string, number>(), container: new Map<string, number>(), level: new Map<string, number>() };
  let total = 0;

  const streams = allStreams();
  const misses = new Map([...streams.values()].map((s) => [s.id, filter.streamMisses(dir.facts(s))]));
  const add = (facet: keyof typeof facets, value: string, n: number) => {
    if (value) facets[facet].set(value, (facets[facet].get(value) ?? 0) + n);
  };
  const onRows = (rows: CountRow[]) => {
    for (const { bucket, stream, level, n } of rows) {
      const s = streams.get(stream);
      const known = misses.get(stream);
      if (!s || !known) continue;
      const missed: string[] = [...known];
      if (filter.severities && !filter.severities.has(level)) missed.push('level');
      if (missed.length > 1) continue;
      const name = levelOf(level);
      if (missed.length === 0) {
        total += n;
        const counts = buckets[bucket - first];
        if (counts) counts[LEVELS.indexOf(name)] += n;
      }
      // A line outside the filter counts only where changing that field shows it
      const only = missed[0];
      if (!only || only === 'host') add('host', dir.get(s.host).name, n);
      if (!only || only === 'unit') add('unit', s.unit, n);
      if (!only || only === 'container') add('container', s.container, n);
      if (!only || only === 'level') add('level', name, n);
    }
  };

  const range = { fromUs: from * 1_000, toUs: to * 1_000, stepMs };
  const split = victoriaLogsEnabled() ? Math.min(Math.max(localFrom(), range.fromUs), range.toUs) : range.fromUs;
  const local = await countLines(filter, dir.facts, { ...range, fromUs: split }, new Budget(SEARCH_MS, signal), onRows);
  let degraded = false;
  let { reached, complete } = local;
  if (local.complete && split > range.fromUs) {
    try {
      ({ reached, complete } = await countVictoriaLogs(filter, dir.facts, { ...range, toUs: split }, onRows, signal));
    } catch (err) {
      warn(err, signal);
      degraded = true;
    }
  }

  const top = (m: Map<string, number>) =>
    [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)).slice(0, MAX_FACET_VALUES);
  return {
    from, to, stepMs, total, levels: LEVELS, buckets,
    facets: {
      host: top(facets.host),
      unit: top(facets.unit),
      container: top(facets.container),
      level: LEVELS.map((value) => ({ value, count: facets.level.get(value) ?? 0 })),
    },
    reached: Math.floor(reached / 1_000),
    complete,
    degraded,
  };
}

/* ── Context ────────────────────────────────────────────────────────── */

/** The lines around one line: from the same source, or everything on its host. */
export async function context(dir: Directory, id: number, stream: number, scope: 'stream' | 'host', count: number, signal?: AbortSignal) {
  const origin = allStreams().get(stream);
  if (!origin) return null;
  // Matched on the stored host id: two hosts can share a name
  const facts: FactsOf = (s) => ({ ...dir.facts(s), host: [s.host] });
  const filter: LogFilter = {
    ...compileLogQuery(parseLogQuery('')),
    streamMisses: (s) => {
      if (s.host[0] !== origin.host) return ['host'];
      return scope === 'host' || (s.source === origin.source && s.unit === origin.unit && s.container === origin.container) ? [] : ['source'];
    },
  };
  const [before, after] = await Promise.all([
    search(filter, facts, { fromUs: id - CONTEXT_MS * 1_000, toUs: id, limit: count }, signal),
    search(filter, facts, { fromUs: id, toUs: id + CONTEXT_MS * 1_000, limit: count + 1, forward: true }, signal),
  ]);
  const lines = [...before.lines.reverse(), ...after.lines];
  return { lines: dir.lines(lines), degraded: before.degraded || after.degraded };
}

/* ── Upkeep ─────────────────────────────────────────────────────────── */

export function startLogStore(): () => void {
  let running = false;
  const prune = async () => {
    if (running) return;
    running = true;
    try {
      const n = await pruneLogs();
      if (n > 0) console.log(`[logs] deleted ${n} lines past the limits of LOG_HISTORY_DAYS and LOG_HISTORY_MAX_MB`);
    } catch (err) {
      console.error('[logs] cleanup failed:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  void prune();
  const timer = setInterval(() => void prune(), 10 * MINUTE_MS);
  timer.unref();
  const stopExport = victoriaLogsEnabled() ? startLogExport() : () => {};
  return () => {
    clearInterval(timer);
    stopExport();
  };
}
