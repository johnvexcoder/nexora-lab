import { formatMetric } from '@/lib/explorer';
import { clearField, fieldFilter } from '@/lib/logQuery';
import { logsPath } from '@/lib/logs';
import type { HistoryMetric, Notification } from '@/types';
import type {
  AlertSeverity,
  AnomalyMetric,
  ChannelKind,
  ChannelRoute,
  Condition,
  ConditionKind,
  IncidentAlert,
  IncidentDetail,
  Mute,
  Repeat,
  RuleInput,
  ThresholdMetric,
  TimelineEntry,
} from '@/types/alerts';

/** Words and links for alerts. What a rule means is decided in the Core. */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const ALERT_SEVERITIES: AlertSeverity[] = ['critical', 'warning', 'info'];

export const METRIC_LABEL: Record<ThresholdMetric, string> = {
  cpu: 'CPU',
  ram: 'Memory',
  disk: 'Storage',
  temp: 'Temperature',
  netDown: 'Network in',
  netUp: 'Network out',
  load: 'Load',
};
export const METRIC_UNIT: Record<ThresholdMetric, string> = { cpu: '%', ram: '%', disk: '%', temp: '°C', netDown: 'Mb/s', netUp: 'Mb/s', load: '' };
export const THRESHOLD_METRICS = Object.keys(METRIC_LABEL) as ThresholdMetric[];
export const ANOMALY_METRICS = THRESHOLD_METRICS.filter((m): m is AnomalyMetric => m !== 'disk');

export function canBeUnusual(metric: HistoryMetric): metric is AnomalyMetric {
  return (ANOMALY_METRICS as string[]).includes(metric);
}

/* ── Rules ──────────────────────────────────────────────────────────── */

export const CONDITION_KINDS: Array<{ kind: ConditionKind; label: string; hint: string }> = [
  { kind: 'metric', label: 'A value is too high or low', hint: 'CPU, memory, storage, temperature, network, load' },
  { kind: 'absence', label: 'Something is gone', hint: 'A host without contact, a container that stopped' },
  { kind: 'log', label: 'Log lines', hint: 'Too many errors, or a job that went quiet' },
  { kind: 'anomaly', label: 'Unlike other days', hint: 'Compared to the same time of day in the last two weeks' },
];

const START: { [K in ConditionKind]: Extract<Condition, { kind: K }> } = {
  metric: { kind: 'metric', metric: 'cpu', op: 'above', value: 90, minutes: 10 },
  absence: { kind: 'absence', subject: 'host', containers: '', minutes: 2 },
  log: { kind: 'log', query: '', op: 'atLeast', count: 5, minutes: 5 },
  anomaly: { kind: 'anomaly', metric: 'cpu', direction: 'above', sensitivity: 'medium', minutes: 15 },
};

/** Something sensible to start from when the kind of rule changes. */
export function startCondition(kind: ConditionKind): Condition {
  return { ...START[kind] };
}

/** A limit that makes sense for a metric, when switching to it. */
export const START_LIMIT: Record<ThresholdMetric, number> = { cpu: 90, ram: 90, disk: 85, temp: 80, netDown: 500, netUp: 500, load: 8 };

export function newRule(condition: Condition = startCondition('metric')): RuleInput {
  return { name: '', severity: 'warning', enabled: true, condition, hosts: [], except: false, note: '' };
}

export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'}`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function limit(metric: ThresholdMetric, value: number): string {
  const unit = METRIC_UNIT[metric];
  return unit === '%' ? `${value}%` : unit ? `${value} ${unit}` : String(value);
}

/** What a rule looks for, without the log query: that needs its own type. */
export function describeCondition(c: Condition): string {
  const time = formatMinutes(c.minutes);
  switch (c.kind) {
    case 'metric':
      return `${METRIC_LABEL[c.metric]} ${c.op} ${limit(c.metric, c.value)} for ${time}`;
    case 'absence':
      if (c.subject === 'host') return `No contact for ${time}`;
      if (c.subject === 'health') return `${c.containers ? `Container ${c.containers}` : 'A container'} failing its health check for ${time}`;
      return `${c.containers ? `Container ${c.containers}` : 'A container'} not running for ${time}`;
    case 'log':
      if (c.op === 'fewerThan') return c.count === 1 ? `No matching line in ${time}` : `Fewer than ${c.count} matching lines in ${time}`;
      return `At least ${c.count} matching line${c.count === 1 ? '' : 's'} in ${time}`;
    case 'anomaly':
      return `${METRIC_LABEL[c.metric]} ${c.direction === 'both' ? 'outside' : c.direction} its usual range for ${time}`;
  }
}

/** A name for a rule nobody has named yet. */
export function suggestName(c: Condition): string {
  switch (c.kind) {
    case 'metric':
      return `${c.op === 'above' ? 'High' : 'Low'} ${METRIC_LABEL[c.metric] === 'CPU' ? 'CPU' : METRIC_LABEL[c.metric].toLowerCase()}`;
    case 'absence':
      if (c.subject === 'health') return c.containers ? `${c.containers} unhealthy`.slice(0, 80) : 'Container unhealthy';
      return c.subject === 'host' ? 'Host offline' : c.containers ? `${c.containers} stopped`.slice(0, 80) : 'Container stopped';
    case 'log':
      return c.query ? `Logs: ${c.query}`.slice(0, 80) : 'Log lines';
    case 'anomaly':
      return `Unusual ${METRIC_LABEL[c.metric] === 'CPU' ? 'CPU' : METRIC_LABEL[c.metric].toLowerCase()}`;
  }
}

/** Which hosts something is about, while a person is still choosing. */
export interface Scope {
  mode: 'all' | 'only' | 'except';
  hosts: string[];
}

export function scopeOf(hosts: string[], except = false): Scope {
  return { mode: hosts.length === 0 ? 'all' : except ? 'except' : 'only', hosts };
}

/** "Only some" with none chosen must not turn into "all". */
export function scopeReady(scope: Scope): boolean {
  return scope.mode === 'all' || scope.hosts.length > 0;
}

export function scopeHosts(scope: Scope): string[] {
  return scope.mode === 'all' ? [] : scope.hosts;
}

/** "All hosts", "nas01 and web", "All hosts except pihole". */
export function describeHosts(scope: { hosts: string[]; except?: boolean }, names: ReadonlyMap<string, string>): string {
  if (scope.hosts.length === 0) return 'All hosts';
  const list = listNames(scope.hosts.map((h) => names.get(h) ?? 'a host that is gone'));
  return scope.except ? `All hosts except ${list}` : list;
}

export function listNames(names: string[], max = 3): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, max - 1).join(', ')} and ${names.length - max + 1} more`;
}

/* ── Time ───────────────────────────────────────────────────────────── */

/** "46 h", "2 days 3 h", "9 min": how long something took, at a glance. */
export function formatSpan(ms: number): string {
  if (ms < MIN) return `${Math.max(1, Math.round(ms / 1_000))} s`;
  const minutes = Math.floor(ms / MIN);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours < 10 && minutes % 60 > 0 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return days < 10 && hours % 24 > 0 ? `${days} days ${hours % 24} h` : `${days} days`;
}

const DATE = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "14:05" today, "Tue 23 Dec, 14:05" on another day. */
export function formatMoment(ts: number, now: number): string {
  const time = TIME.format(ts);
  return DATE.format(ts) === DATE.format(now) ? time : `${DATE.format(ts)}, ${time}`;
}

/* ── Silences ───────────────────────────────────────────────────────── */

export const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEK_LONG = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

export function describeRepeat(r: Repeat, here: string): string {
  const key = [...r.days].sort().join('');
  const days = key === '0123456' ? 'Every day' : key === '12345' ? 'Weekdays' : key === '06' ? 'Weekends' : r.days.length === 1 ? WEEK_LONG[r.days[0]] : r.days.map((d) => WEEK[d]).join(', ');
  return `${days} at ${r.start} for ${formatMinutes(r.minutes)}${r.timeZone === here ? '' : ` (${r.timeZone} time)`}`;
}

/** When a silence holds, in one line. */
export function describeMuteTime(m: Pick<Mute, 'active' | 'period' | 'repeat' | 'endsAt' | 'startsAt'>, now: number): string {
  if (!m.period) return `ended ${formatMoment(m.endsAt ?? m.startsAt, now)}`;
  if (m.active) return m.period.to === null ? 'on until somebody ends it' : `on until ${formatMoment(m.period.to, now)}`;
  return `${m.repeat ? 'next' : 'starts'} ${formatMoment(m.period.from, now)}`;
}

/* ── Channels ───────────────────────────────────────────────────────── */

export const CHANNEL_LABEL: Record<ChannelKind, string> = {
  ntfy: 'ntfy',
  gotify: 'Gotify',
  discord: 'Discord',
  slack: 'Slack',
  telegram: 'Telegram',
  email: 'Email',
  webhook: 'Webhook',
};

export const REPEAT_CHOICES = [0, 30, 60, 240, 1440];

/** What reaches a channel, as a sentence. */
export function describeRoute(route: ChannelRoute, names: ReadonlyMap<string, string>): string {
  const which = route.minSeverity === 'critical' ? 'Critical incidents' : route.minSeverity === 'warning' ? 'Critical and warning incidents' : 'All incidents';
  const where = route.hosts.length > 0 ? ` on ${describeHosts(route, names)}` : '';
  const more = [
    route.resolved && 'when they are over',
    route.repeatMinutes > 0 && `a reminder every ${route.repeatMinutes === 60 ? 'hour' : formatMinutes(route.repeatMinutes)}`,
    route.system && 'news about Nexora itself',
  ].filter((v): v is string => Boolean(v));
  return `${which}${where}${more.length > 0 ? `, plus ${listNames(more)}` : ''}`;
}

/* ── Timeline ───────────────────────────────────────────────────────── */

/** One entry of an incident's timeline, in words. */
export function describeEntry(e: TimelineEntry): { title: string; detail?: string } {
  const by = e.actor ? ` by ${e.actor}` : '';
  switch (e.kind) {
    case 'opened':
      return { title: 'Incident opened', detail: e.text };
    case 'reopened':
      return { title: 'It came back', detail: e.text };
    case 'alert':
      return { title: 'Another alert', detail: e.text };
    case 'cleared':
      return { title: 'Alert ended', detail: e.text };
    case 'resolved':
      return { title: 'Resolved, every alert has ended' };
    case 'closed':
      return { title: `Closed${by}` };
    case 'acknowledged':
      return { title: `Acknowledged${by}` };
    case 'unacknowledged':
      return { title: `Acknowledgement taken back${by}` };
    case 'note':
      return { title: `Note${by}`, detail: e.text };
    case 'message':
      return describeMessage(e);
    case 'event':
      return { title: e.text, detail: e.host };
    case 'run':
      return { title: e.text };
  }
}

function describeMessage(e: TimelineEntry): { title: string; detail?: string } {
  const what = { resolved: 'All-clear', reminder: 'Reminder', update: 'Update' }[e.text] ?? 'Message';
  const named = (status: string) => (e.channels ?? []).filter((c) => c.status === status).map((c) => c.name ?? '');
  if (e.channels?.some((c) => c.name === null)) {
    const failed = named('failed').length > 0 ? { detail: 'Not every channel got it' } : {};
    return { title: named('sent').length > 0 ? `${what} sent` : `${what} not sent yet`, ...failed };
  }
  const [sent, pending] = [named('sent'), named('pending')];
  const failed = (e.channels ?? []).filter((c) => c.status === 'failed');
  const parts = [
    failed.length > 0 && `Not delivered to ${listNames(failed.map((c) => c.name ?? ''))}${failed[0].error ? `: ${failed[0].error}` : ''}`,
    pending.length > 0 && `Still trying ${listNames(pending)}`,
  ].filter(Boolean);
  return { title: sent.length > 0 ? `${what} sent to ${listNames(sent)}` : `${what} not sent yet`, ...(parts.length > 0 && { detail: parts.join('. ') }) };
}

/* ── Links ──────────────────────────────────────────────────────────── */

export function incidentPath(id: number): string {
  return `/alerts/incidents/${id}`;
}

/** Where a notification leads: its incident, or itself in the feed. */
export function notificationPath(n: Pick<Notification, 'id' | 'incidentId'>): string {
  if (n.id.startsWith('ntf-ai-')) return '/runbooks?tab=suggestions';
  if (n.id.startsWith('ntf-digest-')) return `/digest/${n.id.slice('ntf-digest-'.length)}`;
  return n.incidentId ? incidentPath(n.incidentId) : `/alerts?tab=activity&highlight=${encodeURIComponent(n.id)}`;
}

/** The time around an alert that shows how it began and, if it did, ended. */
export function windowAround(started: number, resolved: number | null, now: number): { from: number; to: number } {
  const end = resolved ?? now;
  // Enough of a lead to see the change, never more than two weeks in all
  const lead = Math.min(6 * HOUR, Math.max(30 * MIN, (end - started) / 3));
  return { from: Math.max(Math.floor(started - lead), Math.floor(end - 14 * DAY)), to: Math.min(now, Math.ceil(end + lead)) };
}

export function metricLink(hostIds: string[], metric: HistoryMetric, window: { from: number; to: number }): string {
  // Encoded twice: the explorer reads a list of encoded ids from one parameter
  return `/explore?${new URLSearchParams({ metric, hosts: hostIds.map(encodeURIComponent).join(','), from: String(window.from), to: String(window.to) })}`;
}

/** The search behind a log alert, or for another alert everything its host wrote. */
export function logQueryOf(alert: Pick<IncidentAlert, 'query' | 'host' | 'resource'>): string {
  let query = alert.query ?? '';
  const parts: string[] = [];
  // Two filters on one field mean "either", so the exact place replaces the rule's
  if (alert.host.key !== '') {
    query = clearField(query, 'host');
    parts.push(fieldFilter('host', alert.host.name));
  }
  if (alert.resource) {
    query = clearField(query, 'container');
    parts.push(fieldFilter('container', alert.resource));
  }
  return [...parts, query.trim()].filter(Boolean).join(' ');
}

export function alertLogsLink(alert: Pick<IncidentAlert, 'query' | 'host' | 'resource'>, window: { from: number; to: number }): string {
  return logsPath(logQueryOf(alert), window);
}

/** The metric that shows best what went wrong, if one does. */
export function evidenceMetric(incident: Pick<IncidentDetail, 'alerts'>): HistoryMetric | null {
  const measured = incident.alerts.find((a) => a.metric !== null);
  if (measured) return measured.metric;
  // A host that went away shows as a gap in its availability
  return incident.alerts.some((a) => a.kind === 'absence' && a.resource === '') ? 'up' : null;
}

export function formatAlertValue(alert: Pick<IncidentAlert, 'metric' | 'value'>): string | null {
  if (alert.value === null) return null;
  return alert.metric ? formatMetric(alert.metric, alert.value) : `${alert.value.toLocaleString('en-US')} line${alert.value === 1 ? '' : 's'}`;
}
