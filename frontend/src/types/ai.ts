import type { AlertSeverity } from './alerts';
import type { ActionId, Danger } from './operate';

/* ── The copilot ────────────────────────────────────────────────────── */

export type CopilotState = 'off' | 'unconnected' | 'ready' | 'demo';

export interface CopilotInfo {
  state: CopilotState;
  may: { ask: boolean; manage: boolean };
  connection: { provider: ProviderId; label: string; model: string; local: boolean } | null;
  /** Whether it may read log lines. */
  logs: boolean;
  /** Suggestions that wait for somebody. */
  suggestions: number;
}

/** What somebody is looking at while asking. */
export interface PageContext {
  kind: 'host' | 'incident';
  id: string;
}

export interface ToolPart {
  type: 'tool';
  id: string;
  name: string;
  title: string;
  about: string;
  /** Still looking, until told otherwise. */
  running?: boolean;
  error: boolean;
  suggestion?: string;
}
export type AnswerPart = { type: 'text'; text: string } | ToolPart;
export type ChatMessage = { role: 'user'; text: string } | { role: 'assistant'; parts: AnswerPart[] };

export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: number;
}
export interface ChatDetail {
  id: string;
  title: string;
  messages: ChatMessage[];
  /** The last question has no answer yet. */
  unanswered: boolean;
}

export type ChatStop = 'end' | 'length' | 'refusal' | 'rounds';
export type ChatEvent =
  | { type: 'chat'; id: string }
  | { type: 'text'; delta: string }
  | { type: 'tool'; id: string; name: string; title: string; about: string }
  | { type: 'tool-done'; id: string; error: boolean; suggestion?: string }
  | { type: 'done'; stop: ChatStop }
  | { type: 'error'; message: string };

/* ── Suggestions ────────────────────────────────────────────────────── */

export interface Suggestion {
  id: string;
  kind: 'action' | 'runbook';
  host: string;
  hostName: string;
  action: ActionId | null;
  runbookId: string | null;
  label: string;
  reason: string;
  /** On whose behalf the AI was asked, and which AI. */
  by: string;
  source: string;
  status: 'open' | 'approved' | 'dismissed' | 'expired';
  decidedBy: string | null;
  decidedAt: number | null;
  /** The operation or the run it became. */
  outcome: string | null;
  createdAt: number;
  mayApprove: boolean;
  danger: Danger;
  effect: string[];
  problem: string | null;
  /** What has to be typed before it can be approved, because it can't be taken back. */
  confirm: string | null;
}

/* ── Incidents and the daily digest ─────────────────────────────────── */

export interface Hint {
  kind: 'depends' | 'together' | 'change' | 'repeats' | 'trend' | 'load' | 'log';
  weight: 'likely' | 'maybe' | 'note';
  text: string;
  at?: number;
  host?: string;
}

export interface IncidentSummary {
  text: string;
  model: string;
  createdAt: number;
  stale: boolean;
}

export interface IncidentInsight {
  hints: Hint[];
  summary: IncidentSummary | null;
  canWrite: boolean;
}

export interface Digest {
  day: string;
  from: number;
  to: number;
  hosts: { total: number; online: number; offline: string[] };
  downtime: Array<{ id: string; name: string; percent: number; minutes: number }>;
  incidents: Array<{ id: number; title: string; severity: AlertSeverity; openedAt: number; resolvedAt: number | null; hosts: string[] }>;
  changes: Array<{ ts: number; text: string }>;
  storage: Array<{ id: string; name: string; percent: number; perDay: number; fullInDays: number | null }>;
  updates: { pending: number; security: number; hosts: string[]; restart: string[] };
  intro: { text: string; model: string } | null;
}

/* ── Connections ────────────────────────────────────────────────────── */

export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'grok' | 'deepseek' | 'mistral' | 'groq' | 'openrouter' | 'nvidia' | 'ollama' | 'lmstudio' | 'vllm' | 'custom';

export interface AiProvider {
  id: ProviderId;
  label: string;
  about: string;
  kind: 'cloud' | 'local';
  url: string;
  ownUrl: boolean;
  key: 'required' | 'optional';
  keyUrl?: string;
  model?: string;
  free?: string;
  hint?: string;
}

export interface AiConnection {
  id: string;
  provider: ProviderId;
  name: string;
  url: string;
  model: string;
  hasKey: boolean;
  active: boolean;
  test: { ok: boolean; message: string; at: number; ms: number } | null;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectionInput {
  provider: ProviderId;
  name: string;
  url?: string;
  model: string;
  /** Left out: keep what is stored. */
  key?: string;
}

export interface AiModel {
  id: string;
  name?: string;
  free?: boolean;
}

export interface CopilotSettings {
  enabled: boolean;
  logs: boolean;
  suggestions: boolean;
  incidents: boolean;
  questionsPerDay: number;
  digest: boolean;
  digestHour: number;
  digestAi: boolean;
  digestChannels: string[];
}

export interface CopilotSettingsResponse {
  demo: boolean;
  settings: CopilotSettings;
  timeZone: string;
  channels: Array<{ id: string; name: string; kind: string; enabled: boolean }>;
  providers: AiProvider[];
  connections: AiConnection[];
  /** By connection, over the last 30 days. */
  usage: Record<string, { requests: number; input: number; output: number }>;
}

/* ── API tokens ─────────────────────────────────────────────────────── */

export type TokenScope = 'read' | 'logs' | 'respond' | 'act' | 'agent';

export interface ApiToken {
  id: string;
  name: string;
  /** How it begins, to tell it from others. */
  prefix: string;
  scopes: TokenScope[];
  owner: string;
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
  lastIp: string | null;
}

export interface TokensResponse {
  tokens: ApiToken[];
  scopes: Array<{ id: TokenScope; label: string; description: string; available: boolean }>;
}
