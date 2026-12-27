import { alertsOf, firingAlerts, getIncident, type AlertRow, type IncidentRow } from '../alerts/incidents';
import { getRule, simulated } from '../alerts/store';
import { getDb } from '../db/database';
import { compileLogQuery, parseLogQuery } from '../logs/query';
import { Directory, search } from '../logs/service';
import { METRICS } from '../metrics/catalog';
import { queryHistory } from '../metrics/history';
import { Hosts } from '../operate/hosts';
import type { MetricsProvider } from '../providers/types';
import { fmtDuration } from '../services/time';
import { eventsBetween } from './events';
import { redact } from './redact';

/**
 * What a look at the surroundings of an incident tells, without any AI: what
 * was changed before it, what it depends on, whether it comes back, and what
 * the readings and the log did. Every hint names what it is based on.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface Hint {
  kind: 'depends' | 'together' | 'change' | 'repeats' | 'trend' | 'load' | 'log';
  /** `likely`: look here first. `maybe`: worth a look. `note`: good to know. */
  weight: 'likely' | 'maybe' | 'note';
  text: string;
  /** When it happened, if it is about a moment. */
  at?: number;
  /** Dashboard id of the host it is about. */
  host?: string;
}

const ORDER = { likely: 0, maybe: 1, note: 2 };
const span = (ms: number) => fmtDuration(0, Math.max(0, ms));
const names = (list: string[]) => (list.length <= 3 ? list.join(' and ').replace(/ and (?=.* and )/g, ', ') : `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`);

export async function hintsFor(provider: MetricsProvider, incident: IncidentRow, o: { logs: boolean }): Promise<Hint[]> {
  const hosts = new Hosts(provider);
  const alerts = alertsOf(incident.id).filter((a) => a.host !== '');
  const began = Math.min(incident.opened_at, ...alerts.map((a) => a.started_at));
  const keys = [...new Set(alerts.map((a) => a.host))];
  const hints: Hint[] = [
    ...dependsOn(hosts, alerts, keys),
    ...changes(hosts, keys, began),
    ...repeats(alerts),
    ...(await readings(hosts, alerts, began)),
    ...(o.logs ? await logs(provider, hosts, keys, began) : []),
  ];
  return hints.sort((a, b) => ORDER[a.weight] - ORDER[b.weight]).slice(0, 8);
}

function dependsOn(hosts: Hosts, alerts: AlertRow[], keys: string[]): Hint[] {
  const hints: Hint[] = [];
  const parentOf = (key: string) => {
    const id = hosts.get(key)?.server.spec.parentId;
    return id ? hosts.get(id) : undefined;
  };
  const firing = firingAlerts();
  const shared = new Map<string, string[]>();
  for (const key of keys) {
    const parent = parentOf(key);
    if (parent) shared.set(parent.key, [...(shared.get(parent.key) ?? []), key]);
  }
  for (const [key, guests] of shared) {
    const parent = hosts.get(key)!;
    const own = [...alerts, ...firing].find((a) => a.host === key);
    const who = names(guests.map((g) => hosts.get(g)?.name ?? g));
    if (own || !parent.online) hints.push({ kind: 'depends', weight: 'likely', host: parent.id, text: `${who} ${guests.length > 1 ? 'run' : 'runs'} on ${parent.name}, which ${parent.online ? `has trouble of its own (${own!.summary})` : 'is offline'}. Look there first.` });
    else if (guests.length > 1) hints.push({ kind: 'together', weight: 'likely', host: parent.id, text: `${who} all run on ${parent.name}. What they share is there.` });
  }
  if (keys.length >= 3 && ![...shared.values()].some((g) => g.length > keys.length / 2)) hints.push({ kind: 'together', weight: 'maybe', text: `${keys.length} hosts had trouble at the same time and don't share a machine. The network or the power is a more likely cause than the hosts.` });
  return hints;
}

function changes(hosts: Hosts, keys: string[], began: number): Hint[] {
  const near = new Set(keys);
  for (const k of keys) {
    const parent = hosts.get(k)?.server.spec.parentId;
    if (parent) near.add(hosts.get(parent)?.key ?? parent);
  }
  if (near.size === 0) return [];
  return eventsBetween(hosts, { from: began - 6 * HOUR, to: began, keys: [...near] })
    .filter((e) => e.change)
    .slice(-3)
    .reverse()
    .map((e): Hint => ({ kind: 'change', weight: began - e.ts <= 30 * MIN ? 'likely' : 'maybe', at: e.ts, host: hosts.get(e.host ?? '')?.id, text: `${span(began - e.ts)} before: ${e.text}` }));
}

function repeats(alerts: AlertRow[]): Hint[] {
  const past = getDb().prepare('SELECT fired_at FROM alerts WHERE rule_id = ? AND host = ? AND resource = ? AND fired_at < ? AND fired_at > ? AND simulated = ? ORDER BY fired_at');
  return alerts.slice(0, 4).flatMap((a): Hint[] => {
    const times = [...(past.all(a.rule_id, a.host, a.resource, a.fired_at, a.fired_at - 30 * DAY, simulated()) as Array<{ fired_at: number }>).map((r) => r.fired_at), a.fired_at];
    if (times.length < 2) return [];
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    const mean = gaps.reduce((x, y) => x + y, 0) / gaps.length;
    const even = gaps.length >= 2 && mean > 10 * MIN && gaps.every((g) => Math.abs(g - mean) < mean * 0.2);
    const what = `${a.rule_name} on ${a.host_name}`;
    if (even) return [{ kind: 'repeats', weight: 'likely', text: `${what} comes back about every ${span(Math.round(mean / MIN) * MIN)}, ${times.length} times so far. That points to something on a schedule, or something that fills up at the same pace, such as memory.` }];
    return [{ kind: 'repeats', weight: 'note', at: times.at(-2), text: `${what} fired ${times.length} times in 30 days, the last time ${span(a.fired_at - times.at(-2)!)} before this.` }];
  });
}

async function readings(hosts: Hosts, alerts: AlertRow[], began: number): Promise<Hint[]> {
  const hints: Hint[] = [];
  for (const a of alerts.slice(0, 4)) {
    const condition = getRule(a.rule_id)?.condition;
    const host = hosts.get(a.host);
    if (!host || !condition || !('metric' in condition)) continue;
    const average = async (metric: 'cpu' | 'disk', from: number, to: number) => {
      const { values, grid } = await queryHistory({ metrics: [metric], hostIds: [host.id], from, to, maxPoints: 200 });
      return (values.get(metric)?.get(host.id) ?? []).flatMap((v, i) => (v === null ? [] : [{ v, ts: grid.from + i * grid.stepMs }]));
    };
    if (condition.metric === 'disk') {
      const points = await average('disk', began - 7 * DAY, began);
      const slope = slopePerDay(points);
      if (slope === null) continue;
      const [first, last] = [points[0], points.at(-1)!];
      const jump = biggestJump(points);
      if (jump && jump.by > 5) hints.push({ kind: 'trend', weight: 'likely', at: jump.ts, host: host.id, text: `Storage on ${host.name} jumped by ${jump.by.toFixed(0)} points within ${span(jump.ms)}. Something wrote a lot at once.` });
      else if (slope > 0.2) hints.push({ kind: 'trend', weight: 'likely', host: host.id, text: `Storage on ${host.name} grew steadily from ${first.v.toFixed(0)}% to ${last.v.toFixed(0)}% in ${span(last.ts - first.ts)}, about ${slope.toFixed(1)} points a day. At that rate it is full in ${Math.max(1, Math.round((100 - last.v) / slope))} days.` });
    }
    if (condition.metric === 'temp') {
      const cpu = await average('cpu', began - 30 * MIN, began + 15 * MIN);
      if (cpu.length === 0) continue;
      const mean = cpu.reduce((s, p) => s + p.v, 0) / cpu.length;
      hints.push(
        mean >= 50
          ? { kind: 'load', weight: 'likely', host: host.id, text: `${METRICS.cpu.label} on ${host.name} was at ${mean.toFixed(0)}% around then, so load explains the heat.` }
          : { kind: 'load', weight: 'maybe', host: host.id, text: `${METRICS.cpu.label} on ${host.name} was only at ${mean.toFixed(0)}% around then. That speaks for the cooling (fans, dust, room temperature) rather than load.` },
      );
    }
  }
  return hints;
}

type Point = { v: number; ts: number };

/** Straight line through the points, in units per day. Null when there is too little to tell. */
export function slopePerDay(points: Point[]): number | null {
  if (points.length < 6 || points.at(-1)!.ts - points[0].ts < 12 * HOUR) return null;
  const x = points.map((p) => (p.ts - points[0].ts) / DAY);
  const mx = x.reduce((a, b) => a + b, 0) / x.length;
  const my = points.reduce((a, p) => a + p.v, 0) / points.length;
  const over = x.reduce((a, xi) => a + (xi - mx) ** 2, 0);
  return over === 0 ? null : points.reduce((a, p, i) => a + (x[i] - mx) * (p.v - my), 0) / over;
}

/** The most it rose between neighbours, when that was most of the rise. */
function biggestJump(points: Point[]): { by: number; ts: number; ms: number } | null {
  let best = { by: 0, ts: 0, ms: 0 };
  for (let i = 1; i < points.length; i++) if (points[i].v - points[i - 1].v > best.by) best = { by: points[i].v - points[i - 1].v, ts: points[i - 1].ts, ms: points[i].ts - points[i - 1].ts };
  return best.by > (points.at(-1)!.v - points[0].v) * 0.6 ? best : null;
}

/** The error that stands out right before, without numbers and ids that differ from line to line. */
async function logs(provider: MetricsProvider, hosts: Hosts, keys: string[], began: number): Promise<Hint[]> {
  const dir = new Directory(provider);
  const hints: Hint[] = [];
  for (const key of keys.slice(0, 3)) {
    const host = hosts.get(key);
    if (!host) continue;
    const filter = compileLogQuery(parseLogQuery(`host:"${host.name.replace(/"/g, '')}" level:error,critical`));
    const { lines } = await search(filter, dir.facts, { fromUs: (began - 10 * MIN) * 1_000, toUs: (began + 2 * MIN) * 1_000, limit: 200 });
    if (lines.length === 0) continue;
    const groups = new Map<string, { n: number; text: string; from: string; at: number }>();
    for (const l of dir.lines(lines)) {
      const from = l.container || l.unit || l.source;
      const id = `${from} ${l.message.replace(/\d+|0x[\da-f]+|\b[\da-f]{8,}\b/gi, '#').slice(0, 120)}`;
      const g = groups.get(id) ?? { n: 0, text: l.message, from, at: l.ts };
      groups.set(id, { ...g, n: g.n + 1, at: Math.min(g.at, l.ts) });
    }
    const [top] = [...groups.values()].sort((a, b) => b.n - a.n);
    const text = redact(top.text).replace(/\s+/g, ' ');
    hints.push({ kind: 'log', weight: top.n >= 5 ? 'likely' : 'maybe', at: top.at, host: host.id, text: `${top.from} on ${host.name} logged ${top.n === 1 ? 'an error' : `${top.n} errors`} right before or as it began: "${text.length > 160 ? `${text.slice(0, 159)}…` : text}"` });
  }
  return hints;
}

export interface Summary {
  text: string;
  model: string;
  createdAt: number;
  /** The incident has moved on since. */
  stale: boolean;
}

/** What an incident looks like, for noticing that a summary is of yesterday. */
export const stateOf = (i: IncidentRow): string => `${i.status === 'resolved' ? 'over' : 'open'}:${alertsOf(i.id).length}`;

/** One that was written with the logs at hand may quote them, so it is only for people who may read those. */
export function summaryOf(incidentId: number, may: { logs: boolean }): Summary | null {
  const row = getDb().prepare('SELECT * FROM incident_summaries WHERE incident_id = ?').get(incidentId) as { text: string; model: string; state: string; from_logs: number; created_at: number } | undefined;
  if (row?.from_logs === 1 && !may.logs) return null;
  const incident = row && getIncident(incidentId);
  return row && incident ? { text: row.text, model: row.model, createdAt: row.created_at, stale: row.state !== stateOf(incident) } : null;
}

export function saveSummary(incident: IncidentRow, text: string, model: string, fromLogs: boolean, now = Date.now()): void {
  getDb().prepare('INSERT OR REPLACE INTO incident_summaries (incident_id, text, model, state, from_logs, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(incident.id, text, model, stateOf(incident), fromLogs ? 1 : 0, now);
}
