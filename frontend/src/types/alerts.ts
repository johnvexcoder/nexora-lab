export type AlertSeverity = 'critical' | 'warning' | 'info';
export type Sensitivity = 'low' | 'medium' | 'high';

export type Condition =
  | { kind: 'metric'; metric: ThresholdMetric; op: 'above' | 'below'; value: number; minutes: number }
  | { kind: 'absence'; subject: 'host' | 'container' | 'health'; containers: string; minutes: number }
  | { kind: 'log'; query: string; op: 'atLeast' | 'fewerThan'; count: number; minutes: number }
  | { kind: 'anomaly'; metric: AnomalyMetric; direction: 'above' | 'below' | 'both'; sensitivity: Sensitivity; minutes: number };
export type ConditionKind = Condition['kind'];
export type ThresholdMetric = 'cpu' | 'ram' | 'disk' | 'temp' | 'netDown' | 'netUp' | 'load';
export type AnomalyMetric = Exclude<ThresholdMetric, 'disk'>;

export interface RuleInput {
  name: string;
  severity: AlertSeverity;
  enabled: boolean;
  condition: Condition;
  /** Host keys. Empty means every host. */
  hosts: string[];
  /** `hosts` are the ones left out. */
  except: boolean;
  note: string;
}

export interface AlertRule extends RuleInput {
  id: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  firing: number;
  lastFiredAt: number | null;
}

/** A host as rules know it; `id` is the dashboard's. */
export interface AlertHost {
  key: string;
  id: string;
  name: string;
  containers: string[];
}

export interface RulesResponse {
  rules: AlertRule[];
  hosts: AlertHost[];
}

export interface RulePreview {
  now: Array<{ host: string; hostName: string; resource: string; state: 'firing' | 'clear' | 'hold' | 'gone'; value: number | null; summary: string }>;
  past: { since: number; periods: Array<{ host: string; hostName: string; from: number; to: number }>; complete: boolean } | null;
}

/** A host in an incident. No id when it has left the fleet. */
export interface IncidentHost {
  key: string;
  id: string | null;
  name: string;
}

export interface Incident {
  id: number;
  title: string;
  severity: AlertSeverity;
  status: 'open' | 'acknowledged' | 'resolved';
  openedAt: number;
  resolvedAt: number | null;
  /** Set when a person closed it. */
  resolvedBy: string | null;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
  alertCount: number;
  firingCount: number;
  hosts: IncidentHost[];
}

export interface IncidentAlert {
  id: number;
  ruleId: string;
  rule: string;
  host: IncidentHost;
  resource: string;
  severity: AlertSeverity;
  summary: string;
  value: number | null;
  startedAt: number;
  firedAt: number;
  resolvedAt: number | null;
  resolution: string | null;
  /** From the rule as it is now; null when it is gone. */
  kind: ConditionKind | null;
  metric: ThresholdMetric | null;
  limit: number | null;
  query: string | null;
}

export interface TimelineEntry {
  ts: number;
  kind: 'opened' | 'reopened' | 'alert' | 'cleared' | 'resolved' | 'closed' | 'acknowledged' | 'unacknowledged' | 'note' | 'message' | 'event' | 'run';
  actor?: string;
  text: string;
  severity?: string;
  host?: string;
  /** Names and errors are null for people who may not see the channels. */
  channels?: Array<{ name: string | null; status: string; error: string | null }>;
}

export interface IncidentDetail extends Incident {
  alerts: IncidentAlert[];
  notes: string[];
  timeline: TimelineEntry[];
}

export interface IncidentList {
  incidents: Incident[];
  more: boolean;
  open: number;
  acknowledged: number;
  /** Alerts firing under a silence right now. */
  muted: number;
}

export interface Repeat {
  /** 0 = Sunday. */
  days: number[];
  start: string;
  minutes: number;
  timeZone: string;
}

export interface MuteInput {
  kind: 'silence' | 'maintenance';
  name: string;
  hosts: string[];
  rules: string[];
  startsAt?: number;
  endsAt: number | null;
  repeat: Repeat | null;
}

export interface Mute extends MuteInput {
  id: string;
  startsAt: number;
  createdBy: string;
  createdAt: number;
  active: boolean;
  /** The period it is in, or the next one. Null once it is over. */
  period: { from: number; to: number | null } | null;
  holding: number;
}

export type ChannelKind = 'ntfy' | 'gotify' | 'discord' | 'slack' | 'telegram' | 'email' | 'webhook';

export interface ChannelRoute {
  minSeverity: AlertSeverity;
  hosts: string[];
  resolved: boolean;
  system: boolean;
  repeatMinutes: number;
}

export interface ChannelInput {
  name: string;
  kind: ChannelKind;
  enabled: boolean;
  config: Record<string, string>;
  /** Left out = keep what is stored, empty = remove. */
  secrets: Record<string, string>;
  route: ChannelRoute;
}

export interface Channel extends Omit<ChannelInput, 'secrets'> {
  id: string;
  ready: boolean;
  builtIn: boolean;
  secretFields: string[];
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  pending: number;
}

export interface ChannelsResponse {
  channels: Channel[];
  baseUrl: string;
  demo: boolean;
}
