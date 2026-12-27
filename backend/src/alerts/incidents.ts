import { getDb } from '../db/database';
import { alertsChanged } from './changes';
import type { Reading } from './evaluate';
import { severityRank, type AlertSeverity, type Rule } from './model';
import { simulated } from './store';

/**
 * Alerts and the incidents they belong to. Things that break together are one
 * incident, so one power cut is one message and not twenty.
 */

const MIN = 60_000;
/** Alerts this close together belong together, if they share a host or a rule. */
const GROUP_MS = 10 * MIN;
/** The same alert back this soon continues the old incident. */
const REOPEN_MS = 10 * MIN;
/** Wait before the first message: trouble rarely comes as one alert. */
export const SETTLE_MS = 30_000;
/** Between two messages about the same incident, unless it gets worse. */
const QUIET_MS = 5 * MIN;
const KEEP_MS = 90 * 86_400_000;

export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';

export interface AlertRow {
  id: number;
  rule_id: string;
  rule_name: string;
  host: string;
  host_name: string;
  resource: string;
  severity: AlertSeverity;
  summary: string;
  value: number | null;
  started_at: number;
  fired_at: number;
  resolved_at: number | null;
  resolution: string | null;
  muted: number;
  incident_id: number | null;
}

export interface IncidentRow {
  id: number;
  title: string;
  severity: AlertSeverity;
  status: IncidentStatus;
  opened_at: number;
  last_alert_at: number;
  acknowledged_at: number | null;
  acknowledged_by: string | null;
  resolved_at: number | null;
  resolved_by: string | null;
  notify_at: number | null;
  notified_at: number | null;
  notified_severity: AlertSeverity | null;
}

export type EventKind = 'opened' | 'alert' | 'cleared' | 'reopened' | 'acknowledged' | 'unacknowledged' | 'note' | 'resolved' | 'closed' | 'run';

export function addEvent(incidentId: number, kind: EventKind, now: number, text = '', actor = ''): void {
  getDb().prepare('INSERT INTO incident_events (incident_id, ts, kind, actor, text) VALUES (?, ?, ?, ?, ?)').run(incidentId, now, kind, actor, text);
  alertsChanged();
}

/** "postgres on docker03", or the host alone. */
export function placeOf(a: Pick<AlertRow, 'host_name' | 'resource'>): string {
  return a.resource ? `${a.resource} on ${a.host_name}` : a.host_name;
}

/* ── Reading ────────────────────────────────────────────────────────── */

export function getIncident(id: number): IncidentRow | null {
  return (getDb().prepare('SELECT * FROM incidents WHERE id = ? AND simulated = ?').get(id, simulated()) as IncidentRow | undefined) ?? null;
}

/** Worst first, then in the order they fired. */
export function alertsOf(incidentId: number): AlertRow[] {
  const rows = getDb().prepare('SELECT * FROM alerts WHERE incident_id = ? ORDER BY fired_at, id').all(incidentId) as AlertRow[];
  return rows.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
}

export function firingAlerts(): AlertRow[] {
  return getDb().prepare('SELECT * FROM alerts WHERE resolved_at IS NULL AND simulated = ? ORDER BY fired_at DESC').all(simulated()) as AlertRow[];
}

/* ── From readings to alerts ────────────────────────────────────────── */

export type MuteCheck = (ruleId: string, hostKey: string) => boolean;

/** Take over what a rule found. Alerts it had no reading for are left alone. */
export function applyReadings(rule: Rule, readings: Reading[], muted: MuteCheck, now: number): void {
  const db = getDb();
  db.transaction(() => {
    const firing = new Map(
      (db.prepare('SELECT * FROM alerts WHERE rule_id = ? AND resolved_at IS NULL').all(rule.id) as AlertRow[]).map((a) => [`${a.host}\n${a.resource}`, a]),
    );
    for (const r of readings) {
      const alert = firing.get(`${r.host.key}\n${r.resource}`);
      if (r.state === 'firing' && !alert) {
        fire(rule, r, muted(rule.id, r.host.key), now);
      } else if (r.state === 'firing' && alert) {
        db.prepare('UPDATE alerts SET value = ?, summary = ?, host_name = ? WHERE id = ?').run(r.value, r.summary, r.host.name, alert.id);
        if (alert.muted === 1 && !muted(rule.id, r.host.key)) {
          db.prepare('UPDATE alerts SET muted = 0 WHERE id = ?').run(alert.id);
          attach({ ...alert, host_name: r.host.name, summary: r.summary }, now);
        }
      } else if (alert && (r.state === 'clear' || r.state === 'gone')) {
        resolveAlert(alert, r.state === 'clear' ? 'back to normal' : 'no more data', now);
      }
    }
  })();
}

function fire(rule: Rule, r: Reading, muted: boolean, now: number): void {
  const { lastInsertRowid } = getDb()
    .prepare(
      `INSERT INTO alerts (rule_id, rule_name, host, host_name, resource, severity, summary, value, started_at, fired_at, muted, simulated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(rule.id, rule.name, r.host.key, r.host.name, r.resource, rule.severity, r.summary, r.value, r.since, now, muted ? 1 : 0, simulated());
  alertsChanged();
  if (!muted) attach(getDb().prepare('SELECT * FROM alerts WHERE id = ?').get(lastInsertRowid) as AlertRow, now);
}

/** Put an alert into the incident it belongs to, or open one. */
function attach(alert: AlertRow, now: number): void {
  const db = getDb();
  const open = db
    .prepare(
      `SELECT i.* FROM incidents i
       WHERE i.status <> 'resolved' AND i.simulated = ? AND i.last_alert_at > ?
         AND EXISTS (SELECT 1 FROM alerts a WHERE a.incident_id = i.id AND (a.host = ? OR a.rule_id = ?))
       ORDER BY i.last_alert_at DESC LIMIT 1`,
    )
    .get(simulated(), now - GROUP_MS, alert.host, alert.rule_id) as IncidentRow | undefined;
  // One that a person closed stays closed
  const before =
    open ??
    (db
      .prepare(
        `SELECT i.* FROM incidents i
         WHERE i.status = 'resolved' AND i.simulated = ? AND i.resolved_at > ? AND i.resolved_by IS NULL
           AND EXISTS (SELECT 1 FROM alerts a WHERE a.incident_id = i.id AND a.host = ? AND a.rule_id = ? AND a.resource = ?)
         ORDER BY i.resolved_at DESC LIMIT 1`,
      )
      .get(simulated(), now - REOPEN_MS, alert.host, alert.rule_id, alert.resource) as IncidentRow | undefined);

  const text = `${alert.rule_name}: ${placeOf(alert)}`;
  if (!before) {
    const { lastInsertRowid } = db
      .prepare(`INSERT INTO incidents (title, severity, status, opened_at, last_alert_at, notify_at, simulated) VALUES (?, ?, 'open', ?, ?, ?, ?)`)
      .run(text, alert.severity, now, now, now + SETTLE_MS, simulated());
    const id = Number(lastInsertRowid);
    db.prepare('UPDATE alerts SET incident_id = ? WHERE id = ?').run(id, alert.id);
    addEvent(id, 'opened', now, text);
    return;
  }

  db.prepare('UPDATE alerts SET incident_id = ? WHERE id = ?').run(before.id, alert.id);
  const reopened = before.status === 'resolved';
  addEvent(before.id, reopened ? 'reopened' : 'alert', now, text);
  const severity = severityRank(alert.severity) > severityRank(before.severity) ? alert.severity : before.severity;
  const worse = !before.notified_severity || severityRank(severity) > severityRank(before.notified_severity);
  const due = Math.max(now + SETTLE_MS, worse ? 0 : (before.notified_at ?? 0) + QUIET_MS);
  // Somebody is on it already: only news that it got worse
  const quiet = before.status === 'acknowledged' && !worse;
  db.prepare(
    `UPDATE incidents SET status = ?, severity = ?, last_alert_at = ?, title = ?, notify_at = ?,
       acknowledged_at = CASE WHEN ? THEN NULL ELSE acknowledged_at END, acknowledged_by = CASE WHEN ? THEN NULL ELSE acknowledged_by END,
       resolved_at = NULL WHERE id = ?`,
  ).run(
    reopened ? 'open' : before.status, severity, now, titleOf(before.id), quiet ? before.notify_at : reopened ? due : Math.min(before.notify_at ?? due, due),
    reopened ? 1 : 0, reopened ? 1 : 0, before.id,
  );
}

function titleOf(incidentId: number): string {
  const alerts = alertsOf(incidentId);
  const [first] = alerts;
  const distinct = new Set(alerts.map((a) => `${a.rule_id}\n${a.host}\n${a.resource}`)).size;
  return `${first.rule_name}: ${placeOf(first)}${distinct > 1 ? ` and ${distinct - 1} more` : ''}`;
}

/** End an alert, and its incident with the last one. */
export function resolveAlert(alert: AlertRow, why: string, now: number): void {
  const db = getDb();
  db.prepare('UPDATE alerts SET resolved_at = ?, resolution = ? WHERE id = ?').run(now, why, alert.id);
  if (alert.incident_id === null) return;
  const incident = getIncident(alert.incident_id);
  if (!incident || incident.status === 'resolved') return;
  addEvent(incident.id, 'cleared', now, `${alert.rule_name}: ${placeOf(alert)}, ${why}`);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE incident_id = ? AND resolved_at IS NULL').get(incident.id) as { n: number };
  if (n > 0) return;
  addEvent(incident.id, 'resolved', now);
  // Say so only if anybody was told about it in the first place
  db.prepare(`UPDATE incidents SET status = 'resolved', resolved_at = ?, resolved_by = NULL, notify_at = ? WHERE id = ?`).run(now, incident.notified_at === null ? null : now, incident.id);
}

/* ── What people do ─────────────────────────────────────────────────── */

export function acknowledge(id: number, by: string, now = Date.now()): boolean {
  const done = getDb()
    .prepare(`UPDATE incidents SET status = 'acknowledged', acknowledged_at = ?, acknowledged_by = ? WHERE id = ? AND status = 'open' AND simulated = ?`)
    .run(now, by, id, simulated()).changes > 0;
  if (done) addEvent(id, 'acknowledged', now, '', by);
  return done;
}

export function unacknowledge(id: number, by: string, now = Date.now()): boolean {
  const done = getDb()
    .prepare(`UPDATE incidents SET status = 'open', acknowledged_at = NULL, acknowledged_by = NULL WHERE id = ? AND status = 'acknowledged' AND simulated = ?`)
    .run(id, simulated()).changes > 0;
  if (done) addEvent(id, 'unacknowledged', now, '', by);
  return done;
}

/** Close by hand. Alerts that still fire won't open it again until they clear and come back. */
export function closeIncident(id: number, by: string, now = Date.now()): boolean {
  const done = getDb()
    .prepare(`UPDATE incidents SET status = 'resolved', resolved_at = ?, resolved_by = ?, notify_at = CASE WHEN notified_at IS NULL THEN NULL ELSE ? END WHERE id = ? AND status <> 'resolved' AND simulated = ?`)
    .run(now, by, now, id, simulated()).changes > 0;
  if (done) addEvent(id, 'closed', now, '', by);
  return done;
}

export function pruneIncidents(now = Date.now()): void {
  const db = getDb();
  const before = now - KEEP_MS;
  db.transaction(() => {
    db.prepare(`DELETE FROM incidents WHERE status = 'resolved' AND resolved_at < ?`).run(before);
    db.prepare('DELETE FROM alerts WHERE incident_id IS NULL AND resolved_at < ?').run(before);
    db.prepare('DELETE FROM alert_deliveries WHERE done_at < ?').run(before);
  })();
}
