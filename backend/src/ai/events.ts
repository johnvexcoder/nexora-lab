import { simulated } from '../alerts/store';
import { readable } from '../alerts/timeline';
import { getDb } from '../db/database';
import type { Hosts } from '../operate/hosts';

/** Everything Nexora noted in a stretch of time, whatever noted it. "What changed?" is answered from here. */

export interface LabEvent {
  ts: number;
  kind: 'action' | 'runbook' | 'alert' | 'recovery' | 'restart' | 'agent' | 'notice';
  /** Key of the host, or null for something about several or none. */
  host: string | null;
  text: string;
  /** Somebody or something changed this on purpose. */
  change: boolean;
}

const MAX_PER_SOURCE = 300;
const DAY_MS = 86_400_000;

/** Oldest first. `keys` narrows it to some hosts. */
export function eventsBetween(hosts: Hosts, o: { from: number; to: number; keys?: string[] }): LabEvent[] {
  const db = getDb();
  const wanted = o.keys && new Set(o.keys);
  const byId = new Map(hosts.all().flatMap((h) => [[h.id, h.key], [h.key, h.key], [`agent-${h.key}`, h.key]]));
  const events: LabEvent[] = [];
  const add = (e: LabEvent) => {
    if (e.ts >= o.from && e.ts <= o.to && (!wanted || (e.host !== null && wanted.has(e.host)))) events.push(e);
  };

  const operations = db
    .prepare(`SELECT host, host_name, label, status, message, by, run_id, created_at FROM operations WHERE created_at BETWEEN ? AND ? AND simulated = ? AND action <> 'updates.check' ORDER BY created_at DESC LIMIT ${MAX_PER_SOURCE}`)
    .all(o.from, o.to, simulated()) as Array<{ host: string; host_name: string; label: string; status: string; message: string; by: string; run_id: number | null; created_at: number }>;
  for (const r of operations) {
    const how = { ok: 'done', running: 'still running', unknown: 'nobody knows how it went' }[r.status] ?? `failed: ${r.message.slice(0, 200)}`;
    add({ ts: r.created_at, kind: 'action', host: r.host, change: true, text: `${r.label} on ${r.host_name} by ${r.by}${r.run_id === null ? '' : ` (run #${r.run_id})`}: ${how}` });
  }

  const runs = db
    .prepare(`SELECT id, name, cause, status, by, created_at, state FROM runs WHERE created_at BETWEEN ? AND ? AND simulated = ? ORDER BY id DESC LIMIT ${MAX_PER_SOURCE}`)
    .all(o.from, o.to, simulated()) as Array<{ id: number; name: string; cause: string; status: string; by: string; created_at: number; state: string }>;
  for (const r of runs) {
    const lanes = (JSON.parse(r.state) as { stages: Array<Array<{ host: string; name: string }>> }).stages.flat();
    const text = `Runbook "${r.name}" (run #${r.id}) started by ${r.cause === 'manual' || r.cause === 'rollout' ? r.by : r.cause} on ${lanes.map((l) => l.name).join(', ')}: ${r.status}`;
    if (wanted) for (const l of lanes.filter((x) => wanted.has(x.host))) add({ ts: r.created_at, kind: 'runbook', host: l.host, text, change: true });
    else add({ ts: r.created_at, kind: 'runbook', host: null, text, change: true });
  }

  const alerts = db
    .prepare(`SELECT rule_name, host, host_name, resource, severity, summary, fired_at, resolved_at, incident_id FROM alerts WHERE (fired_at BETWEEN ? AND ? OR resolved_at BETWEEN ? AND ?) AND simulated = ? ORDER BY fired_at DESC LIMIT ${MAX_PER_SOURCE}`)
    .all(o.from, o.to, o.from, o.to, simulated()) as Array<{ rule_name: string; host: string; host_name: string; resource: string; severity: string; summary: string; fired_at: number; resolved_at: number | null; incident_id: number | null }>;
  for (const a of alerts) {
    const what = `${a.rule_name}: ${a.resource ? `${a.resource} on ` : ''}${a.host_name}`;
    const where = a.incident_id === null ? '' : ` (incident #${a.incident_id})`;
    add({ ts: a.fired_at, kind: 'alert', host: a.host || null, change: false, text: `${a.severity} alert, ${what}, ${a.summary}${where}` });
    if (a.resolved_at !== null) add({ ts: a.resolved_at, kind: 'recovery', host: a.host || null, change: false, text: `Over: ${what}${where}` });
  }

  const reported = db
    .prepare(`SELECT e.timestamp AS ts, e.severity, e.message, a.host_id FROM agent_events e JOIN agents a ON a.id = e.agent_id WHERE e.timestamp BETWEEN ? AND ? ORDER BY e.timestamp DESC LIMIT ${MAX_PER_SOURCE}`)
    .all(o.from, o.to) as Array<{ ts: number; severity: string; message: string; host_id: string }>;
  for (const e of reported) add({ ts: e.ts, kind: 'agent', host: e.host_id, text: readable(e.message), change: false });

  const notices = db
    .prepare(`SELECT timestamp AS ts, title, message, server_id FROM notifications WHERE incident_id IS NULL AND timestamp BETWEEN ? AND ? ORDER BY timestamp DESC LIMIT ${MAX_PER_SOURCE}`)
    .all(o.from, o.to) as Array<{ ts: number; title: string; message: string; server_id: string | null }>;
  for (const n of notices) add({ ts: n.ts, kind: 'notice', host: byId.get(n.server_id ?? '') ?? null, text: `${n.title}: ${n.message.split('\n')[0]}`, change: false });

  for (const h of hosts.all()) {
    if (wanted && !wanted.has(h.key)) continue;
    for (const ts of restartsOf(h.id, o.from, o.to)) add({ ts, kind: 'restart', host: h.key, text: `${h.name} started up`, change: true });
    // The raw history is short; the uptime of a host that is up tells the last start whenever it was
    const booted = h.online && h.server.uptimeSeconds > 0 ? h.server.lastSeen - h.server.uptimeSeconds * 1_000 : null;
    if (booted !== null && booted < Date.now() - DAY_MS) add({ ts: booted, kind: 'restart', host: h.key, text: `${h.name} started up`, change: true });
  }
  return events.sort((a, b) => a.ts - b.ts);
}

/** When a host came up: its uptime began again. */
function restartsOf(id: string, from: number, to: number): number[] {
  const rows = getDb()
    .prepare(
      `SELECT ts, uptime_seconds AS up FROM (
         SELECT ts, uptime_seconds, LAG(uptime_seconds) OVER (ORDER BY ts) AS before FROM metrics WHERE server_id = ? AND ts BETWEEN ? AND ? AND uptime_seconds > 0 AND simulated = ?
       ) WHERE uptime_seconds + 60 < before LIMIT 20`,
    )
    .all(id, from, to, simulated()) as Array<{ ts: number; up: number }>;
  return rows.map((r) => r.ts - r.up * 1_000);
}
