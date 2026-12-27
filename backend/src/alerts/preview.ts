import { compileLogQuery, parseLogQuery } from '../logs/query';
import { allStreams, Budget, countLines } from '../logs/store';
import { ROLLUP_MS } from '../metrics/grid';
import { querySqlite } from '../metrics/sqliteStore';
import { unusualPeriods, usualRange, USUAL_DAYS } from '../metrics/usual';
import { evaluate, type Reading, type World } from './evaluate';
import { covers, type HostRef, type Rule, type RuleInput } from './model';

/** What a rule would say now, and how often it would have spoken up lately. */

const MIN = 60_000;
const DAY_MS = 86_400_000;
const METRIC_DAYS = 7;
const LOG_BUDGET_MS = 2_000;
const MAX_PERIODS = 200;

export interface Period {
  host: string;
  hostName: string;
  from: number;
  to: number;
}

export interface Preview {
  now: Array<{ host: string; hostName: string; resource: string; state: Reading['state']; value: number | null; summary: string }>;
  /** Null when there is no history to look at, as for containers. */
  past: { since: number; periods: Period[]; complete: boolean } | null;
}

export async function preview(input: RuleInput, world: World): Promise<Preview> {
  const rule: Rule = { ...input, id: '', createdBy: '', createdAt: 0, updatedAt: 0 };
  const readings = await evaluate(rule, world);
  return {
    now: readings.map((r) => ({ host: r.host.key, hostName: r.host.name, resource: r.resource, state: r.state, value: r.value, summary: r.summary })),
    past: await pastPeriods(rule, world.hosts.filter((h) => covers(rule, h.key)), world),
  };
}

/** Runs of buckets that all pass, at least `need` long. */
function runs(host: HostRef, pass: (i: number) => boolean, count: number, need: number, at: (i: number) => number): Period[] {
  const out: Period[] = [];
  let start = -1;
  for (let i = 0; i <= count; i++) {
    if (i < count && pass(i)) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - start >= need) out.push({ host: host.key, hostName: host.name, from: at(start), to: at(i) });
      start = -1;
    }
  }
  return out;
}

async function pastPeriods({ condition: c }: Rule, hosts: HostRef[], world: World): Promise<Preview['past']> {
  const finish = (since: number, periods: Period[], complete = true): Preview['past'] => ({
    since, complete, periods: periods.sort((a, b) => b.from - a.from).slice(0, MAX_PERIODS),
  });
  const { now } = world;
  const breathe = () => new Promise((resolve) => setImmediate(resolve));

  // 5-minute averages, so shorter spells count as five minutes
  const to = Math.floor(now / ROLLUP_MS) * ROLLUP_MS;
  const need = Math.max(1, Math.ceil(('minutes' in c ? c.minutes : 5) / 5));
  const days = (n: number) => ({ from: to - n * DAY_MS, to, stepMs: ROLLUP_MS, count: (n * DAY_MS) / ROLLUP_MS });

  if (c.kind === 'metric' || (c.kind === 'absence' && c.subject === 'host')) {
    const grid = days(METRIC_DAYS);
    const metric = c.kind === 'metric' ? c.metric : 'up';
    const found = querySqlite({ metrics: [metric], hostIds: hosts.map((h) => h.id), grid, agg: 'avg' }).get(metric)!;
    const past = (v: number | null) => {
      if (c.kind === 'metric') return v !== null && (c.op === 'above' ? v > c.value : v < c.value);
      // No samples at all means this server was off, not the host
      return v === 0;
    };
    return finish(grid.from, hosts.flatMap((h) => {
      const values = found.get(h.id)!;
      return runs(h, (i) => past(values[i]), grid.count, need, (i) => grid.from + i * ROLLUP_MS);
    }));
  }

  if (c.kind === 'anomaly') {
    const grid = days(METRIC_DAYS + USUAL_DAYS);
    const since = to - METRIC_DAYS * DAY_MS;
    const periods: Period[] = [];
    for (const h of hosts) {
      const values = querySqlite({ metrics: [c.metric], hostIds: [h.id], grid, agg: 'avg' }).get(c.metric)!.get(h.id)!;
      const at = usualRange(c.metric, values, grid, c.sensitivity);
      periods.push(
        ...unusualPeriods(values, grid, at, since, now, c.minutes * MIN)
          .filter((p) => c.direction === 'both' || p.direction === c.direction)
          .map((p) => ({ host: h.key, hostName: h.name, from: p.from, to: p.to })),
      );
      await breathe();
    }
    return finish(since, periods);
  }

  if (c.kind === 'log' && c.op === 'atLeast') {
    // Counts per minute over the last day, then a window sliding over them
    const end = Math.floor(now / MIN) * MIN;
    const from = end - DAY_MS;
    const count = DAY_MS / MIN;
    const filter = compileLogQuery(parseLogQuery(c.query));
    const streams = allStreams();
    const matches = new Set([...streams.values()].filter((s) => filter.streamMisses(world.logFacts(s)).length === 0).map((s) => s.id));
    const byHost = new Map<string, Uint32Array>(hosts.map((h) => [h.key, new Uint32Array(count)]));
    const { complete } = await countLines(filter, world.logFacts, { fromUs: from * 1_000, toUs: end * 1_000, stepMs: MIN }, new Budget(LOG_BUDGET_MS), (rows) => {
      for (const { stream, bucket, level, n } of rows) {
        if (!matches.has(stream) || (filter.severities && !filter.severities.has(level))) continue;
        const counts = byHost.get(streams.get(stream)!.host);
        // Buckets are whole minutes since 1970
        const i = bucket - from / MIN;
        if (counts && i >= 0 && i < count) counts[i] += n;
      }
    });
    return finish(from, hosts.flatMap((h) => {
      const counts = byHost.get(h.key)!;
      const enough = new Uint8Array(count);
      let sum = 0;
      for (let i = 0; i < count; i++) {
        sum += counts[i] - (i >= c.minutes ? counts[i - c.minutes] : 0);
        enough[i] = sum >= c.count ? 1 : 0;
      }
      return runs(h, (i) => enough[i] === 1, count, 1, (i) => from + i * MIN);
    }), complete);
  }

  return null;
}
