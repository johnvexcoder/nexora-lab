import { z } from 'zod';
import { isTimeZone } from '../alerts/mutes';
import { hostList, THRESHOLD_METRICS } from '../alerts/model';
import { ACTION_IDS, actionOf, type ActionId, type Danger } from './catalog';

/** What a runbook can say. The same words in JSON, in YAML and in the editor. */

export const INPUT_KINDS = ['container', 'stack', 'service', 'pool', 'script', 'text'] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

export const CHECKS = {
  'host.online': z.object({}).strict(),
  'host.back': z.object({}).strict(),
  'host.needsRestart': z.object({}).strict(),
  'updates.pending': z.object({ security: z.boolean().default(false) }).strict(),
  'container.running': z.object({ name: z.string().min(1).max(128) }).strict(),
  'container.healthy': z.object({ name: z.string().min(1).max(128) }).strict(),
  'container.unhealthy': z.object({ name: z.string().min(1).max(128) }).strict(),
  'service.running': z.object({ name: z.string().min(1).max(256) }).strict(),
  'pool.healthy': z.object({ name: z.string().min(1).max(128) }).strict(),
  metric: z.object({ metric: z.enum(THRESHOLD_METRICS), op: z.enum(['above', 'below']), value: z.number().min(0).max(1_000_000) }).strict(),
  'alerts.none': z.object({}).strict(),
} as const;
export type CheckId = keyof typeof CHECKS;
export const CHECK_IDS = Object.keys(CHECKS) as [CheckId, ...CheckId[]];

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time like "02:30"');
const timeZone = z.string().max(64).refine(isTimeZone, 'is not a known time zone');
const minutes = z.number().int().min(1).max(24 * 60);
const args = z.record(z.string().max(32), z.union([z.string().max(300), z.number(), z.boolean()])).default({});

const stepSchema = z.union(
  [
    z.object({ do: z.enum(ACTION_IDS as [ActionId, ...ActionId[]]), with: args, onFailure: z.enum(['stop', 'continue']).default('stop') }).strict(),
    z
      .object({
        check: z.enum(CHECK_IDS),
        with: args,
        /** Keep looking for this many minutes. */
        within: minutes.optional(),
        /** `finish`: there is nothing (more) to do, which is fine. */
        otherwise: z.enum(['stop', 'finish']).default('stop'),
      })
      .strict(),
    z.object({ wait: minutes }).strict(),
    /** Go on only at this time of day. */
    z.object({ window: z.object({ from: clock, to: clock, timeZone }).strict() }).strict(),
    z.object({ approval: z.string().trim().min(1, 'say what is to be approved').max(300) }).strict(),
  ],
  { error: 'must be one of do, check, wait, window or approval, with what belongs to it' },
);
export type Step = z.output<typeof stepSchema>;

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

const PLACEHOLDER = /\{\{\s*([^}]*?)\s*\}\}/g;

export const bookSchema = z
  .object({
    name: z.string().trim().min(1, 'give it a name').max(80),
    description: z.string().trim().max(500).default(''),
    /** Where it runs. Empty: whoever starts it says where, or the alert does. */
    hosts: hostList.default([]),
    order: z.enum(['one-by-one', 'together']).default('one-by-one'),
    /** `required`: an administrator has to start it or let it start. */
    approval: z.enum(['none', 'required']).default('none'),
    inputs: z
      .array(
        z
          .object({
            name: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/i, 'must be one word'),
            label: z.string().trim().max(80).default(''),
            kind: z.enum(INPUT_KINDS).default('text'),
            default: z.string().max(300).default(''),
          })
          .strict(),
      )
      .max(8)
      .default([]),
    schedule: z
      .object({ days: z.array(z.enum(DAYS)).min(1, 'pick at least one day').transform((d) => DAYS.filter((x) => d.includes(x))), at: clock, timeZone, monthly: z.boolean().default(false) })
      .strict()
      .nullable()
      .default(null),
    /** Started by an alert of one of these rules, on the alert's host. */
    alert: z.object({ rules: z.array(z.string().min(1).max(100)).min(1, 'pick at least one rule').max(50), cooldown: minutes.default(30) }).strict().nullable().default(null),
    steps: z.array(stepSchema).min(1, 'it needs at least one step').max(30),
  })
  .strict()
  .superRefine((book, ctx) => {
    const known = new Set(book.inputs.map((i) => i.name));
    if (known.size < book.inputs.length) ctx.addIssue({ code: 'custom', path: ['inputs'], message: 'two inputs have the same name' });
    book.steps.forEach((step, i) => {
      if (!('with' in step)) return;
      for (const v of Object.values(step.with)) {
        for (const [, name] of String(v).matchAll(PLACEHOLDER)) {
          if (!known.has(name)) ctx.addIssue({ code: 'custom', path: ['steps', i], message: `{{${name}}} is not one of the inputs` });
        }
      }
      const schema = 'do' in step ? actionOf(step.do).args : CHECKS[step.check];
      // A placeholder can stand for a name or a number
      const tries = ['x', '100'].map((sample) => schema.safeParse(Object.fromEntries(Object.entries(step.with).map(([k, v]) => [k, typeof v === 'string' ? v.replace(PLACEHOLDER, sample) : v]))));
      if (tries.some((t) => t.success)) return;
      for (const issue of tries[0].error!.issues) ctx.addIssue({ code: 'custom', path: ['steps', i, 'with', ...issue.path.map(String)], message: issue.message });
    });
  });
export type Book = z.output<typeof bookSchema>;

export const scheduleDays = (s: NonNullable<Book['schedule']>): number[] => s.days.map((d) => DAYS.indexOf(d));

/** Fill in `{{input}}`. */
export function fill(given: Record<string, unknown>, inputs: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(given).map(([k, v]) => [k, typeof v === 'string' ? v.replace(PLACEHOLDER, (_, name: string) => inputs[name] ?? '') : v]));
}

/** Everything the steps do, for permissions and for what a host has to allow. */
export const actionsIn = (steps: Step[]): ActionId[] => [...new Set(steps.flatMap((s) => ('do' in s ? [s.do] : [])))];

/** As dangerous as the worst thing it does. */
export function dangerIn(steps: Step[]): Danger {
  const all = actionsIn(steps).map((a) => actionOf(a).danger);
  return all.includes('high') ? 'high' : all.includes('medium') ? 'medium' : 'low';
}
