import { getDb } from '../db/database';
import { compileLogQuery, parseLogQuery } from '../logs/query';
import { Budget, allStreams, countLines, type FactsOf } from '../logs/store';
import { METRICS } from '../metrics/catalog';
import { ROLLUP_MS } from '../metrics/grid';
import { samplingMs } from '../metrics/history';
import { querySqlite } from '../metrics/sqliteStore';
import { usualNow } from '../metrics/usual';
import { containerMatcher, covers, formatMinutes, formatValue, type ConditionOf, type HostRef, type Rule } from './model';

/** Answers, for every host a rule covers: is it firing right now? */

const MIN = 60_000;
/** Time one rule may spend counting log lines per check. */
const LOG_BUDGET_MS = 1_500;

export interface Reading {
  host: Pick<HostRef, 'key' | 'name'>;
  /** Container name, or empty. */
  resource: string;
  /**
   * `firing` and `clear` say so for certain. `hold` is neither, so whatever was
   * true stays true. `gone` means there is nothing left to judge.
   */
  state: 'firing' | 'clear' | 'hold' | 'gone';
  value: number | null;
  summary: string;
  /** When the problem began, as far as the rule can tell. */
  since: number;
}

/** What a rule needs to know beyond the samples in the database. */
export interface World {
  now: number;
  /** When this process began to watch. It can't blame hosts for its own absence. */
  watchingSince: number;
  hosts: HostRef[];
  lastSeen(hostKey: string): number | undefined;
  /** The names a log query's `host:` accepts, per stream. */
  logFacts: FactsOf;
}

export async function evaluate(rule: Rule, world: World): Promise<Reading[]> {
  const hosts = world.hosts.filter((h) => covers(rule, h.key));
  const { condition } = rule;
  switch (condition.kind) {
    case 'metric':
      return thresholds(condition, hosts, world);
    case 'absence':
      return { host: silentHosts, container: stoppedContainers, health: unhealthyContainers }[condition.subject](condition, hosts, world);
    case 'log':
      return logCounts(condition, hosts, rule.hosts.length > 0 && !rule.except, world);
    case 'anomaly':
      return anomalies(condition, hosts, world);
  }
}

/* ── Thresholds ─────────────────────────────────────────────────────── */

/**
 * Every one-minute average over the whole time has to be past the limit, and
 * all of the last few minutes have to be back within it to end it.
 */
function thresholds(c: ConditionOf<'metric'>, hosts: HostRef[], { now }: World): Reading[] {
  const step = Math.max(1, Math.ceil(samplingMs() / MIN)) * MIN;
  const count = Math.max(1, Math.ceil((c.minutes * MIN) / step));
  const grid = { from: now - count * step, to: now, stepMs: step, count };
  const found = querySqlite({ metrics: [c.metric], hostIds: hosts.map((h) => h.id), grid, agg: 'avg' }).get(c.metric)!;
  const label = METRICS[c.metric].label;
  const summary = `${label} ${c.op} ${formatValue(c.metric, c.value)} for ${formatMinutes(c.minutes)}`;

  return hosts.map((host) => {
    const values = found.get(host.id)!;
    const past = (v: number) => (c.op === 'above' ? v > c.value : v < c.value);
    const known = values.filter((v): v is number => v !== null);
    const recent = values.slice(-Math.min(count, 5)).filter((v): v is number => v !== null);
    const fresh = values.slice(-2).some((v) => v !== null);
    const base = { host, resource: '', value: known.at(-1) ?? null, summary, since: grid.from };
    if (known.length === 0) return { ...base, state: 'gone' as const };
    if (fresh && known.length >= count * 0.6 && known.every(past)) return { ...base, state: 'firing' as const };
    if (fresh && recent.every((v) => !past(v))) return { ...base, state: 'clear' as const };
    return { ...base, state: 'hold' as const };
  });
}

/* ── Absence ────────────────────────────────────────────────────────── */

function silentHosts(c: ConditionOf<'absence'>, hosts: HostRef[], { now, watchingSince, lastSeen }: World): Reading[] {
  return hosts.map((host) => {
    const seen = lastSeen(host.key);
    const base = { host, resource: '', value: null, summary: `No contact for ${formatMinutes(c.minutes)}`, since: seen ?? now };
    // Never seen up: nothing went missing
    if (seen === undefined) return { ...base, state: 'hold' as const };
    if (host.online || now - seen < c.minutes * MIN) return { ...base, state: 'clear' as const };
    return { ...base, state: now - Math.max(seen, watchingSince) >= c.minutes * MIN ? ('firing' as const) : ('hold' as const) };
  });
}

function stoppedContainers(c: ConditionOf<'absence'>, hosts: HostRef[], { now }: World): Reading[] {
  const wanted = containerMatcher(c.containers);
  const stopped = getDb().prepare('SELECT name, stopped_at FROM alert_containers WHERE host = ?');
  return hosts.flatMap((host) => {
    // With its host down, whether a container runs is anyone's guess
    if (!host.online || host.containers.length === 0) {
      return (stopped.all(host.key) as Array<{ name: string }>).filter((r) => wanted(r.name)).map((r) => ({ host, resource: r.name, state: 'hold' as const, value: null, summary: '', since: now }));
    }
    return (stopped.all(host.key) as Array<{ name: string; stopped_at: number | null }>)
      .filter((r) => wanted(r.name))
      .map((r) => ({
        host,
        resource: r.name,
        state: r.stopped_at === null ? ('clear' as const) : now - r.stopped_at >= c.minutes * MIN ? ('firing' as const) : ('hold' as const),
        value: null,
        summary: `Not running for ${formatMinutes(c.minutes)}`,
        since: r.stopped_at ?? now,
      }));
  });
}

/** When each container began to fail its health check. Starts over with this process. */
const unhealthySince = new Map<string, number>();

function unhealthyContainers(c: ConditionOf<'absence'>, hosts: HostRef[], { now }: World): Reading[] {
  const wanted = containerMatcher(c.containers);
  return hosts.flatMap((host) =>
    host.containers
      .filter((x) => wanted(x.name) && x.health && x.health !== 'none')
      .map((x) => {
        const since = unhealthySince.get(`${host.key}\n${x.name}`);
        const state = !host.online ? 'hold' : since === undefined ? 'clear' : now - since >= c.minutes * MIN ? 'firing' : 'hold';
        return { host, resource: x.name, state: state as Reading['state'], value: null, summary: `Unhealthy for ${formatMinutes(c.minutes)}`, since: since ?? now };
      }),
  );
}

/**
 * Remember which containers ran, to tell one that stopped from one that never
 * did. One that was removed is forgotten.
 */
export function noteContainers(hosts: HostRef[], now: number): void {
  const db = getDb();
  const known = db.prepare('SELECT name, stopped_at FROM alert_containers WHERE host = ?');
  const put = db.prepare('INSERT INTO alert_containers (host, name, stopped_at) VALUES (?, ?, ?) ON CONFLICT (host, name) DO UPDATE SET stopped_at = excluded.stopped_at');
  const drop = db.prepare('DELETE FROM alert_containers WHERE host = ? AND name = ?');
  db.transaction(() => {
    for (const host of hosts) {
      if (!host.online || host.containers.length === 0) continue;
      for (const { name, running, health } of host.containers) {
        const key = `${host.key}\n${name}`;
        if (!running || health !== 'unhealthy') unhealthySince.delete(key);
        else if (!unhealthySince.has(key)) unhealthySince.set(key, now);
      }
      const before = new Map((known.all(host.key) as Array<{ name: string; stopped_at: number | null }>).map((r) => [r.name, r.stopped_at]));
      for (const { name, running } of host.containers) {
        const stoppedAt = before.get(name);
        if (running && stoppedAt !== null) put.run(host.key, name, null);
        else if (!running && stoppedAt === null) put.run(host.key, name, now);
        before.delete(name);
      }
      for (const name of before.keys()) drop.run(host.key, name);
    }
  })();
}

/* ── Logs ───────────────────────────────────────────────────────────── */

async function logCounts(c: ConditionOf<'log'>, hosts: HostRef[], chosen: boolean, { now, watchingSince, logFacts }: World): Promise<Reading[]> {
  const filter = compileLogQuery(parseLogQuery(c.query));
  const streams = allStreams();
  const matches = new Set([...streams.values()].filter((s) => filter.streamMisses(logFacts(s)).length === 0).map((s) => s.id));
  const counts = new Map<string, number>();
  const window = c.minutes * MIN;
  // Whole-minute steps are answered from counts per minute: quick, and close
  // enough for a long window. Any other step looks at the lines themselves
  const stepMs = c.minutes >= 60 ? MIN : MIN - 1_000;
  const { complete } = await countLines(filter, logFacts, { fromUs: (now - window) * 1_000, toUs: now * 1_000, stepMs }, new Budget(LOG_BUDGET_MS), (rows) => {
    for (const { stream, level, n } of rows) {
      if (!matches.has(stream) || (filter.severities && !filter.severities.has(level))) continue;
      const host = streams.get(stream)!.host;
      counts.set(host, (counts.get(host) ?? 0) + n);
    }
  });

  const lines = (n: number) => `${n.toLocaleString('en-US')} matching line${n === 1 ? '' : 's'}`;
  if (c.op === 'atLeast') {
    return hosts.map((host) => {
      const n = counts.get(host.key) ?? 0;
      return {
        host, resource: '', value: n, since: now - window,
        summary: `At least ${lines(c.count)} in ${formatMinutes(c.minutes)}`,
        state: n >= c.count ? ('firing' as const) : complete ? ('clear' as const) : ('hold' as const),
      };
    });
  }

  // Too few lines: over the chosen hosts one by one, or over all of them together
  const judge = (host: Reading['host'], n: number, up: boolean): Reading => ({
    host, resource: '', value: n, since: now - window,
    summary: c.count === 1 ? `No matching line in ${formatMinutes(c.minutes)}` : `Fewer than ${lines(c.count)} in ${formatMinutes(c.minutes)}`,
    // Agents catch up after an outage of this server, so give them a moment
    state: n >= c.count ? 'clear' : up && complete && now - watchingSince >= window + 2 * MIN ? 'firing' : 'hold',
  });
  if (chosen) return hosts.map((h) => judge(h, counts.get(h.key) ?? 0, h.online));
  return [judge({ key: '', name: 'All hosts' }, hosts.reduce((sum, h) => sum + (counts.get(h.key) ?? 0), 0), true)];
}

/* ── Anomalies ──────────────────────────────────────────────────────── */

/** On whole 5-minute averages, so a chart's unusual periods and the rule agree. */
async function anomalies(c: ConditionOf<'anomaly'>, hosts: HostRef[], { now }: World): Promise<Reading[]> {
  const count = c.minutes / 5;
  const to = Math.floor(now / ROLLUP_MS) * ROLLUP_MS;
  const grid = { from: to - count * ROLLUP_MS, to, stepMs: ROLLUP_MS, count };
  const found = querySqlite({ metrics: [c.metric], hostIds: hosts.map((h) => h.id), grid, agg: 'avg' }).get(c.metric)!;
  const label = METRICS[c.metric].label;

  const readings: Reading[] = [];
  for (const host of hosts) {
    const values = found.get(host.id)!;
    const last = values.filter((v) => v !== null).at(-1) ?? null;
    const base = { host, resource: '', value: last, summary: '', since: grid.from };
    if (last === null) {
      readings.push({ ...base, state: 'gone' });
      continue;
    }
    const at = await usualNow(c.metric, host.id, c.sensitivity, now);
    await new Promise((resolve) => setImmediate(resolve));
    const sides = values.map((v, i) => {
      const usual = at(grid.from + (i + 0.5) * ROLLUP_MS);
      if (v === null || !usual) return null;
      return v > usual.high ? 'above' : v < usual.low ? 'below' : 'usual';
    });
    const usual = at(to - ROLLUP_MS / 2);
    // A few days of history first
    if (!usual) {
      readings.push({ ...base, state: 'hold' });
      continue;
    }
    const side = sides[0];
    const counts = side === 'above' || side === 'below' ? c.direction === 'both' || c.direction === side : false;
    if (counts && sides.every((s) => s === side)) {
      const range = `${formatValue(c.metric, Math.round(usual.low))} to ${formatValue(c.metric, Math.round(usual.high))}`;
      readings.push({ ...base, state: 'firing', summary: `${label} ${side} its usual ${range} for ${formatMinutes(c.minutes)}` });
    } else {
      const over = sides.slice(-2).every((s) => s === 'usual' || (s !== null && c.direction !== 'both' && s !== c.direction));
      readings.push({ ...base, state: over ? 'clear' : 'hold' });
    }
  }
  return readings;
}
