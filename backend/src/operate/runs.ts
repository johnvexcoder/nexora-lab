import { announceSystem } from '../alerts/deliver';
import { addEvent, firingAlerts, type AlertRow } from '../alerts/incidents';
import { currentOrNext, nextTime } from '../alerts/mutes';
import { simulated } from '../alerts/store';
import { getDb } from '../db/database';
import type { MetricsProvider } from '../providers/types';
import { pushApproval } from '../push/devices';
import { dispatchNotification } from '../services/notificationBus';
import { CHECKS, fill, scheduleDays, type Book, type Step } from './book';
import { actionOf, aim, effectOf, obstacleTo } from './catalog';
import { operateChanged } from './changes';
import { ask, labelOf } from './checks';
import { Hosts } from './hosts';
import { getOperation, halted, Refused, startOperation, type Actor } from './operations';
import { listBooks, noteTriggered, type Runbook } from './runbooks';

/** Runbooks at work: which host is at which step, and what starts them. */

const MIN = 60_000;
const TICK_MS = 1_000;
const TRIGGER_MS = 5_000;
const POLL_MS = 5_000;
/** A check whose answer isn't known yet gets this long, even without `within`. */
const PATIENCE_MS = 3 * MIN;
const APPROVAL_MS = 24 * 60 * MIN;
/** A schedule that was missed by more than this is left for the next time. */
const LATE_MS = 15 * MIN;
/** A runbook that alerts start more often than this in an hour makes things worse. */
const MAX_PER_HOUR = 10;
const KEEP_MS = 180 * 24 * 60 * MIN;

export type StepStatus = 'waiting' | 'running' | 'approval' | 'ok' | 'failed' | 'skipped';

export interface StepState {
  status: StepStatus;
  startedAt?: number;
  endedAt?: number;
  message?: string;
  operation?: string;
  /** When to look again. */
  next?: number;
}

export interface Lane {
  host: string;
  name: string;
  status: 'waiting' | 'running' | 'ok' | 'failed' | 'skipped';
  message?: string;
  steps: StepState[];
  /** When something was last changed on this host. */
  since: number;
}

export interface RunState {
  inputs: Record<string, string>;
  /** Hosts that go at the same time, one group after the other. */
  stages: Lane[][];
}

export type RunStatus = 'approval' | 'running' | 'ok' | 'failed' | 'cancelled';
export type Cause = 'manual' | 'schedule' | 'alert' | 'rollout';

export interface RunRow {
  id: number;
  runbook_id: string | null;
  name: string;
  cause: Cause;
  alert_id: number | null;
  status: RunStatus;
  message: string;
  steps: string;
  state: string;
  by: string;
  approved_by: string | null;
  created_at: number;
  ended_at: number | null;
}

export interface Run extends Omit<RunRow, 'steps' | 'state'> {
  steps: Step[];
  state: RunState;
}

const toRun = (r: RunRow): Run => ({ ...r, steps: JSON.parse(r.steps) as Step[], state: JSON.parse(r.state) as RunState });
const lanesOf = (run: Run) => run.state.stages.flat();
const over = (s: string) => s === 'ok' || s === 'failed' || s === 'skipped';

export function getRun(id: number): Run | null {
  const row = getDb().prepare('SELECT * FROM runs WHERE id = ? AND simulated = ?').get(id, simulated()) as RunRow | undefined;
  return row ? toRun(row) : null;
}

export function listRuns(o: { runbook?: string; before?: number; limit: number }): Run[] {
  const where = ['simulated = ?'];
  const params: unknown[] = [simulated()];
  if (o.runbook) {
    where.push('runbook_id = ?');
    params.push(o.runbook);
  }
  if (o.before) {
    where.push('id < ?');
    params.push(o.before);
  }
  return (getDb().prepare(`SELECT * FROM runs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...params, o.limit) as RunRow[]).map(toRun);
}

const openRuns = (): Run[] => (getDb().prepare(`SELECT * FROM runs WHERE status IN ('approval', 'running') AND simulated = ? ORDER BY id`).all(simulated()) as RunRow[]).map(toRun);

function save(run: Run): void {
  getDb().prepare('UPDATE runs SET status = ?, message = ?, state = ?, approved_by = ?, ended_at = ? WHERE id = ?').run(run.status, run.message, JSON.stringify(run.state), run.approved_by, run.ended_at, run.id);
  operateChanged();
}

export function stepLabel(step: Step, inputs: Record<string, string>): string {
  if ('do' in step) {
    const parsed = actionOf(step.do).args.safeParse(fill(step.with, inputs));
    return parsed.success ? actionOf(step.do).label(parsed.data) : step.do;
  }
  if ('check' in step) return labelOf(step.check, fill(step.with, inputs));
  if ('wait' in step) return `Wait ${step.wait} minute${step.wait === 1 ? '' : 's'}`;
  if ('window' in step) return `Wait until it is between ${step.window.from} and ${step.window.to}`;
  return step.approval;
}

/* ── Starting ───────────────────────────────────────────────────────── */

export interface StartInput {
  name: string;
  steps: Step[];
  /** Host keys; groups go one after the other. */
  stages: string[][];
  inputs: Record<string, string>;
  cause: Cause;
  runbookId?: string;
  alertId?: number;
  /** An administrator has to say yes first. */
  approval: boolean;
}

export const stagesOf = (order: Book['order'], hosts: string[]): string[][] => (order === 'together' ? [hosts] : hosts.map((h) => [h]));

/** What is still missing before it can start, or null. */
export function missingInput(book: Pick<Book, 'inputs'>, inputs: Record<string, string>): string | null {
  const empty = book.inputs.filter((i) => !(inputs[i.name] ?? '').trim());
  return empty.length > 0 ? `Fill in: ${empty.map((i) => i.label || i.name).join(', ')}.` : null;
}

export function withDefaults(book: Pick<Book, 'inputs'>, given: Record<string, string>): Record<string, string> {
  return Object.fromEntries(book.inputs.map((i) => [i.name, (given[i.name] ?? '').trim() || i.default]));
}

/** Where and with what a runbook would run, or why it can't. Without hosts it takes those it names. */
export function prepareRun(hosts: Hosts, book: Book, given: { hosts: string[]; inputs: Record<string, string> }): { inputs: Record<string, string>; stages: string[][] } | string {
  const wanted = given.hosts.length > 0 ? given.hosts : book.hosts;
  if (wanted.length === 0) return 'Pick the hosts it should run on.';
  const unknown = wanted.filter((k) => !hosts.get(k));
  if (unknown.length > 0) return `Not there any more: ${unknown.join(', ')}`;
  const inputs = withDefaults(book, given.inputs);
  return missingInput(book, inputs) ?? { inputs, stages: stagesOf(book.order, [...new Set(wanted.map((k) => hosts.get(k)!.key))]) };
}

export function startRun(hosts: Hosts, o: StartInput, by: Actor, now = Date.now()): Run {
  const lane = (key: string): Lane => ({ host: key, name: hosts.get(key)?.name ?? key, status: 'waiting', steps: o.steps.map(() => ({ status: 'waiting' })), since: 0 });
  const state: RunState = { inputs: o.inputs, stages: o.stages.filter((s) => s.length > 0).map((s) => s.map(lane)) };
  const { lastInsertRowid } = getDb()
    .prepare('INSERT INTO runs (runbook_id, name, cause, alert_id, status, steps, state, by, approved_by, created_at, simulated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(o.runbookId ?? null, o.name, o.cause, o.alertId ?? null, o.approval ? 'approval' : 'running', JSON.stringify(o.steps), JSON.stringify(state), by.username, null, now, simulated());
  const run = getRun(Number(lastInsertRowid))!;
  if (o.approval) tell(run, `${o.name} waits for approval`, 'warning');
  operateChanged();
  return run;
}

export function approveRun(id: number, by: string, now = Date.now()): boolean {
  const run = getRun(id);
  if (run?.status !== 'approval') return false;
  run.status = 'running';
  run.message = '';
  run.approved_by = by;
  for (const step of lanesOf(run).flatMap((l) => l.steps)) {
    if (step.status === 'approval') Object.assign(step, { status: 'ok', endedAt: now, message: `approved by ${by}` });
  }
  save(run);
  return true;
}

/** Stop after what is being done right now; that can't be called back. */
export function cancelRun(id: number, by: string, now = Date.now()): boolean {
  const run = getRun(id);
  if (!run || run.ended_at !== null) return false;
  end(run, 'cancelled', `cancelled by ${by}`, now);
  return true;
}

function end(run: Run, status: RunStatus, message: string, now: number): void {
  run.status = status;
  run.message = message;
  run.ended_at = now;
  for (const lane of lanesOf(run)) {
    if (over(lane.status)) continue;
    for (const s of lane.steps) if (!over(s.status)) Object.assign(s, { status: 'skipped', ...(s.operation && { message: 'not waited for' }) });
    lane.status = 'skipped';
  }
  save(run);
  if (status === 'failed') tell(run, `${run.name} failed`, 'warning');
  if (run.alert_id !== null) noteIncident(run, status === 'ok' ? 'finished' : status);
}

function tell(run: Run, title: string, severity: 'warning' | 'critical'): void {
  const hosts = lanesOf(run).map((l) => l.name);
  const text = [run.message, `Hosts: ${hosts.slice(0, 5).join(', ')}${hosts.length > 5 ? ` and ${hosts.length - 5} more` : ''}`].filter(Boolean).join('\n');
  const now = Date.now();
  dispatchNotification({ id: `ntf-${simulated() ? 'demo-' : ''}run-${run.id}-${run.status}-${now}`, title, message: text, severity, timestamp: now, read: false });
  if (run.status === 'approval') pushApproval({ title, body: text, path: `/runbooks/runs/${run.id}`, tag: `run-${run.id}` });
  // Whoever started it by hand is looking anyway
  if (run.cause !== 'manual' || run.status === 'approval') announceSystem(title, text, severity);
}

function noteIncident(run: Run, what: string): void {
  const row = getDb().prepare('SELECT incident_id FROM alerts WHERE id = ?').get(run.alert_id) as { incident_id: number | null } | undefined;
  if (row?.incident_id != null) addEvent(row.incident_id, 'run', Date.now(), `${run.name}: ${what}${run.message && what !== 'started' ? `, ${run.message}` : ''}`, 'Nexora');
}

/* ── Working through it ─────────────────────────────────────────────── */

const position = (lane: Lane) => lane.steps.findIndex((s) => !over(s.status));

/** Returns whether the lane got any further. */
async function advanceLane(run: Run, stage: Lane[], lane: Lane, hosts: Hosts, now: number): Promise<boolean> {
  const i = position(lane);
  if (i < 0) {
    lane.status = 'ok';
    return true;
  }
  const step = run.steps[i];
  const s = lane.steps[i];
  const { inputs } = run.state;
  const settle = (status: 'ok' | 'failed', message?: string): true => {
    Object.assign(s, { status, endedAt: Date.now(), message, next: undefined });
    return true;
  };
  const fail = (message: string): true => {
    settle('failed', message);
    if ('do' in step && step.onFailure === 'continue') return true;
    lane.status = 'failed';
    lane.message = message;
    for (const rest of lane.steps.slice(i + 1)) rest.status = 'skipped';
    return true;
  };
  const fresh = s.status === 'waiting';
  if (fresh) Object.assign(s, { status: 'running', startedAt: now });
  else if (s.next !== undefined && s.next > now) return false;
  lane.status = 'running';

  if ('do' in step) {
    if (!s.operation) {
      const t = aim(hosts, step.do, lane.host, fill(step.with, inputs));
      if (typeof t === 'string') return fail(t);
      try {
        s.operation = startOperation(t, { username: run.cause === 'manual' || run.cause === 'rollout' ? run.by : `${run.name} (runbook)` }, run.id, now).id;
      } catch (err) {
        if (err instanceof Refused) return fail(err.message);
        throw err;
      }
      return true;
    }
    const op = getOperation(s.operation);
    if (op?.status === 'running') return fresh;
    lane.since = op?.ended_at ?? now;
    return op?.status === 'ok' ? settle('ok', op.message) : fail(op?.message ?? 'There is no record of it any more.');
  }

  if ('check' in step) {
    const host = hosts.get(lane.host);
    if (!host) return fail('That host is not there any more.');
    const parsed = CHECKS[step.check].safeParse(fill(step.with, inputs));
    if (!parsed.success) return fail('The check makes no sense with what was filled in.');
    const answer = await ask(step.check, parsed.data, host, { since: lane.since, alertId: run.alert_id });
    if (answer.is === 'yes') return settle('ok', answer.says);
    const patience = Math.max(step.within ? step.within * MIN : 0, answer.is === 'later' ? PATIENCE_MS : 0);
    if (now - s.startedAt! < patience) {
      const news = s.message !== answer.says;
      Object.assign(s, { message: answer.says, next: now + POLL_MS });
      return fresh || news;
    }
    if (step.otherwise === 'finish' && answer.is === 'no') {
      settle('ok', `no: ${answer.says}; nothing more to do`);
      for (const rest of lane.steps.slice(i + 1)) rest.status = 'skipped';
      lane.message = answer.says;
      return true;
    }
    return fail(answer.says);
  }

  if ('wait' in step) return now - s.startedAt! >= step.wait * MIN ? settle('ok') : fresh;

  if ('window' in step) {
    const { from, to, timeZone } = step.window;
    const [h1, m1] = from.split(':').map(Number);
    const [h2, m2] = to.split(':').map(Number);
    const length = (h2 * 60 + m2 - h1 * 60 - m1 + 24 * 60) % (24 * 60) || 24 * 60;
    const period = currentOrNext({ startsAt: 0, endsAt: null, repeat: { days: [0, 1, 2, 3, 4, 5, 6], start: from, minutes: length, timeZone } }, now)!;
    if (period.from <= now) return settle('ok');
    s.next = Math.min(period.from, now + MIN);
    return fresh;
  }

  // One question for all hosts that go together, once all of them are here
  const here = stage.filter((l) => !over(l.status));
  if (here.every((l) => position(l) === i)) {
    for (const l of here) Object.assign(l.steps[i], { status: 'approval', startedAt: now });
    run.status = 'approval';
    tell(run, `${run.name} waits for approval: ${step.approval}`, 'warning');
    return true;
  }
  return fresh;
}

async function advance(run: Run, hosts: Hosts, now: number): Promise<void> {
  if (run.status === 'approval') {
    const waiting = lanesOf(run).flatMap((l) => l.steps).filter((s) => s.status === 'approval');
    const since = waiting.length > 0 ? Math.max(...waiting.map((s) => s.startedAt ?? 0)) : run.created_at;
    if (now - since > APPROVAL_MS) end(run, 'cancelled', 'nobody approved it within a day', now);
    return;
  }
  let changed = false;
  for (const stage of run.state.stages) {
    if (stage.every((l) => over(l.status))) {
      if (stage.some((l) => l.status === 'failed')) break;
      continue;
    }
    for (const lane of stage) {
      // Somebody may cancel it while we are asking a host
      while (!over(lane.status) && (run.status as RunStatus) === 'running' && getRun(run.id)?.ended_at === null && (await advanceLane(run, stage, lane, hosts, now))) changed = true;
    }
    if (!stage.every((l) => over(l.status))) {
      if (changed && getRun(run.id)?.ended_at === null) save(run);
      return;
    }
  }
  if (getRun(run.id)?.ended_at !== null) return;
  const failed = lanesOf(run).filter((l) => l.status === 'failed');
  if (failed.length === 0) end(run, 'ok', '', now);
  else end(run, 'failed', failed.map((l) => `${l.name}: ${l.message ?? 'failed'}`).slice(0, 3).join('; '), now);
}

/* ── Triggers ───────────────────────────────────────────────────────── */

function trigger(hosts: Hosts, now: number): void {
  for (const book of listBooks()) {
    if (!book.enabled) continue;
    if (book.schedule) onSchedule(book, hosts, now);
    if (book.alert) onAlerts(book, hosts, now);
  }
}

const system: Actor = { username: 'Nexora' };
const needsApproval = (book: Book) => book.approval === 'required';

export const nextRun = (book: Runbook, now: number): number | null =>
  book.enabled && book.schedule ? nextTime({ ...book.schedule, days: scheduleDays(book.schedule) }, now) : null;

function onSchedule(book: Runbook, hosts: Hosts, now: number): void {
  const due = nextTime({ ...book.schedule!, days: scheduleDays(book.schedule!) }, book.triggeredAt ?? now);
  if (due > now) return;
  noteTriggered(book.id, now);
  if (now - due > LATE_MS || openRuns().some((r) => r.runbook_id === book.id)) return;
  startRun(hosts, { name: book.name, steps: book.steps, stages: stagesOf(book.order, book.hosts), inputs: withDefaults(book, {}), cause: 'schedule', runbookId: book.id, approval: needsApproval(book) }, system, now);
}

function onAlerts(book: Runbook, hosts: Hosts, now: number): void {
  const db = getDb();
  const handled = db.prepare('SELECT 1 FROM runs WHERE runbook_id = ? AND alert_id = ?');
  const recent = db.prepare('SELECT state, created_at FROM runs WHERE runbook_id = ? AND alert_id IS NOT NULL AND created_at > ?');
  for (const alert of firingAlerts()) {
    if (alert.muted || alert.host === '' || !book.alert!.rules.includes(alert.rule_id)) continue;
    if (alert.fired_at < (book.triggeredAt ?? 0) || (book.hosts.length > 0 && !book.hosts.includes(alert.host))) continue;
    if (handled.get(book.id, alert.id)) continue;
    const inputs = inputsFrom(book, alert);
    const same = (recent.all(book.id, now - book.alert!.cooldown * MIN) as Array<{ state: string }>).some((r) => {
      const s = JSON.parse(r.state) as RunState;
      return s.stages.flat().some((l) => l.host === alert.host) && JSON.stringify(s.inputs) === JSON.stringify(inputs);
    });
    if (same || recent.all(book.id, now - 60 * MIN).length >= MAX_PER_HOUR) continue;
    const run = startRun(hosts, { name: book.name, steps: book.steps, stages: [[alert.host]], inputs, cause: 'alert', runbookId: book.id, alertId: alert.id, approval: needsApproval(book) }, system, now);
    noteIncident(run, run.status === 'approval' ? 'waits for approval' : 'started');
    const missing = missingInput(book, inputs);
    if (missing) end(run, 'failed', `The alert doesn't say everything it needs. ${missing}`, now);
  }
}

const inputsFrom = (book: Book, alert: AlertRow) =>
  withDefaults(book, Object.fromEntries(book.inputs.filter((i) => i.kind === 'container' && alert.resource).map((i) => [i.name, alert.resource])));

/* ── Dry run ────────────────────────────────────────────────────────── */

export interface PlannedStep {
  label: string;
  /** What a check says right now. */
  now?: { is: 'yes' | 'no' | 'later'; says: string };
  effect?: string[];
  /** Why it would fail right now. */
  problem?: string;
}

/** What would happen. Looks at the hosts, changes nothing. */
export async function planRun(hosts: Hosts, steps: Step[], stages: string[][], inputs: Record<string, string>): Promise<Array<Array<{ host: string; name: string; steps: PlannedStep[] }>>> {
  const lane = async (key: string) => {
    const host = hosts.get(key);
    const planned: PlannedStep[] = [];
    for (const step of steps) {
      const p: PlannedStep = { label: stepLabel(step, inputs) };
      planned.push(p);
      if (!host) p.problem = 'That host is not there any more.';
      else if ('do' in step) {
        const t = aim(hosts, step.do, key, fill(step.with, inputs));
        if (typeof t === 'string') p.problem = t;
        else {
          p.problem = obstacleTo(t) ?? undefined;
          p.effect = effectOf(t, hosts);
        }
      } else if ('check' in step) {
        const parsed = CHECKS[step.check].safeParse(fill(step.with, inputs));
        if (parsed.success) p.now = await ask(step.check, parsed.data, host, { since: 0 });
        else p.problem = 'The check makes no sense with what was filled in.';
      }
    }
    return { host: key, name: host?.name ?? key, steps: planned };
  };
  return Promise.all(stages.map((s) => Promise.all(s.map(lane))));
}

/* ── The loop ───────────────────────────────────────────────────────── */

export class RunEngine {
  private running: Promise<void> | null = null;
  private triggeredAt = 0;
  private prunedAt = 0;

  constructor(private readonly provider: MetricsProvider) {}

  start(): void {
    setInterval(() => void this.tick(), TICK_MS).unref();
  }

  /** One round. A slow round is not joined by a second one. */
  tick(now = Date.now()): Promise<void> {
    this.running ??= this.round(now)
      .catch((err) => console.error('[operate] runbooks failed:', err instanceof Error ? err.message : err))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async round(now: number): Promise<void> {
    // Everything stands still while Nexora must not change anything
    if (halted()) return;
    let hosts: Hosts | null = null;
    if (now - this.triggeredAt >= TRIGGER_MS) {
      this.triggeredAt = now;
      hosts = new Hosts(this.provider);
      trigger(hosts, now);
    }
    for (const run of openRuns()) {
      try {
        await advance(run, (hosts ??= new Hosts(this.provider)), now);
      } catch (err) {
        console.error(`[operate] run ${run.id} failed:`, err);
        end(run, 'failed', 'Nexora ran into a problem of its own. Its log says more.', now);
      }
    }
    if (now - this.prunedAt > 6 * 60 * MIN) {
      this.prunedAt = now;
      getDb().prepare('DELETE FROM runs WHERE ended_at IS NOT NULL AND created_at < ?').run(now - KEEP_MS);
    }
  }
}
