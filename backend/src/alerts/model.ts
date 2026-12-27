import { z } from 'zod';
import { compileLogQuery, LogQueryError, parseLogQuery } from '../logs/query';
import { METRICS } from '../metrics/catalog';
import type { MetricsProvider } from '../providers/types';

/** What an alert rule can say, and the words for it. */

export const SEVERITIES = ['critical', 'warning', 'info'] as const;
export type AlertSeverity = (typeof SEVERITIES)[number];

/** Higher is worse. */
export const severityRank = (s: AlertSeverity): number => SEVERITIES.length - SEVERITIES.indexOf(s);

export const THRESHOLD_METRICS = ['cpu', 'ram', 'disk', 'temp', 'netDown', 'netUp', 'load'] as const;
/** Storage is left out: it only grows, so "usual at this time of day" says nothing. */
export const ANOMALY_METRICS = ['cpu', 'ram', 'temp', 'netDown', 'netUp', 'load'] as const;
export type AnomalyMetric = (typeof ANOMALY_METRICS)[number];
export const SENSITIVITIES = ['low', 'medium', 'high'] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

/** Longest time a rule can look back, in minutes: samples are kept a day, logs longer. */
const MAX_LOG_MINUTES = 24 * 60;

const conditionSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('metric'),
      metric: z.enum(THRESHOLD_METRICS),
      op: z.enum(['above', 'below']),
      value: z.number().min(0).max(1_000_000),
      minutes: z.number().int().min(1).max(60),
    })
    .strict(),
  z
    .object({
      kind: z.literal('absence'),
      /** `health`: containers that run but fail their own health check. */
      subject: z.enum(['host', 'container', 'health']),
      /** Container names, comma separated: * is a wildcard, ! leaves out. Empty = all. */
      containers: z.string().trim().max(500).default(''),
      minutes: z.number().int().min(1).max(MAX_LOG_MINUTES),
    })
    .strict(),
  z
    .object({
      kind: z.literal('log'),
      query: z
        .string()
        .trim()
        .min(1, 'say which lines to look for')
        .max(1_000)
        .superRefine((q, ctx) => {
          try {
            compileLogQuery(parseLogQuery(q));
          } catch (err) {
            if (!(err instanceof LogQueryError)) throw err;
            ctx.addIssue({ code: 'custom', message: err.message });
          }
        }),
      op: z.enum(['atLeast', 'fewerThan']),
      count: z.number().int().min(1).max(1_000_000),
      minutes: z.number().int().min(1).max(MAX_LOG_MINUTES),
    })
    .strict(),
  z
    .object({
      kind: z.literal('anomaly'),
      metric: z.enum(ANOMALY_METRICS),
      direction: z.enum(['above', 'below', 'both']),
      sensitivity: z.enum(SENSITIVITIES),
      minutes: z.number().int().min(10).max(120).multipleOf(5),
    })
    .strict(),
]);
export type Condition = z.output<typeof conditionSchema>;
export type ConditionOf<K extends Condition['kind']> = Extract<Condition, { kind: K }>;

/** Host keys (see `hostsOf`). Empty means every host. */
export const hostList = z.array(z.string().min(1).max(256)).max(200).transform((v) => [...new Set(v)]);

export const ruleSchema = z
  .object({
    name: z.string().trim().min(1, 'give it a name').max(80),
    severity: z.enum(SEVERITIES),
    enabled: z.boolean().default(true),
    condition: conditionSchema,
    /** The only hosts it covers, or with `except` the only ones it does not. */
    hosts: hostList.default([]),
    except: z.boolean().default(false),
    /** What to do about it; shown with the incident and in messages. */
    note: z.string().trim().max(1_000).default(''),
  })
  .strict();
export type RuleInput = z.output<typeof ruleSchema>;

export interface Rule extends RuleInput {
  id: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/* ── Hosts ──────────────────────────────────────────────────────────── */

export interface HostRef {
  /** Stays the same when an agent's host is matched to a Proxmox guest later. */
  key: string;
  /** The dashboard's id for it right now: history is stored and linked under it. */
  id: string;
  name: string;
  online: boolean;
  /** When it last sent news, if the provider knows. */
  lastContact?: number;
  containers: ReadonlyArray<{ name: string; running: boolean; health?: string }>;
}

export function hostsOf(provider: MetricsProvider): HostRef[] {
  return provider.getServers().map((s) => ({
    key: s.agentHostId ?? s.spec.id,
    id: s.spec.id,
    name: s.spec.name,
    online: s.status !== 'offline',
    lastContact: s.lastSeen,
    containers: s.containers ?? [],
  }));
}

export function covers(rule: Pick<Rule, 'hosts' | 'except'>, hostKey: string): boolean {
  return rule.hosts.length === 0 || rule.hosts.includes(hostKey) !== rule.except;
}

/* ── Words ──────────────────────────────────────────────────────────── */

export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'}`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function formatValue(metric: keyof typeof METRICS, value: number): string {
  const { unit, decimals } = METRICS[metric];
  const text = Number(value.toFixed(value >= 100 ? 0 : decimals)).toString();
  return unit === '' ? text : unit === '%' ? `${text}%` : `${text} ${unit}`;
}

/** "a, b*, !c" as a test for one name. */
export function containerMatcher(list: string): (name: string) => boolean {
  const terms = list.split(',').map((t) => t.trim()).filter(Boolean);
  const test = (pattern: string) => new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
  const without = terms.filter((t) => t.startsWith('!')).map((t) => test(t.slice(1).trim()));
  const only = terms.filter((t) => !t.startsWith('!')).map(test);
  return (name) => (only.length === 0 || only.some((r) => r.test(name))) && !without.some((r) => r.test(name));
}
