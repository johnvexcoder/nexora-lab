import { getDb } from '../db/database';
import { Directory } from '../logs/service';
import type { MetricsProvider } from '../providers/types';
import { getSetting } from '../security/settings';
import { pushIncident } from '../push/devices';
import { dispatchNotification } from '../services/notificationBus';
import { fmtDuration, fmtTime } from '../services/time';
import type { Notification } from '../types';
import { alertsChanged } from './changes';
import { listChannels, type Channel, type Message } from './channels';
import { enqueue, startDelivery } from './deliver';
import { evaluate, noteContainers, type World } from './evaluate';
import { alertsOf, applyReadings, firingAlerts, placeOf, pruneIncidents, resolveAlert, type AlertRow, type IncidentRow } from './incidents';
import { covers, formatValue, hostsOf, severityRank, type HostRef, type Rule } from './model';
import { muteCheck } from './mutes';
import { getRule, listRules, simulated } from './store';

/** The loop: check the rules, keep the incidents, tell people. */

const MIN = 60_000;
const TICK_MS = 5_000;
/** How often a rule is checked. */
const EVERY_MS: Record<Rule['condition']['kind'], number> = { metric: 15_000, absence: 15_000, log: 30_000, anomaly: MIN };
/** A host that is gone from the list this long was removed, not just late. */
const REMOVED_MS = 10 * MIN;
/** An older contact than this is not what keeps a host online. */
const CONTACT_MS = 90_000;
const PRUNE_EVERY_MS = 60 * MIN;
const MAX_LINES = 10;

export const BASE_URL = 'alerts.baseUrl';

export class AlertEngine {
  private readonly watchingSince: number;
  private readonly seen = new Map<string, number | undefined>();
  private readonly listed = new Map<string, number>();
  private readonly due = new Map<string, number>();
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private prunedAt = 0;

  constructor(private readonly provider: MetricsProvider, now = Date.now()) {
    this.watchingSince = now;
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    startDelivery();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One round. A slow round is not joined by a second one. */
  tick(now = Date.now()): Promise<void> {
    this.running ??= this.round(now)
      .catch((err) => console.error('[alerts] check failed:', err instanceof Error ? err.message : err))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  world(now: number): World {
    const hosts = hostsOf(this.provider);
    for (const h of hosts) {
      this.listed.set(h.key, now);
      // Up to a minute passes before a host without news counts as offline
      const quiet = now - (h.lastContact ?? 0);
      if (h.online) this.seen.set(h.key, quiet > 0 && quiet < CONTACT_MS ? h.lastContact! : now);
      else if (!this.seen.has(h.key)) this.seen.set(h.key, lastSample(h.id));
    }
    let directory: Directory | null = null;
    return {
      now,
      hosts,
      watchingSince: this.watchingSince,
      lastSeen: (key) => this.seen.get(key),
      logFacts: (s) => (directory ??= new Directory(this.provider)).facts(s),
    };
  }

  private async round(now: number): Promise<void> {
    const world = this.world(now);
    noteContainers(world.hosts, now);

    const rules = listRules();
    for (const rule of rules) {
      if (!rule.enabled || (this.due.get(rule.id) ?? 0) > now) continue;
      this.due.set(rule.id, now + EVERY_MS[rule.condition.kind]);
      try {
        const readings = await evaluate(rule, world);
        // Changed while we were counting: the next round knows better
        if (getRule(rule.id)?.updatedAt !== rule.updatedAt) continue;
        applyReadings(rule, readings, muteCheck(now), now);
        this.dropUnwatched(rule, new Set(readings.map((r) => `${r.host.key}\n${r.resource}`)), world.hosts, now);
      } catch (err) {
        console.error(`[alerts] rule "${rule.name}" failed:`, err instanceof Error ? err.message : err);
      }
    }
    this.dropOrphans(rules, now);
    announceDue(now, world.hosts);
    remind(now);

    if (now - this.prunedAt > PRUNE_EVERY_MS) {
      this.prunedAt = now;
      pruneIncidents(now);
    }
  }

  /** Check a rule in the next round instead of whenever it is due. */
  recheck(ruleId: string): void {
    this.due.delete(ruleId);
  }

  /** The rule still runs, but no longer has anything to say about this host or container. */
  private dropUnwatched(rule: Rule, read: Set<string>, hosts: HostRef[], now: number): void {
    const here = new Set(hosts.map((h) => h.key));
    for (const alert of firingAlerts()) {
      if (alert.rule_id !== rule.id || read.has(`${alert.host}\n${alert.resource}`)) continue;
      const covered = alert.host === '' || covers(rule, alert.host);
      if (covered && !here.has(alert.host) && now - (this.listed.get(alert.host) ?? this.watchingSince) < REMOVED_MS) continue;
      resolveAlert(alert, covered ? 'no longer there' : 'no longer covered by the rule', now);
    }
  }

  private dropOrphans(rules: Rule[], now: number): void {
    const active = new Map(rules.map((r) => [r.id, r.enabled]));
    for (const alert of firingAlerts()) {
      if (!active.get(alert.rule_id)) resolveAlert(alert, active.has(alert.rule_id) ? 'the rule was switched off' : 'the rule was deleted', now);
    }
  }
}

/** When a host that is down now last sent a sample, as far back as history goes. */
function lastSample(hostId: string): number | undefined {
  const db = getDb();
  const raw = db.prepare(`SELECT MAX(ts) AS ts FROM metrics WHERE server_id = ? AND status <> 'offline'`).get(hostId) as { ts: number | null };
  if (raw.ts !== null) return raw.ts;
  const old = db.prepare('SELECT MAX(ts) AS ts FROM metrics_rollup WHERE server_id = ? AND up_n > 0').get(hostId) as { ts: number | null };
  return old.ts ?? undefined;
}

/* ── Telling people ─────────────────────────────────────────────────── */

function wants(channel: Channel, incident: IncidentRow, alerts: AlertRow[]): boolean {
  const { minSeverity, hosts } = channel.route;
  return channel.enabled && severityRank(incident.severity) >= severityRank(minSeverity) && (hosts.length === 0 || alerts.some((a) => hosts.includes(a.host)));
}

/** Everything about an incident except what the logs said: that may hold secrets. */
/** With `open`, for the feed in the dashboard, which guests may read too: no names and no instructions. */
export function messageFor(incident: IncidentRow, alerts: AlertRow[], event: Message['event'], now: number, open = false): Message {
  const over = incident.status === 'resolved';
  const lines: string[] = [];
  const shown = over ? alerts : alerts.filter((a) => a.resolved_at === null);
  for (const a of shown.slice(0, MAX_LINES)) {
    const rule = getRule(a.rule_id);
    const metric = rule && 'metric' in rule.condition ? rule.condition.metric : null;
    const value = !over && metric && a.value !== null ? `, now ${formatValue(metric, a.value)}` : '';
    lines.push(`${placeOf(a)}: ${a.summary || a.rule_name}${value}`);
  }
  if (shown.length > MAX_LINES) lines.push(`and ${shown.length - MAX_LINES} more`);
  if (over) {
    lines.push('', `Lasted ${fmtDuration(incident.opened_at, incident.resolved_at ?? now)}${incident.resolved_by && !open ? `, closed by ${incident.resolved_by}` : ''}.`);
  } else {
    lines.push('', `Since ${fmtTime(incident.opened_at)}`);
    const notes = new Set(shown.map((a) => getRule(a.rule_id)?.note).filter(Boolean));
    if (notes.size > 0 && !open) lines.push('', ...(notes as Set<string>));
  }

  const base = getSetting(BASE_URL).replace(/\/+$/, '');
  const prefix = { resolved: 'Resolved: ', reminder: 'Still open: ' }[event as string] ?? '';
  return {
    event,
    severity: over ? 'success' : incident.severity,
    title: `${prefix}${incident.title}`,
    text: lines.join('\n'),
    at: now,
    ...(base && { url: `${base}/alerts/incidents/${incident.id}` }),
    incident: {
      id: incident.id, status: incident.status, severity: incident.severity, openedAt: incident.opened_at, resolvedAt: incident.resolved_at,
      alerts: alerts.map((a) => ({ rule: a.rule_name, host: a.host_name, resource: a.resource, severity: a.severity, summary: a.summary, value: a.value, firedAt: a.fired_at, resolvedAt: a.resolved_at })),
    },
  };
}

/** Which channels already know about an incident, and since when. */
function told(incidentId: number): Map<string, number> {
  const rows = getDb()
    .prepare(`SELECT channel_id, MAX(created_at) AS at FROM alert_deliveries WHERE incident_id = ? AND status <> 'failed' GROUP BY channel_id`)
    .all(incidentId) as Array<{ channel_id: string; at: number }>;
  return new Map(rows.map((r) => [r.channel_id, r.at]));
}

/** Every alert that still fires is kept quiet right now. */
function silenced(alerts: AlertRow[], now: number): boolean {
  const muted = muteCheck(now);
  const firing = alerts.filter((a) => a.resolved_at === null);
  return firing.length > 0 && firing.every((a) => muted(a.rule_id, a.host));
}

function announceDue(now: number, hosts: HostRef[]): void {
  const db = getDb();
  const due = db.prepare('SELECT * FROM incidents WHERE notify_at <= ? AND simulated = ? ORDER BY id').all(now, simulated()) as IncidentRow[];
  for (const incident of due) {
    const alerts = alertsOf(incident.id);
    const over = incident.status === 'resolved';
    if (!over && silenced(alerts, now)) continue;
    // Somebody took it before anybody was told
    if (incident.status === 'acknowledged' && incident.notified_at === null) {
      db.prepare('UPDATE incidents SET notify_at = NULL WHERE id = ?').run(incident.id);
      continue;
    }
    const event = over ? 'resolved' : incident.notified_at === null ? 'firing' : 'update';
    const message = messageFor(incident, alerts, event, now);
    db.transaction(() => {
      db.prepare('UPDATE incidents SET notify_at = NULL, notified_at = ?, notified_severity = ? WHERE id = ?').run(now, incident.severity, incident.id);
      const known = over ? told(incident.id) : null;
      for (const channel of listChannels()) {
        if (known ? channel.enabled && channel.route.resolved && known.has(channel.id) : wants(channel, incident, alerts)) enqueue(channel, message, incident.id, now);
      }
    })();
    const host = hosts.find((h) => h.key === alerts[0]?.host);
    const notification: Notification = {
      id: `ntf-${simulated() ? 'demo-' : ''}incident-${incident.id}-${event}-${now}`,
      title: message.title, message: messageFor(incident, alerts, event, now, true).text, severity: message.severity,
      timestamp: now, read: false, serverId: host?.id, incidentId: incident.id,
    };
    dispatchNotification(notification);
    pushIncident(incident, { title: message.title, body: notification.message, severity: message.severity });
  }
}

function remind(now: number): void {
  const channels = listChannels().filter((c) => c.enabled && c.route.repeatMinutes > 0);
  if (channels.length === 0) return;
  const open = getDb().prepare(`SELECT * FROM incidents WHERE status = 'open' AND notified_at IS NOT NULL AND simulated = ?`).all(simulated()) as IncidentRow[];
  for (const incident of open) {
    const alerts = alertsOf(incident.id);
    if (silenced(alerts, now)) continue;
    const known = told(incident.id);
    for (const channel of channels) {
      const last = known.get(channel.id);
      if (last !== undefined && now - last >= channel.route.repeatMinutes * MIN) enqueue(channel, messageFor(incident, alerts, 'reminder', now), incident.id, now);
    }
  }
}

/* ── The one that runs ──────────────────────────────────────────────── */

let engine: AlertEngine | null = null;

export function startAlerts(provider: MetricsProvider): AlertEngine {
  engine = new AlertEngine(provider);
  engine.start();
  return engine;
}

export function recheckRule(id: string): void {
  engine?.recheck(id);
  alertsChanged();
}

/** Alerts that fire right now, silenced ones left out. */
export function activeAlertCount(): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM alerts WHERE resolved_at IS NULL AND muted = 0 AND simulated = ?').get(simulated()) as { n: number }).n;
}
