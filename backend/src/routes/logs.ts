import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { compileLogQuery, LogQueryError, parseLogQuery, type LogFilter } from '../logs/query';
import { deleteSavedQuery, savedQueries, saveQuery } from '../logs/saved';
import { context, Directory, logRetentionMs, planBuckets, search, stats, type Window } from '../logs/service';
import { allStreams, logHosts, storeSize, type StoredLine } from '../logs/store';
import { onLines } from '../logs/tail';
import { victoriaLogsEnabled, victoriaLogsStatus } from '../logs/victoriaLogs';
import { RANGE_MS, RANGES, type HistoryRange } from '../metrics/grid';
import type { MetricsProvider } from '../providers/types';
import { audit } from '../security/audit';
import { requireAuth, requireAuthOrGuest, requirePermission } from '../security/middleware';
import { roleHasPermission } from '../security/permissions';

const MIN_WINDOW_MS = 1_000;

const timestamp = z.coerce.number().int().min(0).max(8_640_000_000_000);
const lineId = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const windowSchema = z
  .object({
    q: z.string().max(1_000).default(''),
    range: z.enum(RANGES as [HistoryRange, ...HistoryRange[]]).default('1h'),
    from: timestamp.optional(),
    to: timestamp.optional(),
    /** Only lines older than this one. */
    before: lineId.optional(),
    limit: z.coerce.number().int().min(1).max(1_000).default(200),
  })
  .refine((q) => (q.from === undefined) === (q.to === undefined), 'from and to go together')
  .refine((q) => q.from === undefined || q.to! - q.from >= MIN_WINDOW_MS, 'the window must be at least a second long');

const contextSchema = z.object({
  id: lineId,
  stream: z.coerce.number().int().min(1),
  scope: z.enum(['stream', 'host']).default('stream'),
  count: z.coerce.number().int().min(1).max(200).default(25),
});

const savedSchema = z.object({ name: z.string().trim().min(1).max(80), query: z.string().trim().min(1).max(1_000) }).strict();

/** Parse the query string, or answer 400 with a message people can act on. */
function read<S extends z.ZodType>(schema: S, req: Request, res: Response): z.output<S> | null {
  const parsed = schema.safeParse(req.query);
  if (parsed.success) return parsed.data;
  res.status(400).json({ error: 'invalid_query', message: parsed.error.issues.map((i) => `${i.path.join('.') || 'query'}: ${i.message}`).join('; ') });
  return null;
}

function compile(q: string, res: Response): LogFilter | null {
  try {
    return compileLogQuery(parseLogQuery(q));
  } catch (err) {
    if (!(err instanceof LogQueryError)) throw err;
    res.status(400).json({ error: 'invalid_query', message: err.message });
    return null;
  }
}

function resolveWindow(q: z.infer<typeof windowSchema>, res: Response): (Window & { stepMs: number }) | null {
  const now = Date.now();
  const to = q.to ?? now;
  const from = Math.max(q.from ?? to - RANGE_MS[q.range], now - logRetentionMs());
  if (to - from < MIN_WINDOW_MS) {
    res.status(400).json({ error: 'outside_retention', message: `Logs are kept for ${Math.floor(logRetentionMs() / 86_400_000)} days` });
    return null;
  }
  return planBuckets({ from, to });
}

/** Stop working for a client that went away. */
function whileConnected(res: Response): AbortSignal {
  const gone = new AbortController();
  res.on('close', () => gone.abort());
  return gone.signal;
}

/** `/api/logs/*`: search, counts, context, live tail and saved searches. */
export function createLogsRouter(provider: MetricsProvider): Router {
  const router = Router();
  router.use(requireAuthOrGuest('logs.view', 'logs'));

  router.get('/overview', (_req: Request, res: Response) => {
    const dir = new Directory(provider);
    const remote = victoriaLogsEnabled() ? victoriaLogsStatus() : null;
    res.json({
      retentionDays: Math.floor(logRetentionMs() / 86_400_000),
      ranges: RANGES.filter((r) => RANGE_MS[r] <= logRetentionMs()),
      store: {
        kind: remote ? 'victorialogs' : 'local',
        healthy: remote?.healthy ?? true,
        pendingLines: remote?.pendingLines ?? 0,
        localDays: config.logs.historyDays,
        maxMb: config.logs.maxMb,
        ...storeSize(),
        /** Units and containers with lines in either store. */
        sources: allStreams().size,
      },
      hosts: logHosts().map((h) => ({ id: dir.get(h.host).id, name: dir.get(h.host).name, status: h.status, seenAt: h.seenAt })),
    });
  });

  router.get('/search', async (req: Request, res: Response, next) => {
    const q = read(windowSchema, req, res);
    const window = q && resolveWindow(q, res);
    const filter = window && compile(q.q, res);
    if (!filter) return;
    try {
      const dir = new Directory(provider);
      const toUs = Math.min(window.to * 1_000, q.before ?? Infinity);
      const found = await search(filter, dir.facts, { fromUs: window.from * 1_000, toUs, limit: q.limit }, whileConnected(res));
      const more = !found.complete || found.lines.length >= q.limit;
      res.json({
        from: window.from,
        to: window.to,
        lines: dir.lines(found.lines),
        /** Pass as `before` for the next page; null at the end of the window. */
        next: more ? found.reached : null,
        /** False when the search ran out of time rather than out of lines. */
        complete: found.complete,
        reached: Math.floor(found.reached / 1_000),
        degraded: found.degraded,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/stats', async (req: Request, res: Response, next) => {
    const q = read(windowSchema, req, res);
    const window = q && resolveWindow(q, res);
    const filter = window && compile(q.q, res);
    if (!filter) return;
    try {
      res.json(await stats(filter, new Directory(provider), window, whileConnected(res)));
    } catch (err) {
      next(err);
    }
  });

  router.get('/context', async (req: Request, res: Response, next) => {
    const q = read(contextSchema, req, res);
    if (!q) return;
    try {
      const found = await context(new Directory(provider), q.id, q.stream, q.scope, q.count, whileConnected(res));
      if (!found) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.json(found);
    } catch (err) {
      next(err);
    }
  });

  router.get('/tail', (req: Request, res: Response) => {
    const filter = typeof req.query.q === 'string' ? compile(req.query.q, res) : compile('', res);
    if (filter) tail(provider, filter, req, res);
  });

  router.get('/saved', (_req: Request, res: Response) => {
    res.json({ queries: savedQueries() });
  });

  router.post('/saved', requireAuth, requirePermission('logs.view'), (req: Request, res: Response) => {
    const parsed = savedSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_query', message: 'A saved search needs a name and a query' });
      return;
    }
    if (!compile(parsed.data.query, res)) return;
    const { user } = req.auth!;
    const saved = saveQuery(parsed.data.name, parsed.data.query, user.username);
    if (!saved) {
      res.status(409).json({ error: 'too_many', message: 'There are too many saved searches. Delete one first' });
      return;
    }
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'logs.search_saved', target: saved.name, result: 'success' });
    res.status(201).json(saved);
  });

  router.delete('/saved/:id', requireAuth, requirePermission('logs.view'), (req: Request, res: Response) => {
    const { user } = req.auth!;
    const saved = savedQueries().find((q) => q.id === req.params.id);
    if (!saved) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (saved.createdBy !== user.username && !roleHasPermission(user.role, 'settings.manage')) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    deleteSavedQuery(saved.id);
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'logs.search_deleted', target: saved.name, result: 'success' });
    res.json({ ok: true });
  });

  return router;
}

/* ── Live tail ──────────────────────────────────────────────────────── */

const FLUSH_MS = 250;
/** Per flush and client; a browser can't show more anyway. */
const MAX_PER_FLUSH = 100;
const HEARTBEAT_MS = 15_000;
/** Then the browser reconnects, which checks its session again. */
const MAX_AGE_MS = 5 * 60_000;
const MAX_TAILS = 100;
const MAX_TAILS_PER_IP = 12;
/** Hosts send at their own pace, so lines can arrive this late. */
const OVERLAP_US = 10_000_000;
const REPLAY_LINES = 500;

const tails = new Map<string, number>();

/**
 * Server-sent events: `data` carries an array of lines, oldest first, and
 * `dropped` how many were left out to keep up. Resumes after Last-Event-ID or
 * `after` with some overlap; clients drop the ids they already have.
 */
function tail(provider: MetricsProvider, filter: LogFilter, req: Request, res: Response): void {
  const ip = req.ip ?? 'unknown';
  const own = tails.get(ip) ?? 0;
  if (own >= MAX_TAILS_PER_IP || [...tails.values()].reduce((a, b) => a + b, 0) >= MAX_TAILS) {
    res.status(429).json({ error: 'too_many_tails', message: 'Too many live tails are open' });
    return;
  }
  tails.set(ip, own + 1);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');

  let dir = new Directory(provider);
  let pending: StoredLine[] = [];
  let dropped = 0;
  let blocked = false;

  const flush = () => {
    if (blocked) return;
    if (dropped > 0) {
      res.write(`event: dropped\ndata: ${dropped}\n\n`);
      dropped = 0;
    }
    if (pending.length === 0) return;
    const lines = dir.lines(pending.sort((a, b) => a.id - b.id));
    pending = [];
    if (lines.length > 0) blocked = !res.write(`id: ${lines[lines.length - 1].id}\ndata: ${JSON.stringify(lines)}\n\n`);
  };
  res.on('drain', () => (blocked = false));

  const stop = onLines((lines) => {
    const streams = allStreams();
    for (const l of lines) {
      const s = streams.get(l.stream);
      if (!s || (filter.severities && !filter.severities.has(l.level)) || !filter.messageMatches(l.msg) || filter.streamMisses(dir.facts(s)).length > 0) continue;
      pending.push(l);
    }
    if (pending.length > MAX_PER_FLUSH) {
      dropped += pending.length - MAX_PER_FLUSH;
      pending = pending.slice(-MAX_PER_FLUSH);
    }
  });

  const after = lineId.safeParse(req.headers['last-event-id'] ?? req.query.after);
  if (after.success && after.data > 0) {
    void search(filter, dir.facts, { fromUs: after.data - OVERLAP_US, toUs: Number.MAX_SAFE_INTEGER, limit: REPLAY_LINES }, whileConnected(res))
      .then(({ lines }) => {
        const have = new Set(pending.map((l) => l.id));
        pending.push(...lines.filter((l) => !have.has(l.id)));
      })
      .catch((err) => console.error('[logs] live tail could not catch up:', err));
  }

  const timers = [
    setInterval(flush, FLUSH_MS),
    setInterval(() => {
      res.write(': still here\n\n');
      dir = new Directory(provider);
    }, HEARTBEAT_MS),
    setTimeout(() => res.end(), MAX_AGE_MS),
  ];
  res.on('close', () => {
    stop();
    timers.forEach(clearInterval);
    const left = (tails.get(ip) ?? 1) - 1;
    if (left > 0) tails.set(ip, left);
    else tails.delete(ip);
  });
}
