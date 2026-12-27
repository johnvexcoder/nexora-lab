import { config } from '../config';
import { logDb, getMeta, setMeta } from './db';
import { levelOf, type LogFilter, type StreamField } from './query';
import { adoptStreams, allStreams, type CountRow, type FactsOf, type StoredLine, type StreamInfo } from './store';

/**
 * Optional long-term store: a VictoriaLogs single-node server.
 *
 * Every line goes to SQLite first, so searches, the live tail and repeated
 * batches work the same with or without it. An outbox lists the lines still
 * to be copied; an outage only makes it longer. Only what SQLite has already
 * deleted is read from here.
 *
 * The server confirms lines a few seconds before they are on its disk. So they
 * stay in the outbox for a while. If it restarted meanwhile, those it no longer
 * has are sent again.
 */

const BATCH_LINES = 2_000;
const EXPORT_INTERVAL_MS = 5_000;
const MAX_BACKOFF_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
/** Well past the server's own -inmemoryDataFlushInterval of 5 s. */
const SETTLE_MS = 60_000;
/** The server refuses queries over 16 KiB (-search.maxQueryLen). */
const MAX_QUERY_BYTES = 16_000;
const PIPE_BYTES = 300;
const LIST_BYTES = 4_000;
/** An answer reads for about this long, in steps, then says how far it got. */
const READ_MS = 5_000;
const STEP_MS = 1_000;
const DAY_US = 86_400_000_000;
const MIN_STEP_US = 60_000_000;
/**
 * Stands for an empty line: VictoriaLogs replaces an empty message with a text
 * of its own. Stored lines never contain NUL, so nothing else looks like it.
 */
const EMPTY = '\0';
const STREAM_LABELS = ['host', 'source', 'unit', 'container'] as const;

export function victoriaLogsEnabled(): boolean {
  // Demo lines never leave the local database
  return config.victoriaLogs.url !== '' && !config.mockMode;
}

class RefusedError extends Error {}

async function request(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  const { url, username, password } = config.victoriaLogs;
  const headers = new Headers(init.headers);
  if (username) headers.set('Authorization', `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const res = await fetch(`${url}${path}`, { ...init, headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    throw new RefusedError(`VictoriaLogs answered ${res.status}${body ? `: ${body}` : ''}`);
  }
  return res;
}

function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === 'TimeoutError') return `no answer within ${REQUEST_TIMEOUT_MS / 1000}s`;
  const cause = err.cause as { code?: string; message?: string } | undefined;
  return cause?.code ?? cause?.message ?? err.message;
}

/** RFC 3339 with microseconds; ids are microseconds. */
export function toTime(us: number): string {
  const seconds = Math.floor(us / 1_000_000);
  return `${new Date(seconds * 1_000).toISOString().slice(0, 19)}.${String(us - seconds * 1_000_000).padStart(6, '0')}Z`;
}

export function fromTime(time: string): number {
  const m = /^(.+?)(?:\.(\d{1,9}))?Z$/.exec(time);
  if (!m) return NaN;
  return Date.parse(`${m[1]}Z`) * 1_000 + Number((m[2] ?? '').padEnd(6, '0').slice(0, 6));
}

/* ── Export ─────────────────────────────────────────────────────────── */

/** When the server started, or '' if it won't say. */
async function serverStart(): Promise<string> {
  try {
    const metrics = await (await request('/metrics', { method: 'GET' })).text();
    return /^process_start_time_seconds (\S+)/m.exec(metrics)?.[1] ?? '';
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err;
    await request('/health', { method: 'GET' }); // up, but its metrics may need a key
    return '';
  }
}

/** Sources the server has lines of: after logs.db was lost, nothing else knows them. */
async function serverStreams(now: number): Promise<Parameters<typeof adoptStreams>[0]> {
  const from = (now - config.victoriaLogs.retentionDays * 86_400_000) * 1_000;
  const labels = [...STREAM_LABELS, 'image', 'project', 'service'] as const;
  const found = await rows(`_time:[${toTime(from)}, ${toTime(now * 1_000)}) ${OURS} | stats by (${labels.join(', ')}) max(_time) as last | sort by (last)`);
  return found
    .filter((r) => r.host)
    .map((r) => ({ host: r.host, source: r.source, unit: r.unit ?? '', container: r.container ?? '', image: r.image ?? '', project: r.project ?? '', service: r.service ?? '', last: Math.floor(fromTime(r.last) / 1_000) }));
}

/** Lines sent lately that a restarted server still has, so on its disk. */
async function survivors(): Promise<number[]> {
  const { lo, hi } = logDb().prepare('SELECT MIN(id) AS lo, MAX(id) AS hi FROM log_outbox WHERE sent IS NOT NULL').get() as { lo: number | null; hi: number | null };
  if (lo === null || hi === null) return [];
  return (await rows(`_time:[${toTime(lo)}, ${toTime(hi + 1)}) ${OURS} | fields _time`)).map((r) => fromTime(r._time));
}

/** Copy the next batch. Returns false once nothing is waiting. */
export async function exportLogBatch(now = Date.now()): Promise<boolean> {
  const db = logDb();
  const target = config.victoriaLogs.url;
  if (getMeta('victorialogs') !== target) {
    // A new server gets everything still held here
    db.transaction(() => {
      db.prepare(
        `INSERT OR REPLACE INTO log_outbox (id)
         SELECT id FROM logs WHERE stream NOT IN (SELECT id FROM log_streams WHERE simulated = 1)`,
      ).run();
      setMeta('victorialogs', target);
      setMeta('victorialogs_started', 'unknown');
    })();
  }
  const started = await serverStart();
  if (getMeta('victorialogs_started') !== started) {
    const known = await serverStreams(now);
    const safe = await survivors();
    db.transaction(() => {
      adoptStreams(known);
      db.prepare('DELETE FROM log_outbox WHERE sent IS NOT NULL AND id IN (SELECT value FROM json_each(?))').run(JSON.stringify(safe));
      db.prepare('UPDATE log_outbox SET sent = NULL').run();
      setMeta('victorialogs_started', started);
    })();
  } else {
    db.prepare('DELETE FROM log_outbox WHERE sent < ?').run(now - SETTLE_MS);
  }

  const lines = db
    .prepare('SELECT l.id, l.stream, l.level, l.msg FROM log_outbox o JOIN logs l ON l.id = o.id WHERE o.sent IS NULL ORDER BY o.id LIMIT ?')
    .all(BATCH_LINES) as StoredLine[];
  if (lines.length === 0) return false;
  const streams = allStreams();
  const body = lines
    .map((l) => {
      const s = streams.get(l.stream)!;
      const row: Record<string, string> = { _time: toTime(l.id), _msg: l.msg || EMPTY, host: s.host, source: s.source, level: levelOf(l.level), severity: String(l.level) };
      for (const k of ['unit', 'container', 'image', 'project', 'service'] as const) if (s[k]) row[k] = s[k];
      return JSON.stringify(row);
    })
    .join('\n');
  await request(`/insert/jsonline?_stream_fields=${STREAM_LABELS.join(',')}&_time_field=_time&_msg_field=_msg`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/stream+json' },
    body,
  });
  db.prepare('UPDATE log_outbox SET sent = ? WHERE id IN (SELECT value FROM json_each(?))').run(now, JSON.stringify(lines.map((l) => l.id)));
  return lines.length === BATCH_LINES;
}

const state = { healthy: false, lastError: null as string | null, failures: 0 };

export function victoriaLogsStatus(): { healthy: boolean; lastError: string | null; pendingLines: number } {
  const { c } = logDb().prepare('SELECT COUNT(*) AS c FROM log_outbox WHERE sent IS NULL').get() as { c: number };
  return { healthy: state.healthy, lastError: state.lastError, pendingLines: c };
}

/** Run the export loop. Returns a function that stops it. */
export function startLogExport(intervalMs = EXPORT_INTERVAL_MS): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const run = async (): Promise<void> => {
    try {
      while (!stopped && (await exportLogBatch())) {
        // keep going until the outbox is empty
      }
      if (!state.healthy) console.log(`[logs] VictoriaLogs export is running (${config.victoriaLogs.url})`);
      Object.assign(state, { healthy: true, lastError: null, failures: 0 });
    } catch (err) {
      const message = describe(err);
      if (state.failures === 0) console.warn(`[logs] VictoriaLogs export failed: ${message}. Lines stay in SQLite and are sent once it is back.`);
      Object.assign(state, { healthy: false, lastError: message, failures: state.failures + 1 });
    }
    if (stopped) return;
    timer = setTimeout(() => void run(), state.failures > 0 ? Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** Math.min(state.failures, 4)) : intervalMs);
    timer.unref();
  };
  void run();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/* ── Query ──────────────────────────────────────────────────────────── */

const quote = (s: string) => JSON.stringify(s);
const inList = (values: Iterable<string>) => `in(${[...new Set(values)].map(quote).join(',')})`;
/** Lower case the way the server does it: letter by letter, one for one. */
const lower = (s: string) => [...s].map((c) => [...c.toLowerCase()][0]).join('');
/** Lines Nexora wrote, should the server hold others too. */
const OURS = 'source:in("journal","container")';

/** Split a list so that each part stays under `max` bytes. */
function pack(items: string[], max: number): string[][] {
  const parts: string[][] = [];
  let left = 0;
  for (const item of items) {
    const size = Buffer.byteLength(item) + 4; // and a comma or " or "
    if (parts.length === 0 || size > left) {
      parts.push([]);
      left = max;
    }
    parts[parts.length - 1].push(item);
    left -= size;
  }
  return parts;
}

/**
 * The query as LogsQL. Names are matched here, against the streams SQLite
 * knows, so wildcards and host names mean the same in both stores. A filter
 * that names many streams becomes several queries; no line matches two.
 */
export function toLogsQL(filter: LogFilter, facts: FactsOf, fromUs: number, toUs: number, allowMiss = false): string[] {
  const time = `_time:[${toTime(fromUs)}, ${toTime(toUs)})`;
  // Several times faster than a regular expression that ignores case
  const text = filter.terms.map((t) => `${t.negate ? '!' : ''}lower:*${quote(lower(t.text))}*`).join(' ');
  const pipe = text && ` | format "<lc:_msg>" as lower | filter ${text}`;

  const streams = [...allStreams().values()];
  const byHost = (list: StreamInfo[]) => {
    const groups = new Map<string, StreamInfo[]>();
    for (const s of list) groups.set(s.host, [...(groups.get(s.host) ?? []), s]);
    return groups;
  };
  const everywhere = byHost(streams);
  const clauses = (list: StreamInfo[], severities: ReadonlySet<number> | null): string[] => {
    const level = severities ? ` severity:${inList([...severities].map(String))}` : '';
    if (list.length === 0) return [];
    if (list.length === streams.length) return [`(${OURS}${level})`];
    const whole: string[] = [];
    const some: string[] = [];
    for (const [host, own] of byHost(list)) {
      if (own.length === everywhere.get(host)!.length) {
        whole.push(host);
        continue;
      }
      for (const [source, field] of [['journal', 'unit'], ['container', 'container']] as const) {
        for (const names of pack(own.filter((s) => s.source === source).map((s) => s[field]), LIST_BYTES)) {
          some.push(`(host:=${quote(host)} source:=${source} ${field}:${inList(names)}${level})`);
        }
      }
    }
    return [...pack(whole, LIST_BYTES).map((hosts) => `(host:${inList(hosts)} ${OURS}${level})`), ...some];
  };

  const misses = new Map<number, StreamField[]>(streams.map((s) => [s.id, filter.streamMisses(facts(s))]));
  const missing = (n: number) => streams.filter((s) => misses.get(s.id)!.length === n);
  const any = [...clauses(missing(0), allowMiss ? null : filter.severities), ...(allowMiss ? clauses(missing(1), filter.severities) : [])];
  return pack(any, MAX_QUERY_BYTES - PIPE_BYTES - Buffer.byteLength(time + pipe)).map((c) => `${time} ${c.length === 1 ? c[0] : `(${c.join(' or ')})`}${pipe}`);
}

/** Finds the stream a row of an answer belongs to. */
function streamFinder(): (row: Record<string, string>) => number | undefined {
  const key = (host: string, source: string, unit = '', container = '') => [host, source, unit, container].join('\n');
  const ids = new Map([...allStreams().values()].map((s) => [key(s.host, s.source, s.unit, s.container), s.id]));
  return (r) => ids.get(key(r.host, r.source, r.unit, r.container));
}

async function rows(query: string, signal?: AbortSignal): Promise<Array<Record<string, string>>> {
  const res = await request('/select/logsql/query', { method: 'POST', body: new URLSearchParams({ query }) }, signal);
  return (await res.text())
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, string>);
}

export interface Reached {
  /** How far the reading got, in microseconds. */
  reached: number;
  complete: boolean;
}

/**
 * Go through a window from one end in steps that take about a second each, so
 * a slow server gives a part of the answer instead of none. `read` returns
 * true when it needs no more.
 */
async function inSteps(fromUs: number, toUs: number, forward: boolean, read: (fromUs: number, toUs: number) => Promise<boolean>, signal?: AbortSignal): Promise<Reached> {
  const start = performance.now();
  const [first, end] = forward ? [fromUs, toUs] : [toUs, fromUs];
  let at = first;
  let width = DAY_US;
  while (at !== end) {
    const began = performance.now();
    if (at !== first && began - start > READ_MS) return { reached: at, complete: false };
    const next = forward ? Math.min(end, at + width) : Math.max(end, at - width);
    try {
      if (await read(Math.min(at, next), Math.max(at, next))) return { reached: next, complete: true };
    } catch (err) {
      if (at === first || signal?.aborted) throw err;
      return { reached: at, complete: false };
    }
    at = next;
    const pace = STEP_MS / Math.max(performance.now() - began, 1);
    width = Math.max(MIN_STEP_US, Math.round(width * Math.min(4, Math.max(0.25, pace))));
  }
  return { reached: end, complete: true };
}

export async function searchVictoriaLogs(
  filter: LogFilter,
  facts: FactsOf,
  { fromUs, toUs, limit, forward = false }: { fromUs: number; toUs: number; limit: number; forward?: boolean },
  signal?: AbortSignal,
): Promise<Reached & { lines: StoredLine[] }> {
  const streamOf = streamFinder();
  const lines = new Map<number, StoredLine>();
  const read = async (from: number, to: number): Promise<boolean> => {
    for (;;) {
      const page: StoredLine[] = [];
      let more = false;
      for (const query of toLogsQL(filter, facts, from, to)) {
        const found = await rows(`${query} | sort by (_time${forward ? '' : ' desc'}) limit ${limit} | fields _time, _msg, ${STREAM_LABELS.join(', ')}, severity`, signal);
        more ||= found.length >= limit;
        for (const r of found) {
          const id = fromTime(r._time);
          if (Number.isSafeInteger(id)) page.push({ id, stream: streamOf(r) ?? -1, level: Number(r.severity ?? 6), msg: r._msg === EMPTY ? '' : (r._msg ?? '') });
        }
      }
      page.sort((a, b) => (forward ? a.id - b.id : b.id - a.id));
      for (const l of page.slice(0, limit)) if (l.stream !== -1) lines.set(l.id, l);
      if (lines.size >= limit) return true;
      // A batch whose answer got lost is there twice: a full page can hold
      // fewer than `limit` different lines without being the last
      if (!more && page.length <= limit) return false;
      const edge = page[Math.min(page.length, limit) - 1].id;
      if (forward) from = edge + 1;
      else to = edge;
    }
  };
  const got = await inSteps(fromUs, toUs, forward, read, signal);
  const found = [...lines.values()].slice(0, limit);
  return { ...got, lines: found, ...(found.length === limit && { reached: found[limit - 1].id }) };
}

/** Counts from the newest lines back. */
export function countVictoriaLogs(
  filter: LogFilter,
  facts: FactsOf,
  { fromUs, toUs, stepMs }: { fromUs: number; toUs: number; stepMs: number },
  onRows: (rows: CountRow[]) => void,
  signal?: AbortSignal,
): Promise<Reached> {
  const streamOf = streamFinder();
  const read = async (from: number, to: number): Promise<boolean> => {
    const counts: CountRow[] = [];
    for (const query of toLogsQL(filter, facts, from, to, true)) {
      for (const r of await rows(`${query} | stats by (_time:${stepMs / 1_000}s, ${STREAM_LABELS.join(', ')}, severity) count() as n`, signal)) {
        const stream = streamOf(r);
        if (stream !== undefined) counts.push({ bucket: Math.floor(fromTime(r._time) / (stepMs * 1_000)), stream, level: Number(r.severity ?? 6), n: Number(r.n) });
      }
    }
    onRows(counts);
    return false;
  };
  return inSteps(fromUs, toUs, false, read, signal);
}

export { describe as describeVictoriaLogsError };
