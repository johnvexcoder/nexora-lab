import { formatMinutes, listNames, METRIC_LABEL, METRIC_UNIT, WEEK } from '@/lib/alerts';
import type {
  ActionId,
  Book,
  BookInput,
  Capability,
  CheckId,
  Day,
  InputKind,
  LaneStatus,
  OperateHost,
  OperationStatus,
  Run,
  RunStatus,
  Schedule,
  Step,
  StepArgs,
  StepStatus,
  ThresholdMetric,
  UpdateSeverity,
} from '@/types/operate';

/** Words for actions, runbooks and updates. What they do is decided in the Core. */

/* ── Actions and checks, as the editor offers them ──────────────────── */

export interface ArgDef {
  name: string;
  label: string;
  kind: InputKind | 'number' | 'flag' | 'metric' | 'op';
  start: string | number | boolean;
  hint?: string;
}

const named = (kind: InputKind, label: string): ArgDef[] => [{ name: 'name', label, kind, start: '' }];
const vmid: ArgDef[] = [{ name: 'vmid', label: 'VM or CT number', kind: 'number', start: 100, hint: 'The guest of the Proxmox host this runs on.' }];

export const ACTIONS: Record<ActionId, { label: string; group: string; needs: Capability; args: ArgDef[] }> = {
  'container.start': { label: 'Start a container', group: 'Containers', needs: 'containers', args: named('container', 'Container') },
  'container.stop': { label: 'Stop a container', group: 'Containers', needs: 'containers', args: named('container', 'Container') },
  'container.restart': { label: 'Restart a container', group: 'Containers', needs: 'containers', args: named('container', 'Container') },
  'stack.start': { label: 'Start a stack', group: 'Containers', needs: 'containers', args: [{ name: 'stack', label: 'Stack', kind: 'stack', start: '' }] },
  'stack.stop': { label: 'Stop a stack', group: 'Containers', needs: 'containers', args: [{ name: 'stack', label: 'Stack', kind: 'stack', start: '' }] },
  'stack.restart': { label: 'Restart a stack', group: 'Containers', needs: 'containers', args: [{ name: 'stack', label: 'Stack', kind: 'stack', start: '' }] },
  'service.start': { label: 'Start a service', group: 'Services', needs: 'services', args: named('service', 'Service') },
  'service.stop': { label: 'Stop a service', group: 'Services', needs: 'services', args: named('service', 'Service') },
  'service.restart': { label: 'Restart a service', group: 'Services', needs: 'services', args: named('service', 'Service') },
  'service.reload': { label: 'Reload a service', group: 'Services', needs: 'services', args: named('service', 'Service') },
  'updates.check': { label: 'Look for updates', group: 'Host', needs: 'updates', args: [] },
  'updates.install': { label: 'Install updates', group: 'Host', needs: 'updates', args: [{ name: 'security', label: 'Security updates only', kind: 'flag', start: true }] },
  'host.restart': { label: 'Restart the host', group: 'Host', needs: 'power', args: [] },
  'host.shutdown': { label: 'Shut down the host', group: 'Host', needs: 'power', args: [] },
  'guest.start': { label: 'Start a guest', group: 'Guests', needs: 'guests', args: vmid },
  'guest.shutdown': { label: 'Shut down a guest', group: 'Guests', needs: 'guests', args: vmid },
  'guest.stop': { label: 'Cut the power of a guest', group: 'Guests', needs: 'guests', args: vmid },
  'guest.restart': { label: 'Restart a guest', group: 'Guests', needs: 'guests', args: vmid },
  'docker.prune': { label: 'Clean up Docker', group: 'Maintenance', needs: 'maintenance', args: [{ name: 'all', label: 'Also every image no container uses', kind: 'flag', start: false }] },
  'logs.rotate': { label: 'Rotate logs', group: 'Maintenance', needs: 'maintenance', args: [{ name: 'days', label: 'Keep days of journal', kind: 'number', start: 30, hint: '0 keeps all of it.' }] },
  'zfs.scrub': { label: 'Scrub a ZFS pool', group: 'Maintenance', needs: 'maintenance', args: named('pool', 'Pool') },
  'script.run': { label: 'Run a script', group: 'Maintenance', needs: 'scripts', args: named('script', 'Script') },
};

export const CHECKS: Record<CheckId, { label: string; group: string; args: ArgDef[] }> = {
  'host.online': { label: 'The host is online', group: 'Host', args: [] },
  'host.back': { label: 'The host is back after its restart', group: 'Host', args: [] },
  'host.needsRestart': { label: 'Installed updates wait for a restart', group: 'Host', args: [] },
  'updates.pending': { label: 'There are updates', group: 'Host', args: [{ name: 'security', label: 'Security updates only', kind: 'flag', start: true }] },
  'alerts.none': { label: 'No alert is firing on the host', group: 'Host', args: [] },
  metric: {
    label: 'A value is above or below a limit',
    group: 'Host',
    args: [
      { name: 'metric', label: 'Value', kind: 'metric', start: 'cpu' },
      { name: 'op', label: 'Is', kind: 'op', start: 'below' },
      { name: 'value', label: 'Limit', kind: 'number', start: 80 },
    ],
  },
  'container.running': { label: 'A container is running', group: 'Containers', args: named('container', 'Container') },
  'container.healthy': { label: 'A container is running and healthy', group: 'Containers', args: named('container', 'Container') },
  'container.unhealthy': { label: 'A container is down or unhealthy', group: 'Containers', args: named('container', 'Container') },
  'service.running': { label: 'A service is running', group: 'Services', args: named('service', 'Service') },
  'pool.healthy': { label: 'A ZFS pool is healthy', group: 'Maintenance', args: named('pool', 'Pool') },
};

export const ACTION_IDS = Object.keys(ACTIONS) as ActionId[];
export const CHECK_IDS = Object.keys(CHECKS) as CheckId[];

export const startArgs = (defs: ArgDef[]): StepArgs => Object.fromEntries(defs.map((d) => [d.name, d.start]));

/** Ids by the group they are offered in, in order. */
export function grouped<Id extends string>(ids: Id[], groupOf: (id: Id) => string): Array<[string, Id[]]> {
  const out = new Map<string, Id[]>();
  for (const id of ids) out.set(groupOf(id), [...(out.get(groupOf(id)) ?? []), id]);
  return [...out];
}

/* ── Steps ──────────────────────────────────────────────────────────── */

export type StepKind = 'do' | 'check' | 'wait' | 'window' | 'approval';
export const STEP_KINDS: Array<{ kind: StepKind; label: string; hint: string }> = [
  { kind: 'check', label: 'Check', hint: 'Look at something before or after' },
  { kind: 'do', label: 'Do', hint: 'Change something on the host' },
  { kind: 'wait', label: 'Wait', hint: 'Give it a few minutes' },
  { kind: 'window', label: 'Wait for the hour', hint: 'Go on only at a certain time of day' },
  { kind: 'approval', label: 'Ask', hint: 'Go on once an administrator says so' },
];

export function kindOf(step: Step): StepKind {
  return 'do' in step ? 'do' : 'check' in step ? 'check' : 'wait' in step ? 'wait' : 'window' in step ? 'window' : 'approval';
}

export function newStep(kind: StepKind, timeZone: string): Step {
  switch (kind) {
    case 'do':
      return { do: 'container.restart', with: { name: '' }, onFailure: 'stop' };
    case 'check':
      return { check: 'host.online', with: {}, otherwise: 'stop' };
    case 'wait':
      return { wait: 5 };
    case 'window':
      return { window: { from: '02:00', to: '05:00', timeZone } };
    case 'approval':
      return { approval: '' };
  }
}

const PLACEHOLDER = /\{\{\s*([^}]*?)\s*\}\}/g;

/** The input a value consists of, or null when it is something else. */
export const inputIn = (value: unknown): string | null => /^\{\{\s*([^}]*?)\s*\}\}$/.exec(String(value))?.[1] ?? null;

function wordsOf(args: StepArgs, inputs: BookInput[]): Record<string, string> {
  const label = (name: string) => inputs.find((i) => i.name === name)?.label || name;
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v).replace(PLACEHOLDER, (_, name: string) => `‹${label(name)}›`)]));
}

/** What a step does, in a few words. The Core says it the same way in a run. */
export function describeStep(step: Step, inputs: BookInput[] = []): string {
  if ('wait' in step) return `Wait ${formatMinutes(step.wait)}`;
  if ('window' in step) return `Wait until it is between ${step.window.from} and ${step.window.to}`;
  if ('approval' in step) return `Ask: ${step.approval || '…'}`;
  const args = wordsOf(step.with, inputs);
  const name = args.name || args.stack || args.vmid || '…';
  if ('do' in step) {
    const [what, verb] = step.do.split('.');
    switch (step.do) {
      case 'updates.install':
        return step.with.security === true ? 'Install security updates' : 'Install all updates';
      case 'docker.prune':
        return step.with.all === true ? 'Remove all unused images' : 'Clean up Docker';
      case 'logs.rotate':
        return Number(step.with.days) > 0 ? `Trim logs to ${args.days} days` : 'Rotate logs';
      case 'zfs.scrub':
        return `Scrub pool ${name}`;
      case 'script.run':
        return `Run script ${name}`;
      case 'guest.stop':
        return `Cut the power of guest ${name}`;
      case 'updates.check':
      case 'host.restart':
      case 'host.shutdown':
        return ACTIONS[step.do].label;
      default:
        return `${verb === 'shutdown' ? 'Shut down' : verb[0].toUpperCase() + verb.slice(1)} ${what} ${name}`;
    }
  }
  switch (step.check) {
    case 'updates.pending':
      return step.with.security === true ? 'There are security updates' : 'There are updates';
    case 'container.running':
    case 'service.running':
      return `${name} is running`;
    case 'container.healthy':
      return `${name} is running and healthy`;
    case 'container.unhealthy':
      return `${name} is down or unhealthy`;
    case 'pool.healthy':
      return `Pool ${name} is healthy`;
    case 'metric': {
      const metric = step.with.metric as ThresholdMetric;
      const unit = METRIC_UNIT[metric] ?? '';
      return `${METRIC_LABEL[metric] ?? args.metric} is ${args.op} ${args.value}${unit === '%' ? '%' : unit && ` ${unit}`}`;
    }
    default:
      return CHECKS[step.check].label;
  }
}

/** What happens when a step doesn't work out, where that isn't the usual. */
export function describeOtherwise(step: Step): string | null {
  if ('do' in step) return step.onFailure === 'continue' ? 'goes on even if this fails' : null;
  if (!('check' in step)) return null;
  const parts = [step.within && `for up to ${formatMinutes(step.within)}`, step.otherwise === 'finish' && 'otherwise done'].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

/* ── When and where ─────────────────────────────────────────────────── */

export const DAYS: Day[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** Monday first, as people plan their week. */
export const PLANNED_DAYS: Day[] = [...DAYS.slice(1), DAYS[0]];
export const dayLabel = (d: Day): string => WEEK[DAYS.indexOf(d)];

export function describeSchedule(s: Schedule, here: string): string {
  const key = DAYS.filter((d) => s.days.includes(d)).join('');
  const names = PLANNED_DAYS.filter((d) => s.days.includes(d)).map(dayLabel);
  const days = s.monthly ? `The first ${listNames(names, 7)} of the month` : key === DAYS.join('') ? 'Every day' : key === 'montuewedthufri' ? 'Weekdays' : key === 'sunsat' ? 'Weekends' : `Every ${listNames(names, 7)}`;
  return `${days} at ${s.at}${s.timeZone === here ? '' : ` (${s.timeZone} time)`}`;
}

export const hereZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function newBook(): Book {
  return { name: '', description: '', hosts: [], order: 'one-by-one', approval: 'none', inputs: [], schedule: null, alert: null, steps: [] };
}

/** Just the book, as the API takes it. */
export function bookOf({ name, description, hosts, order, approval, inputs, schedule, alert, steps }: Book): Book {
  return { name, description, hosts, order, approval, inputs, schedule, alert, steps };
}

export interface Choice {
  value: string;
  hint?: string;
}

/** What can be picked for an input, going by what the chosen hosts report. */
export function choicesFor(kind: InputKind, hosts: OperateHost[]): Choice[] {
  const out = new Map<string, Set<string>>();
  const add = (value: string, host: OperateHost) => value && out.set(value, (out.get(value) ?? new Set()).add(host.name));
  for (const h of hosts) {
    if (kind === 'container') h.containers.filter((c) => c.manage).forEach((c) => add(c.name, h));
    if (kind === 'stack') h.containers.forEach((c) => add(c.stack, h));
    if (kind === 'pool') h.pools.forEach((p) => add(p.name, h));
    if (kind === 'script') h.scripts.forEach((s) => add(s, h));
  }
  return [...out].sort(([a], [b]) => a.localeCompare(b)).map(([value, on]) => ({ value, ...(hosts.length > 1 && { hint: listNames([...on]) }) }));
}

/* ── How it went ────────────────────────────────────────────────────── */

export type Tone = 'quiet' | 'busy' | 'good' | 'warn' | 'bad';

export const OPERATION_STATUS: Record<OperationStatus, { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'busy' },
  ok: { label: 'Done', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  unknown: { label: 'Not known', tone: 'warn' },
};
export const RUN_STATUS: Record<RunStatus, { label: string; tone: Tone }> = {
  approval: { label: 'Waits for approval', tone: 'warn' },
  running: { label: 'Running', tone: 'busy' },
  ok: { label: 'Done', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'quiet' },
};
export const STEP_STATUS: Record<StepStatus | LaneStatus, { label: string; tone: Tone }> = {
  waiting: { label: 'Not yet', tone: 'quiet' },
  running: { label: 'Running', tone: 'busy' },
  approval: { label: 'Waits for approval', tone: 'warn' },
  ok: { label: 'Done', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  skipped: { label: 'Skipped', tone: 'quiet' },
};

/** Who or what started a run. */
export function describeCause(run: Pick<Run, 'cause' | 'by' | 'approvedBy'>): string {
  const cause = { manual: `Started by ${run.by}`, rollout: `Rollout by ${run.by}`, schedule: 'Started on schedule', alert: 'Started by an alert' }[run.cause];
  return run.approvedBy && run.approvedBy !== run.by ? `${cause}, approved by ${run.approvedBy}` : cause;
}

/**
 * What a command printed, for reading: colours and cursor moves taken out,
 * and of a progress line that was drawn over and over only the last state.
 */
export function plainOutput(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[()*+].|\u001b[@-Z\\-_]/g, '')
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => line.slice(line.replace(/\r+$/, '').lastIndexOf('\r') + 1).replace(/\r+$/, ''))
    .join('\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

/* ── Updates ────────────────────────────────────────────────────────── */

export const SEVERITY_ORDER: UpdateSeverity[] = ['critical', 'important', 'moderate', 'low'];

/** How much goes down with a host: what runs in containers on it, and everything on the guests of a node. */
export function dependants(hosts: OperateHost[]): Map<string, number> {
  const own = (h: OperateHost) => h.containers.filter((c) => c.running).length;
  return new Map(hosts.map((h) => [h.key, own(h) + hosts.filter((g) => g.guest?.node === h.name).reduce((n, g) => n + 1 + own(g), 0)]));
}

/** Hosts in waves: a first one to see whether all is well, then the rest in growing groups. */
export function suggestStages(hosts: string[]): string[][] {
  if (hosts.length <= 1) return hosts.length === 0 ? [] : [hosts];
  const out = [hosts.slice(0, 1)];
  let at = 1;
  for (let size = Math.max(1, Math.ceil(hosts.length / 4)); at < hosts.length; size *= 2) {
    out.push(hosts.slice(at, at + size));
    at += size;
  }
  return out;
}
