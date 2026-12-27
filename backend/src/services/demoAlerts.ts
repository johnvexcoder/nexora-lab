import { addEvent, alertsOf, getIncident } from '../alerts/incidents';
import { listChannels } from '../alerts/channels';
import { messageFor } from '../alerts/engine';
import { hostsOf } from '../alerts/model';
import { getRule } from '../alerts/store';
import { getDb, insertNotification } from '../db/database';
import type { MetricsProvider } from '../providers/types';
import { demoOutage } from './demoHistory';
import { demoDatabaseOutages } from './demoLogs';

/**
 * Past incidents for the demo. They match what the demo's charts and logs show
 * at the same time, so every link leads to the evidence. From then on the real
 * alert engine watches the simulated fleet.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;

interface Story {
  rule: string;
  host: string;
  summary: string;
  value?: number;
  /** When it broke, when the rule noticed, and when it was over. */
  started: number;
  fired: number;
  resolved: number | null;
  people?: Array<{ after: number; kind: 'acknowledged' | 'note'; by: string; text?: string }>;
}

export function seedDemoIncidents(provider: MetricsProvider, now = Date.now()): number {
  const db = getDb();
  if ((db.prepare('SELECT COUNT(*) AS n FROM incidents WHERE simulated = 1').get() as { n: number }).n > 0) return 0;
  const outage = demoOutage();
  // A demo from before this version has another past
  const full = db.prepare('SELECT disk FROM metrics_rollup WHERE server_id = ? AND ts >= ? ORDER BY ts LIMIT 1').get('backup01', now - 46 * HOUR) as { disk: number | null } | undefined;

  const stories: Story[] = [
    ...(!outage ? [] : [{
      rule: 'demo-host-offline', host: outage.hostId, summary: 'No contact for 2 minutes',
      started: outage.from, fired: outage.from + 2 * MIN, resolved: outage.to + 10_000,
      people: [
        { after: 14 * MIN, kind: 'acknowledged', by: 'alex' },
        { after: 16 * MIN, kind: 'note', by: 'alex', text: 'No light on the power supply. Swapping in the spare one.' },
        { after: 2 * HOUR + 40 * MIN, kind: 'note', by: 'alex', text: 'New power supply is in, the array is checking itself before it comes back.' },
      ],
    } satisfies Story]),
    ...((full?.disk ?? 0) < 80 ? [] : [{
      rule: 'demo-storage-high', host: 'backup01', summary: 'Storage above 85% for 5 minutes', value: 85.1,
      started: now - 46 * HOUR, fired: now - 46 * HOUR + 5 * MIN, resolved: null,
    } satisfies Story]),
    ...demoDatabaseOutages(now).map((from, i): Story => ({
      rule: 'demo-database-down', host: 'docker03', summary: 'At least 5 matching lines in 5 minutes', value: 61,
      started: from, fired: from + 25_000, resolved: from + 9 * MIN,
      people: i === 0 ? [{ after: 3 * MIN, kind: 'acknowledged', by: 'sam' }, { after: 7 * MIN, kind: 'note', by: 'sam', text: 'postgres restarts every five hours. Looks like the memory limit, will raise it.' }] : undefined,
    })),
  ];

  const names = new Map(hostsOf(provider).map((h) => [h.key, h.name]));
  let count = 0;
  db.transaction(() => {
    for (const s of stories.sort((a, b) => a.fired - b.fired)) {
      const rule = getRule(s.rule);
      if (!rule) continue; // somebody deleted it
      const name = names.get(s.host) ?? s.host;
      const title = `${rule.name}: ${name}`;
      const ack = s.people?.find((p) => p.kind === 'acknowledged');
      const id = Number(
        db
          .prepare(
            `INSERT INTO incidents (title, severity, status, opened_at, last_alert_at, acknowledged_at, acknowledged_by, resolved_at, notified_at, notified_severity, simulated)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          )
          .run(title, rule.severity, s.resolved ? 'resolved' : 'open', s.fired, s.fired, ack ? s.fired + ack.after : null, ack?.by ?? null, s.resolved, s.fired + 30_000, rule.severity).lastInsertRowid,
      );
      db.prepare(
        `INSERT OR IGNORE INTO alerts (rule_id, rule_name, host, host_name, severity, summary, value, started_at, fired_at, resolved_at, resolution, incident_id, simulated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      ).run(rule.id, rule.name, s.host, name, rule.severity, s.summary, s.value ?? null, s.started, s.fired, s.resolved, s.resolved ? 'back to normal' : null, id);

      addEvent(id, 'opened', s.fired, title);
      for (const p of s.people ?? []) addEvent(id, p.kind, s.fired + p.after, p.text, p.by);
      if (s.resolved) {
        addEvent(id, 'cleared', s.resolved, `${title}, back to normal`);
        addEvent(id, 'resolved', s.resolved);
      }

      const incident = getIncident(id)!;
      const tell = (event: 'firing' | 'resolved', at: number) => {
        const then = event === 'firing' ? { ...incident, status: 'open' as const, resolved_at: null } : incident;
        const alerts = alertsOf(id).map((a) => (event === 'firing' ? { ...a, resolved_at: null } : a));
        const message = messageFor(then, alerts, event, at);
        for (const c of listChannels()) {
          if ((rule.severity !== 'critical' && c.route.minSeverity === 'critical') || (event === 'resolved' && !c.route.resolved)) continue;
          db.prepare(`INSERT INTO alert_deliveries (channel_id, incident_id, event, message, status, attempts, next_at, created_at, done_at) VALUES (?, ?, ?, ?, 'sent', 1, ?, ?, ?)`).run(c.id, id, event, JSON.stringify(message), at, at, at + 400);
        }
        insertNotification({ id: `ntf-demo-incident-${id}-${event}`, title: message.title, message: messageFor(then, alerts, event, at, true).text, severity: message.severity, timestamp: at, read: s.resolved ? 1 : 0, server_id: s.host, incident_id: id });
      };
      tell('firing', s.fired + 30_000);
      if (s.resolved) tell('resolved', s.resolved);
      if (s.rule === 'demo-database-down') {
        insertNotification({ id: `ntf-demo-restart-${id}`, title: 'Container restarted', message: 'postgres on docker03 was started again by its restart policy.', severity: 'info', timestamp: s.started + 4 * MIN, read: 1, server_id: s.host, incident_id: null });
      }
      count++;
    }
  })();
  return count;
}
