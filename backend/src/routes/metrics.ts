import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { rawRetentionMs } from '../db/database';
import { METRIC_KEYS, METRICS, type MetricKey } from '../metrics/catalog';
import { renderPrometheus } from '../metrics/exposition';
import { RANGE_MS, RANGES, type HistoryRange } from '../metrics/grid';
import { ANOMALY_METRICS } from '../alerts/model';
import { usualSeries, USUAL_DAYS } from '../metrics/usual';
import { availableRanges, queryHistory, retentionMs, type HistoryResult } from '../metrics/history';
import { victoriaEnabled, victoriaStatus } from '../metrics/victoria';
import type { MetricsProvider } from '../providers/types';
import { applySensorFlags, featureEnabled } from '../security/features';
import { requireAuthOrGuest } from '../security/middleware';
import { mayMeasure, viewOf } from '../security/view';
import { hit } from '../security/rateLimit';

const MIN_WINDOW_MS = 60_000;
const MAX_HOSTS = 200;
const MAX_USUAL_POINTS = 2_000;
/** Hosts compared to their usual at once; each one reads two weeks of history. */
const MAX_USUAL_HOSTS = 12;

const timestamp = z.coerce.number().int().min(0).max(8_640_000_000_000_000);

const querySchema = z
  .object({
    metric: z.enum(METRIC_KEYS),
    agg: z.enum(['avg', 'max']).default('avg'),
    range: z.enum(RANGES as [HistoryRange, ...HistoryRange[]]).optional(),
    from: timestamp.optional(),
    to: timestamp.optional(),
    host: z.union([z.string(), z.array(z.string())]).transform((v) => [v].flat()).pipe(z.array(z.string().min(1).max(256)).max(MAX_HOSTS)).optional(),
    compare: z.enum(['0', '1']).default('0'),
  })
  .refine((q) => (q.from === undefined) === (q.to === undefined), 'from and to go together')
  .refine((q) => q.from === undefined || q.to! - q.from >= MIN_WINDOW_MS, 'the window must be at least a minute long');

const usualSchema = z
  .object({
    metric: z.enum(ANOMALY_METRICS),
    from: timestamp,
    to: timestamp,
    stepMs: z.coerce.number().int().min(1_000).max(7 * 86_400_000),
    /** The host whose range to draw. */
    band: z.string().max(256).optional(),
    /** Hosts to look over for unusual periods. */
    host: z.union([z.string(), z.array(z.string())]).transform((v) => [v].flat()).pipe(z.array(z.string().min(1).max(256)).max(MAX_HOSTS)),
  })
  .refine((q) => q.to > q.from && (q.to - q.from) / q.stepMs <= MAX_USUAL_POINTS, 'too many points');

function visibleMetrics(): MetricKey[] {
  return METRIC_KEYS.filter((k) => k !== 'temp' || featureEnabled('temperature_monitoring'));
}

function summarise(values: Array<number | null>) {
  let min: number | null = null;
  let max: number | null = null;
  let last: number | null = null;
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (v === null) continue;
    min = min === null ? v : Math.min(min, v);
    max = max === null ? v : Math.max(max, v);
    last = v;
    sum += v;
    n++;
  }
  return { min, max, last, avg: n > 0 ? Math.round((sum / n) * 100) / 100 : null };
}

function series(result: HistoryResult, metric: MetricKey, hosts: Array<{ id: string; name: string }>) {
  const byHost = result.values.get(metric)!;
  return hosts.map((h) => ({ hostId: h.id, name: h.name, values: byHost.get(h.id)!, stats: summarise(byHost.get(h.id)!) }));
}

/** `/api/metrics/*`: what the metrics explorer reads. */
export function createMetricsRouter(provider: MetricsProvider): Router {
  const router = Router();
  router.use(requireAuthOrGuest('servers.view', 'serverStatus'));
  const viewFor = (req: Request) => viewOf({ signedIn: req.auth !== undefined, cookie: req.headers.cookie }, provider);

  router.get('/catalog', (req: Request, res: Response) => {
    const view = viewFor(req);
    const status = victoriaEnabled() ? victoriaStatus() : null;
    res.json({
      metrics: visibleMetrics().filter((k) => mayMeasure(view, k)).map((k) => ({ key: k, label: METRICS[k].label, unit: METRICS[k].unit, decimals: METRICS[k].decimals })),
      ranges: availableRanges(),
      store: {
        kind: status ? 'victoriametrics' : 'local',
        healthy: status?.healthy ?? true,
        pendingRows: status?.pendingRows ?? 0,
        rawHours: Math.round(rawRetentionMs() / 3_600_000),
        rollupDays: config.historyRollupDays,
        retentionDays: Math.floor(retentionMs() / 86_400_000),
      },
    });
  });

  router.get('/query', async (req: Request, res: Response, next) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_query', details: parsed.error.issues.map((i) => `${i.path.join('.') || 'query'}: ${i.message}`) });
      return;
    }
    const q = parsed.data;
    if (!visibleMetrics().includes(q.metric)) {
      res.status(403).json({ error: 'feature_disabled' });
      return;
    }
    const view = viewFor(req);
    if (!mayMeasure(view, q.metric)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }

    try {
      const now = Date.now();
      const to = Math.min(q.to ?? now, now);
      const from = Math.max(q.from ?? now - RANGE_MS[q.range ?? '1h'], now - retentionMs());
      if (to - from < MIN_WINDOW_MS) {
        res.status(400).json({ error: 'outside_retention', retentionDays: Math.floor(retentionMs() / 86_400_000) });
        return;
      }

      const wanted = q.host ? new Set(q.host) : null;
      const hosts = provider
        .getServers()
        .filter((s) => view.sees(s) && (!wanted || wanted.has(s.spec.id)))
        .slice(0, MAX_HOSTS)
        .map((s) => ({ id: s.spec.id, name: s.spec.name }));
      const base = { metrics: [q.metric], hostIds: hosts.map((h) => h.id), agg: q.agg };

      let current = await queryHistory({ ...base, from, to });
      let previous = null;
      if (q.compare === '1') {
        const windowBefore = () => {
          const { grid } = current;
          // Whole buckets, so both windows line up index by index
          const shift = Math.round((to - from) / grid.stepMs) * grid.stepMs;
          return queryHistory({ ...base, from: grid.from - shift, to: grid.to - shift, maxPoints: grid.count, minStep: grid.stepMs });
        };
        let before = await windowBefore();
        if (before.grid.stepMs > current.grid.stepMs) {
          // Older data is coarser: draw both windows at the coarser step
          current = await queryHistory({ ...base, from, to, minStep: before.grid.stepMs });
          before = await windowBefore();
        }
        if (before.grid.stepMs === current.grid.stepMs && before.grid.count === current.grid.count) {
          previous = { from: before.grid.from, to: before.grid.to, series: series(before, q.metric, hosts) };
        }
      }

      const { grid } = current;
      res.json({
        metric: q.metric,
        unit: METRICS[q.metric].unit,
        agg: q.agg,
        from: grid.from,
        to: grid.to,
        stepMs: grid.stepMs,
        source: current.source,
        degraded: current.degraded,
        series: series(current, q.metric, hosts),
        previous,
      });
    } catch (err) {
      next(err);
    }
  });

  /** What is usual for each host at that time of day, on the grid of a chart. */
  router.get('/usual', async (req: Request, res: Response, next) => {
    const parsed = usualSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_query', details: parsed.error.issues.map((i) => `${i.path.join('.') || 'query'}: ${i.message}`) });
      return;
    }
    const q = parsed.data;
    if (!visibleMetrics().includes(q.metric)) {
      res.status(403).json({ error: 'feature_disabled' });
      return;
    }
    const view = viewFor(req);
    if (!mayMeasure(view, q.metric)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    try {
      const wanted = new Set([...(q.band ? [q.band] : []), ...q.host]);
      const known = new Set(provider.getServers().filter(view.sees).map((s) => s.spec.id));
      const grid = { from: q.from, to: q.to, stepMs: q.stepMs, count: Math.ceil((q.to - q.from) / q.stepMs) };
      const hosts = [];
      for (const id of [...wanted].filter((h) => known.has(h)).slice(0, MAX_USUAL_HOSTS)) {
        const { low, high, periods } = await usualSeries(q.metric, id, grid, Date.now());
        hosts.push({ hostId: id, known: high.some((v) => v !== null), periods, ...(id === q.band && { low, high }) });
        await new Promise((resolve) => setImmediate(resolve));
      }
      res.json({ metric: q.metric, days: USUAL_DAYS, hosts });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

/** `GET /metrics`: Prometheus scrape endpoint, off unless a token is set. */
export function createPrometheusHandler(provider: MetricsProvider) {
  const digest = (value: string) => crypto.createHash('sha256').update(value).digest();

  return (req: Request, res: Response): void => {
    const token = config.metricsExportToken;
    if (!token) {
      res.status(404).json({ error: 'metrics_export_disabled', hint: 'Set METRICS_EXPORT_TOKEN to enable it' });
      return;
    }
    const given = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!crypto.timingSafeEqual(digest(given), digest(token))) {
      const limit = hit(`metrics-export:${req.ip ?? 'unknown'}`, 30);
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(limit.allowed ? 401 : 429).json({ error: limit.allowed ? 'unauthorized' : 'too_many_requests' });
      return;
    }
    const servers = provider.getServers().map((s) => ({ ...s, sensors: applySensorFlags(s.sensors ?? []) }));
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    // end(), not send(): Express would reorder the content type's parameters
    res.end(renderPrometheus(servers));
  };
}
