import { config } from '../config';
import { getMeta, logDb, setMeta } from './db';
import type { LogFilter, StreamFacts } from './query';

/**
 * The local log store. SQLite calls block the event loop, so everything that
 * may touch many lines works in slices and lets other requests in between.
 */

export const MINUTE_MS = 60_000;
const MINUTE_US = 60_000_000;
/** Lines read per slice, about 20 ms of work. */
const SLICE_LINES = 20_000;
const DAY_MINUTES = 1_440;
/** A line this far in the future comes from a wrong clock. */
const MAX_SKEW_MS = 5 * MINUTE_MS;
const MAX_MESSAGE = 16_384;
/** Lines one microsecond can hold; past that the clock is broken. */
const MAX_SAME_TIME = 5_000;

export interface StreamInfo {
  id: number;
  host: string;
  source: string;
  unit: string;
  container: string;
  image: string;
  project: string;
  service: string;
}

export type NewStream = Omit<StreamInfo, 'id' | 'host'>;

export interface StoredLine {
  /** Time in microseconds since the epoch, unique per line. */
  id: number;
  stream: number;
  /** Syslog severity. */
  level: number;
  msg: string;
}

/* ── Streams ────────────────────────────────────────────────────────── */

const streams = new Map<number, StreamInfo>();
const streamIds = new Map<string, number>();
let loaded = false;

function keyOf(host: string, s: NewStream): string {
  return JSON.stringify([host, s.source, s.unit, s.container]);
}

/** Every known stream, by id. */
export function allStreams(): ReadonlyMap<number, StreamInfo> {
  if (!loaded) {
    streams.clear();
    streamIds.clear();
    const rows = logDb().prepare('SELECT id, host, source, unit, container, image, project, service FROM log_streams').all() as StreamInfo[];
    for (const r of rows) {
      streams.set(r.id, r);
      streamIds.set(keyOf(r.host, r), r.id);
    }
    loaded = true;
  }
  return streams;
}

/** Call after deleting streams, or when the database was swapped (tests). */
export function forgetStreams(): void {
  loaded = false;
}

function streamId(host: string, s: NewStream, simulated: boolean): number {
  allStreams();
  const key = keyOf(host, s);
  const known = streamIds.get(key);
  if (known !== undefined) {
    const now = streams.get(known)!;
    if (now.image !== s.image || now.project !== s.project || now.service !== s.service) {
      logDb().prepare('UPDATE log_streams SET image = ?, project = ?, service = ? WHERE id = ?').run(s.image, s.project, s.service, known);
      streams.set(known, { ...now, ...s });
    }
    return known;
  }
  const { lastInsertRowid } = logDb()
    .prepare('INSERT INTO log_streams (host, source, unit, container, image, project, service, simulated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(host, s.source, s.unit, s.container, s.image, s.project, s.service, simulated ? 1 : 0);
  const id = Number(lastInsertRowid);
  streams.set(id, { id, host, ...s });
  streamIds.set(key, id);
  return id;
}

/** Learn about sources another store has lines of. `last` is in milliseconds. */
export function adoptStreams(list: ReadonlyArray<NewStream & { host: string; last: number }>): void {
  const touch = logDb().prepare('UPDATE log_streams SET last_ts = MAX(last_ts, ?) WHERE id = ?');
  logDb().transaction(() => {
    for (const { host, last, ...s } of list) touch.run(last, streamId(host, s, false));
  })();
}

/* ── Insert ─────────────────────────────────────────────────────────── */

export interface InsertResult {
  /** Lines that are new, in the order given. */
  lines: StoredLine[];
  duplicates: number;
  /** Older than what the store keeps. */
  expired: number;
}

/**
 * Store one batch. Entries are [stream index, unix microseconds, severity,
 * message]. Sending a batch again changes nothing.
 */
export function insertLines(host: string, from: NewStream[], entries: ReadonlyArray<readonly [number, number, number, string]>, simulated = false, now = Date.now()): InsertResult {
  const db = logDb();
  const add = db.prepare('INSERT INTO logs (id, stream, level, msg) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING');
  const at = db.prepare('SELECT stream, msg FROM logs WHERE id = ?');
  const queue = victoriaLogsConfigured() && !simulated ? db.prepare('INSERT OR IGNORE INTO log_outbox (id) VALUES (?)') : null;
  const oldest = Math.max(floorUs(), (now - config.logs.historyDays * 86_400_000) * 1_000);
  const newest = (now + MAX_SKEW_MS) * 1_000;
  const result: InsertResult = { lines: [], duplicates: 0, expired: 0 };

  db.transaction(() => {
    const ids = from.map((s) => streamId(host, s, simulated));
    const counts = new Map<string, number>();
    const seen = new Map<number, number>();
    const next = new Map<number, number>();
    for (const [index, us, level, text] of entries) {
      const stream = ids[index];
      const msg = text.slice(0, MAX_MESSAGE).replaceAll('\0', '');
      let id = us > newest ? now * 1_000 : us;
      if (id < oldest) {
        result.expired++;
        continue;
      }
      // Continue after the previous line with this time, so a repeated batch
      // meets its own lines one by one
      const base = id;
      id = next.get(base) ?? base;
      let stored = false;
      while (id - base < MAX_SAME_TIME && !(stored = add.run(id, stream, level, msg).changes === 1)) {
        const there = at.get(id) as { stream: number; msg: string };
        if (there.stream === stream && there.msg === msg) break;
        id++;
      }
      next.set(base, id + 1);
      if (!stored) {
        result.duplicates++;
        continue;
      }
      queue?.run(id);
      result.lines.push({ id, stream, level, msg });
      const key = `${Math.floor(id / MINUTE_US)}|${stream}|${level}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      seen.set(stream, Math.max(seen.get(stream) ?? 0, id));
    }
    const count = db.prepare('INSERT INTO log_counts (minute, stream, level, n) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = n + excluded.n');
    for (const [key, n] of counts) {
      const [minute, stream, level] = key.split('|').map(Number);
      count.run(minute, stream, level, n);
    }
    const touch = db.prepare('UPDATE log_streams SET last_ts = MAX(last_ts, ?) WHERE id = ?');
    for (const [stream, us] of seen) touch.run(Math.floor(us / 1_000), stream);
  })();
  return result;
}

function victoriaLogsConfigured(): boolean {
  return config.victoriaLogs.url !== '' && !config.mockMode;
}

/* ── Reading ────────────────────────────────────────────────────────── */

/** Lets other work run between slices, and stops a search that takes too long. */
export class Budget {
  private readonly start = performance.now();
  private last = this.start;

  constructor(
    private readonly maxMs: number,
    private readonly signal?: AbortSignal,
  ) {}

  /** False once the search should stop where it is. */
  async next(): Promise<boolean> {
    const now = performance.now();
    if (now - this.last > 10) {
      await new Promise((resolve) => setImmediate(resolve));
      this.last = performance.now();
    }
    return !this.signal?.aborted && now - this.start < this.maxMs;
  }
}

/** Which lines qualify, as SQL over stream and level. */
interface Scope {
  where: string;
  params: string[];
}

const ALL: Scope = { where: '1', params: [] };

function scopeOf(streamList: number[] | null, severities: ReadonlySet<number> | null): Scope {
  const parts: string[] = [];
  const params: string[] = [];
  if (streamList) {
    parts.push('stream IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(streamList));
  }
  if (severities) {
    parts.push('level IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify([...severities]));
  }
  return parts.length ? { where: `(${parts.join(' AND ')})`, params } : ALL;
}

function textOf(filter: LogFilter): Scope {
  if (filter.terms.length === 0) return ALL;
  // LIKE is fast, but ignores case for A-Z only
  const like = filter.terms.map((t) => /^[\x20-\x7e]*$/.test(t.text));
  return {
    where: filter.terms.map((t, i) => (like[i] ? `msg ${t.negate ? 'NOT ' : ''}LIKE ? ESCAPE '\\'` : `${t.negate ? 'NOT ' : ''}contains_text(msg, ?)`)).join(' AND '),
    params: filter.terms.map((t, i) => (like[i] ? `%${t.text.replace(/[\\%_]/g, '\\$&')}%` : t.text.toLowerCase())),
  };
}

export type FactsOf = (s: StreamInfo) => StreamFacts;

function matchingStreams(filter: LogFilter, facts: FactsOf): number[] | null {
  const all = [...allStreams().values()];
  const ids = all.filter((s) => filter.streamMisses(facts(s)).length === 0).map((s) => s.id);
  return ids.length === all.length ? null : ids;
}

/**
 * Time ranges, in microseconds, that hold lines in scope: each at most
 * SLICE_LINES long, nearest to the starting end of the window first.
 */
function* slices(scope: Scope, fromUs: number, toUs: number, forward: boolean): Generator<[number, number]> {
  const held = logDb().prepare('SELECT MIN(minute) AS lo, MAX(minute) AS hi FROM log_counts').get() as { lo: number | null; hi: number | null };
  if (held.lo === null || held.hi === null) return;
  const first = Math.max(Math.floor(fromUs / MINUTE_US), held.lo);
  const last = Math.min(Math.ceil(toUs / MINUTE_US), held.hi + 1);
  const stmt = logDb().prepare(
    `SELECT minute, SUM(n) AS total FROM log_counts WHERE minute >= ? AND minute < ?
     GROUP BY minute HAVING SUM(CASE WHEN ${scope.where} THEN n ELSE 0 END) > 0 ORDER BY minute ${forward ? 'ASC' : 'DESC'}`,
  );
  const clamp = (a: number, b: number): [number, number] => [Math.max(a * MINUTE_US, fromUs), Math.min(b * MINUTE_US, toUs)];
  for (let day = 0; day * DAY_MINUTES < last - first; day++) {
    const lo = forward ? first + day * DAY_MINUTES : Math.max(first, last - (day + 1) * DAY_MINUTES);
    const hi = forward ? Math.min(last, lo + DAY_MINUTES) : last - day * DAY_MINUTES;
    let run: { lo: number; hi: number; lines: number } | null = null;
    for (const { minute, total } of stmt.all(lo, hi, ...scope.params) as Array<{ minute: number; total: number }>) {
      const adjacent = run && (forward ? minute === run.hi : minute === run.lo - 1);
      if (run && adjacent && run.lines + total <= SLICE_LINES) {
        if (forward) run.hi = minute + 1;
        else run.lo = minute;
        run.lines += total;
        continue;
      }
      if (run) yield clamp(run.lo, run.hi);
      run = { lo: minute, hi: minute + 1, lines: total };
    }
    if (run) yield clamp(run.lo, run.hi);
  }
}

export interface SearchResult {
  lines: StoredLine[];
  /** How far the search got, in microseconds. Equals the window's end if it finished. */
  reached: number;
  complete: boolean;
}

/** The lines nearest to one end of [fromUs, toUs), newest first unless `forward`. */
export async function searchLines(
  filter: LogFilter,
  facts: FactsOf,
  { fromUs, toUs, limit, forward = false }: { fromUs: number; toUs: number; limit: number; forward?: boolean },
  budget: Budget,
): Promise<SearchResult> {
  const scope = scopeOf(matchingStreams(filter, facts), filter.severities);
  const text = textOf(filter);
  const stmt = logDb().prepare(
    `SELECT id, stream, level, msg FROM logs WHERE id >= ? AND id < ? AND ${scope.where} AND ${text.where} ORDER BY id ${forward ? 'ASC' : 'DESC'} LIMIT ?`,
  );
  const lines: StoredLine[] = [];
  let reached = forward ? fromUs : toUs;
  for (const [lo, hi] of slices(scope, fromUs, toUs, forward)) {
    if (!(await budget.next())) return { lines, reached, complete: false };
    lines.push(...(stmt.all(lo, hi, ...scope.params, ...text.params, limit - lines.length) as StoredLine[]));
    if (lines.length >= limit) return { lines, reached: lines[lines.length - 1].id, complete: true };
    reached = forward ? hi : lo;
  }
  return { lines, reached: forward ? toUs : fromUs, complete: true };
}

export interface CountRow {
  bucket: number;
  stream: number;
  level: number;
  n: number;
}

/**
 * Lines per bucket, stream and severity, for the chart and the facets. Rows
 * that miss the query in one field only are included: they say how many lines
 * choosing another value of that field would show.
 */
export async function countLines(
  filter: LogFilter,
  facts: FactsOf,
  { fromUs, toUs, stepMs }: { fromUs: number; toUs: number; stepMs: number },
  budget: Budget,
  onRows: (rows: CountRow[]) => void,
): Promise<{ reached: number; complete: boolean }> {
  const matching: number[] = [];
  const near: number[] = [];
  for (const s of allStreams().values()) {
    const misses = filter.streamMisses(facts(s)).length;
    if (misses === 0) matching.push(s.id);
    else if (misses === 1) near.push(s.id);
  }
  const a = scopeOf(matching, null);
  const b = scopeOf(near, filter.severities);
  const scope: Scope = { where: `(${a.where} OR ${b.where})`, params: [...a.params, ...b.params] };
  const db = logDb();

  if (filter.terms.length === 0 && stepMs % MINUTE_MS === 0) {
    const step = stepMs / MINUTE_MS;
    const stmt = db.prepare(`SELECT minute / ${step} AS bucket, stream, level, SUM(n) AS n FROM log_counts WHERE minute >= ? AND minute < ? AND ${scope.where} GROUP BY 1, 2, 3`);
    const first = Math.floor(fromUs / MINUTE_US);
    for (let hi = Math.ceil(toUs / MINUTE_US); hi > first; hi -= DAY_MINUTES) {
      if (!(await budget.next())) return { reached: hi * MINUTE_US, complete: false };
      onRows(stmt.all(Math.max(first, hi - DAY_MINUTES), hi, ...scope.params) as CountRow[]);
    }
    return { reached: fromUs, complete: true };
  }

  const text = textOf(filter);
  const stmt = db.prepare(
    `SELECT id / ${stepMs * 1_000} AS bucket, stream, level, COUNT(*) AS n FROM logs WHERE id >= ? AND id < ? AND ${scope.where} AND ${text.where} GROUP BY 1, 2, 3`,
  );
  let reached = toUs;
  for (const [lo, hi] of slices(scope, fromUs, toUs, false)) {
    if (!(await budget.next())) return { reached, complete: false };
    onRows(stmt.all(lo, hi, ...scope.params, ...text.params) as CountRow[]);
    reached = lo;
  }
  return { reached: fromUs, complete: true };
}

/* ── Hosts and size ─────────────────────────────────────────────────── */

export interface LogHost {
  host: string;
  name: string;
  status: Record<string, string>;
  seenAt: number;
}

export function noteHost(host: string, name: string, status: Record<string, string>, now = Date.now()): void {
  logDb()
    .prepare(
      `INSERT INTO log_hosts (host, name, status, seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(host) DO UPDATE SET name = excluded.name, status = excluded.status, seen_at = excluded.seen_at`,
    )
    .run(host, name, JSON.stringify(status), now);
}

export function logHosts(): LogHost[] {
  const rows = logDb().prepare('SELECT host, name, status, seen_at FROM log_hosts ORDER BY name').all() as Array<{ host: string; name: string; status: string; seen_at: number }>;
  return rows.map((r) => ({ host: r.host, name: r.name, status: JSON.parse(r.status) as Record<string, string>, seenAt: r.seen_at }));
}

export function oldestMinute(): number | null {
  return (logDb().prepare('SELECT MIN(minute) AS m FROM log_counts').get() as { m: number | null }).m;
}

/** Everything before this was deleted here, in microseconds. */
export function floorUs(): number {
  return Number(getMeta('floor') ?? 0);
}

function usedBytes(): number {
  const db = logDb();
  const pages = Number(db.pragma('page_count', { simple: true })) - Number(db.pragma('freelist_count', { simple: true }));
  return pages * Number(db.pragma('page_size', { simple: true }));
}

export function storeSize(): { lines: number; bytes: number; oldest: number | null } {
  const { n } = logDb().prepare('SELECT COALESCE(SUM(n), 0) AS n FROM log_counts').get() as { n: number };
  const oldest = oldestMinute();
  return { lines: n, bytes: usedBytes(), oldest: oldest === null ? null : oldest * MINUTE_MS };
}

/* ── Retention ──────────────────────────────────────────────────────── */

/** Delete everything before `minute`, a slice at a time. */
async function deleteBefore(minute: number, budget: Budget): Promise<number> {
  const db = logDb();
  const oldest = oldestMinute();
  if (oldest === null || oldest >= minute) return 0;
  const lines = db.prepare('DELETE FROM logs WHERE id < ?');
  const counts = db.prepare('DELETE FROM log_counts WHERE minute < ?');
  const outbox = db.prepare('DELETE FROM log_outbox WHERE id < ?');
  let deleted = 0;
  const cut = db.transaction((end: number) => {
    deleted += lines.run(end * MINUTE_US).changes;
    counts.run(end);
    outbox.run(end * MINUTE_US);
    setMeta('floor', String(end * MINUTE_US));
  });
  const ends = [...slices(ALL, 0, minute * MINUTE_US, true)].map(([, hi]) => hi / MINUTE_US);
  for (const end of ends) {
    cut(end);
    await budget.next();
  }
  return deleted;
}

/** Enforce LOG_HISTORY_DAYS, then LOG_HISTORY_MAX_MB. Returns lines deleted. */
export async function pruneLogs(now = Date.now()): Promise<number> {
  const db = logDb();
  const budget = new Budget(Infinity);
  let deleted = await deleteBefore(Math.floor((now - config.logs.historyDays * 86_400_000) / MINUTE_MS), budget);

  const max = config.logs.maxMb * 1024 * 1024;
  const used = usedBytes();
  if (used > max) {
    // A little under the limit, so this doesn't run again right away
    const { n } = db.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM log_counts').get() as { n: number };
    const excess = Math.ceil(n * (1 - (max * 0.9) / used));
    let passed = 0;
    let end = 0;
    for (const row of db.prepare('SELECT minute, SUM(n) AS n FROM log_counts GROUP BY minute ORDER BY minute').iterate() as IterableIterator<{ minute: number; n: number }>) {
      passed += row.n;
      if (passed >= excess) {
        end = row.minute + 1;
        break;
      }
    }
    deleted += await deleteBefore(end, budget);
  }

  // Forget sources nothing refers to any more; VictoriaLogs may still
  const keepDays = Math.max(config.logs.historyDays, victoriaLogsConfigured() ? config.victoriaLogs.retentionDays : 0);
  const gone = db.prepare('DELETE FROM log_streams WHERE last_ts < ? AND id NOT IN (SELECT DISTINCT stream FROM log_counts)').run(now - keepDays * 86_400_000).changes;
  if (gone > 0) forgetStreams();
  return deleted;
}

/** Remove demo lines, when a demo installation goes live. */
export function purgeSimulatedLogs(): number {
  const db = logDb();
  return db.transaction(() => {
    const lines = db.prepare('DELETE FROM logs WHERE stream IN (SELECT id FROM log_streams WHERE simulated = 1)').run().changes;
    if (lines > 0 || db.prepare('SELECT 1 FROM log_streams WHERE simulated = 1 LIMIT 1').get()) {
      db.exec(`DELETE FROM log_counts WHERE stream IN (SELECT id FROM log_streams WHERE simulated = 1);
        DELETE FROM log_hosts WHERE host IN (SELECT host FROM log_streams WHERE simulated = 1);
        DELETE FROM log_streams WHERE simulated = 1`);
      forgetStreams();
    }
    return lines;
  })();
}
