import type { ThresholdMetric } from './alerts';

export type Capability = 'containers' | 'services' | 'updates' | 'power' | 'guests' | 'maintenance' | 'scripts' | 'terminal' | 'container-terminal';
export type OperatorState = 'ready' | 'agentless' | 'offline' | 'old' | 'off' | 'changed';
export type Danger = 'low' | 'medium' | 'high';

export type ActionId =
  | 'container.start' | 'container.stop' | 'container.restart'
  | 'stack.start' | 'stack.stop' | 'stack.restart'
  | 'service.start' | 'service.stop' | 'service.restart' | 'service.reload'
  | 'updates.check' | 'updates.install'
  | 'host.restart' | 'host.shutdown'
  | 'guest.start' | 'guest.shutdown' | 'guest.stop' | 'guest.restart'
  | 'docker.prune' | 'logs.rotate' | 'zfs.scrub' | 'script.run';

/* ── Hosts and actions ──────────────────────────────────────────────── */

export interface OperateContainer {
  name: string;
  image: string;
  running: boolean;
  health: string;
  /** Its compose project, or empty. */
  stack: string;
  manage: boolean;
  shell: boolean;
}

export interface OperateHost {
  /** Stays the same; `id` is the dashboard's and can change. */
  key: string;
  id: string;
  name: string;
  online: boolean;
  state: OperatorState;
  allow: Capability[];
  /** The package manager, or empty. */
  packages: string;
  terminalUser: string;
  pools: Array<{ name: string; health: string }>;
  scripts: string[];
  docker: boolean;
  /** `node` is the name of the host it runs on. */
  guest: { vmid: number; node: string; problem: string | null } | null;
  containers: OperateContainer[];
}

export interface HostService {
  name: string;
  description: string;
  state: string;
  manage: boolean;
}

export interface ActionRequest {
  host: string;
  action: ActionId;
  args: Record<string, string | number | boolean>;
}

export interface ActionPreview {
  label: string;
  host: string;
  danger: Danger;
  /** What it does to whom, one sentence each. */
  effect: string[];
  /** Why it can't be done right now. */
  problem: string | null;
}

export type OperationStatus = 'running' | 'ok' | 'failed' | 'unknown';

export interface Operation {
  id: string;
  action: ActionId;
  host: string;
  hostName: string;
  label: string;
  status: OperationStatus;
  message: string;
  exit: number | null;
  by: string;
  runId: number | null;
  createdAt: number;
  endedAt: number | null;
}

export interface OperationOutput {
  text: string;
  next: number;
  /** Something before this text is no longer kept. */
  skipped: boolean;
}

/* ── Updates ────────────────────────────────────────────────────────── */

export type UpdateSeverity = 'critical' | 'important' | 'moderate' | 'low';

export interface HostUpdateSummary {
  key: string;
  id: string;
  name: string;
  online: boolean;
  state: OperatorState;
  problem: string | null;
  canRestart: boolean;
  manager: string;
  checkedAt: number | null;
  pending: number;
  /** Null when its distribution doesn't say which ones are. */
  security: number | null;
  worst: UpdateSeverity | null;
  restart: boolean;
  busy: boolean;
}

export interface PackageUpdate {
  name: string;
  from: string;
  to: string;
  security: boolean;
  severity?: UpdateSeverity;
}

export interface HostUpdates {
  manager: string;
  packages: PackageUpdate[];
  tellsSecurity: boolean;
  restart: boolean;
  checkedAt: number;
}

export interface RolloutInput {
  stages: string[][];
  security: boolean;
  restart: boolean;
  watch: number;
}

/* ── Runbooks ───────────────────────────────────────────────────────── */

export type CheckId =
  | 'host.online' | 'host.back' | 'host.needsRestart' | 'updates.pending'
  | 'container.running' | 'container.healthy' | 'container.unhealthy'
  | 'service.running' | 'pool.healthy' | 'metric' | 'alerts.none';

export type StepArgs = Record<string, string | number | boolean>;
export type Step =
  | { do: ActionId; with: StepArgs; onFailure: 'stop' | 'continue' }
  | { check: CheckId; with: StepArgs; within?: number; otherwise: 'stop' | 'finish' }
  | { wait: number }
  | { window: { from: string; to: string; timeZone: string } }
  | { approval: string };

export type InputKind = 'container' | 'stack' | 'service' | 'pool' | 'script' | 'text';
export interface BookInput {
  name: string;
  label: string;
  kind: InputKind;
  default: string;
}

export type Day = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
export interface Schedule {
  days: Day[];
  at: string;
  timeZone: string;
  /** Only the first of these days in a month. */
  monthly: boolean;
}

export interface Book {
  name: string;
  description: string;
  hosts: string[];
  order: 'one-by-one' | 'together';
  approval: 'none' | 'required';
  inputs: BookInput[];
  schedule: Schedule | null;
  alert: { rules: string[]; cooldown: number } | null;
  steps: Step[];
}

export interface Runbook extends Book {
  id: string;
  /** Whether its schedule and its alerts start it. */
  enabled: boolean;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
  triggeredAt: number | null;
  nextRunAt: number | null;
  /** Why its triggers can't be switched on. */
  cannotEnable: string | null;
  lastRun?: { id: number; status: RunStatus; createdAt: number } | null;
}

/* ── Runs ───────────────────────────────────────────────────────────── */

export type RunStatus = 'approval' | 'running' | 'ok' | 'failed' | 'cancelled';
export type StepStatus = 'waiting' | 'running' | 'approval' | 'ok' | 'failed' | 'skipped';
export type LaneStatus = 'waiting' | 'running' | 'ok' | 'failed' | 'skipped';

export interface Run {
  id: number;
  runbookId: string | null;
  name: string;
  cause: 'manual' | 'schedule' | 'alert' | 'rollout';
  status: RunStatus;
  message: string;
  by: string;
  approvedBy: string | null;
  createdAt: number;
  endedAt: number | null;
  hosts: Array<{ key: string; name: string; status: LaneStatus }>;
}

export interface RunStep {
  status: StepStatus;
  startedAt?: number;
  endedAt?: number;
  message?: string;
  operation?: string;
}

export interface RunLane {
  host: string;
  name: string;
  status: LaneStatus;
  message?: string;
  steps: RunStep[];
}

export interface RunDetail extends Run {
  steps: string[];
  /** Hosts that go at the same time, one group after the other. */
  stages: RunLane[][];
}

export interface PlannedStep {
  label: string;
  now?: { is: 'yes' | 'no' | 'later'; says: string };
  effect?: string[];
  problem?: string;
}

export type Plan = Array<Array<{ host: string; name: string; steps: PlannedStep[] }>>;

/* ── Terminals ──────────────────────────────────────────────────────── */

export interface TerminalSession {
  id: string;
  host: string;
  hostName: string;
  container: string;
  login: string;
  by: string;
  ip: string;
  startedAt: number;
  endedAt: number | null;
  ending: string;
  recording: boolean;
}

/** An agent's operator, as Settings → Agents shows it. */
export interface OperatorInfo {
  state: OperatorState;
  allow: Partial<Record<Capability, string[]>>;
  terminalUser: string;
  fingerprint: string | null;
  changedTo: string | null;
}

export type { ThresholdMetric };
