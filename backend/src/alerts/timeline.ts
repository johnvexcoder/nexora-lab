import { getDb } from '../db/database';
import { listChannels } from './channels';
import type { AlertRow, IncidentRow } from './incidents';
import type { HostRef } from './model';

/** The story of an incident, put together from everything Nexora noted. */

/** What happened on a host shortly before it broke is part of the story. */
export const LEAD_MS = 5 * 60_000;

export interface TimelineEntry {
  ts: number;
  kind: string;
  actor?: string;
  text: string;
  severity?: string;
  host?: string;
  /** For messages: who got it, and who didn't. No names for people who may not see the channels. */
  channels?: Array<{ name: string | null; status: string; error: string | null }>;
}

const AGENT_TERMS: Record<string, string> = { cpu_high: 'CPU', memory_high: 'Memory', swap_high: 'Swap', cpu_temp: 'CPU temperature', max_temp: 'Highest temperature' };

/** Agents report levels as "cpu_high is 96.2% (high)". */
export function readable(message: string): string {
  const [, term, value, level] = /^(\w+) is (\S+) \((normal|elevated|high)\)$/.exec(message) ?? [];
  if (!term || !Object.hasOwn(AGENT_TERMS, term)) return message;
  return level === 'normal' ? `${AGENT_TERMS[term]} back to normal, ${value}` : `${AGENT_TERMS[term]} ${level}, ${value}`;
}

/**
 * Everything that happened, oldest first: the incident, its hosts, messages, notes.
 * Guests get neither notes, names nor what agents report.
 */
export function timelineOf(incident: IncidentRow, alerts: AlertRow[], hosts: Map<string, HostRef>, sees: { member: boolean; channels: boolean }): TimelineEntry[] {
  const db = getDb();
  const own = (db.prepare('SELECT ts, kind, actor, text FROM incident_events WHERE incident_id = ? ORDER BY ts, id').all(incident.id) as Array<{ ts: number; kind: string; actor: string; text: string }>)
    .filter((e) => sees.member || e.kind !== 'note')
    .map((e): TimelineEntry => ({ ...e, actor: e.actor ? (sees.member ? e.actor : 'somebody') : undefined }));

  const names = new Map(listChannels().map((c) => [c.id, c.name]));
  const sent = new Map<string, TimelineEntry>();
  for (const d of db.prepare('SELECT channel_id, event, status, error, created_at FROM alert_deliveries WHERE incident_id = ? ORDER BY id').all(incident.id) as Array<{ channel_id: string; event: string; status: string; error: string | null; created_at: number }>) {
    const key = `${d.event} ${d.created_at}`;
    const entry = sent.get(key) ?? { ts: d.created_at, kind: 'message', text: d.event, channels: [] };
    entry.channels!.push({ name: names.get(d.channel_id) ?? 'a removed channel', status: d.status, error: d.error });
    sent.set(key, entry);
  }
  if (!sees.channels) {
    for (const entry of sent.values()) entry.channels = [...new Set(entry.channels!.map((c) => c.status))].map((status) => ({ name: null, status, error: null }));
  }

  const keys = [...new Set(alerts.map((a) => a.host).filter(Boolean))];
  const window = [incident.opened_at - LEAD_MS, (incident.resolved_at ?? Date.now()) + LEAD_MS];
  const marks = (list: unknown[]) => list.map(() => '?').join(', ');
  const nameOf = (key: string) => hosts.get(key)?.name ?? alerts.find((a) => a.host === key)?.host_name ?? key;
  const events = keys.length === 0 || !sees.member ? [] : (db
    .prepare(
      `SELECT e.timestamp AS ts, e.severity, e.message, a.host_id FROM agent_events e JOIN agents a ON a.id = e.agent_id
       WHERE a.host_id IN (${marks(keys)}) AND e.timestamp BETWEEN ? AND ? ORDER BY e.timestamp LIMIT 100`,
    )
    .all(...keys, ...window) as Array<{ ts: number; severity: string; message: string; host_id: string }>)
    .map((e): TimelineEntry => ({ ts: e.ts, kind: 'event', text: readable(e.message), severity: e.severity, host: nameOf(e.host_id) }));

  // Containers that came and went are in the notification feed
  const ids = new Map(keys.flatMap((k) => [[`agent-${k}`, k], [hosts.get(k)?.id ?? k, k]]));
  const feed = ids.size === 0 ? [] : (db
    .prepare(
      `SELECT timestamp AS ts, severity, title, message, server_id FROM notifications
       WHERE server_id IN (${marks([...ids.keys()])}) AND incident_id IS NULL AND timestamp BETWEEN ? AND ? ORDER BY timestamp LIMIT 100`,
    )
    .all(...ids.keys(), ...window) as Array<{ ts: number; severity: string; title: string; message: string; server_id: string }>)
    .map((n): TimelineEntry => ({ ts: n.ts, kind: 'event', text: `${n.title}: ${n.message.split('\n')[0]}`, severity: n.severity, host: nameOf(ids.get(n.server_id)!) }));

  return [...own, ...sent.values(), ...events, ...feed].sort((a, b) => a.ts - b.ts);
}
