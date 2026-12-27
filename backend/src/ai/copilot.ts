import { config } from '../config';
import { getDb } from '../db/database';
import { getBoolSetting, getIntSetting } from '../security/settings';
import { can, type AuthContext } from '../security/session';
import type { MetricsProvider } from '../providers/types';
import { activeConnection, noteUsage, printOf, type Connection } from './connections';
import { adapterFor } from './providers';
import type { Endpoint, Message, ToolCall } from './providers/types';
import { instructions } from './prompt';
import { runTool, TOOLS, toolsFor, type ToolName } from './tools';

/** The conversation with a model: it asks for tools, gets answers, until it has something to say. */

const MAX_ROUNDS = 12;
const MAX_CALLS = 8;

export type CopilotEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; id: string; name: string; title: string; about: string }
  | { type: 'tool-done'; id: string; error: boolean; suggestion?: string };

/* ── What is switched on ────────────────────────────────────────────── */

export const AI_SETTINGS = {
  /** Whether log lines may go to the AI. */
  logs: 'ai.logs',
  suggestions: 'ai.suggestions',
  /** Write a summary when an incident opens and when it is over. */
  incidents: 'ai.incidents',
  /** Questions one person may ask in 24 hours. */
  perDay: 'ai.questionsPerDay',
} as const;

export const copilotOn = (): boolean => config.mockMode || getBoolSetting('feature.ai_assistant');

/** The demo shows everything there is, with made-up logs. */
export const mayReadLogs = (): boolean => config.mockMode || getBoolSetting(AI_SETTINGS.logs);

/** `demo`: answered by Nexora itself, without any AI. */
export function copilotState(): { state: 'off' | 'unconnected' | 'ready' | 'demo'; connection: Connection | null } {
  if (config.mockMode) return { state: 'demo', connection: null };
  if (!copilotOn()) return { state: 'off', connection: null };
  const active = activeConnection();
  if (!active) return { state: 'unconnected', connection: null };
  const { endpoint: _secret, ...connection } = active;
  return { state: 'ready', connection };
}

/** Counted per person, so that nobody can run up somebody else's bill by accident. */
export function takeQuestion(userId: string, now = Date.now()): boolean {
  const db = getDb();
  db.prepare('DELETE FROM ai_questions WHERE at < ?').run(now - 86_400_000);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM ai_questions WHERE user_id = ?').get(userId) as { n: number };
  if (n >= getIntSetting(AI_SETTINGS.perDay, 200)) return false;
  db.prepare('INSERT INTO ai_questions (user_id, at) VALUES (?, ?)').run(userId, now);
  return true;
}

/* ── Conversation ───────────────────────────────────────────────────── */

/** What a lookup is about, for the line people see while it runs. */
export function aboutCall(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const one = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '');
  const parts = name === 'get_incident' ? [`#${one(a.number)}`] : [one(a.metric), one(a.hosts) || one(a.host), one(a.query) || one(a.search), one(a.action) || one(a.runbook), one(a.range) || one(a.from)];
  return parts.filter(Boolean).join(' · ').slice(0, 160);
}

export const titleOf = (name: string): string => (name in TOOLS ? TOOLS[name as ToolName].title : name);

export interface ConverseInput {
  auth: AuthContext;
  provider: MetricsProvider;
  timeZone: string;
  history: Message[];
  signal?: AbortSignal;
  onEvent?(e: CopilotEvent): void;
}

export type Stop = 'end' | 'length' | 'refusal' | 'rounds';

/** The suggestion a lookup left behind, if it did. */
export const suggestionIn = (name: string, text: string, error: boolean): string | undefined => (!error && name.startsWith('suggest_') ? /"suggestion": "([\w-]+)"/.exec(text)?.[1] : undefined);

/** Leave the model exactly what it may use, and what it is told about that. */
export function setup(auth: AuthContext, timeZone: string) {
  const logs = mayReadLogs() && can(auth, 'logs.view');
  const suggestions = getBoolSetting(AI_SETTINGS.suggestions) || config.mockMode;
  const tools = toolsFor(auth, { suggestions }).filter((t) => logs || t.name !== 'search_logs').map(({ name, description, schema }) => ({ name, description, schema }));
  return { tools, system: instructions({ timeZone, logs, suggestions }) };
}

/** What is said goes into `added`, only as whole exchanges, so that it can be kept when this fails halfway. */
export async function converse(active: { id: string; endpoint: Endpoint }, o: ConverseInput, added: Message[]): Promise<Stop> {
  const { endpoint: at } = active;
  const { system, tools } = setup(o.auth, o.timeZone);
  const print = printOf(at, system, tools);
  const adapter = adapterFor(at.provider);
  for (let round = 1; ; round++) {
    const turn = await adapter.turn(at, { system, tools, messages: [...o.history, ...added], print, signal: o.signal, onText: (delta) => o.onEvent?.({ type: 'text', delta }) });
    noteUsage(active.id, turn.usage);
    const said: Message = { role: 'assistant', text: turn.text, calls: turn.calls, raw: turn.raw, print };
    if (turn.stop !== 'tools') {
      added.push(said);
      return turn.stop;
    }
    const last = round >= MAX_ROUNDS;
    const results = await Promise.all(turn.calls.map((call, i) => answer(call, o, tools, i >= MAX_CALLS || round > MAX_ROUNDS)));
    // Said in the results, because everything before has to stay as it is
    if (last) results[results.length - 1].text += '\n\n(That was the last lookup. Answer now with what you have.)';
    added.push(said, { role: 'tools', results });
    if (round > MAX_ROUNDS) return 'rounds';
  }
}

async function answer(call: ToolCall, o: ConverseInput, offered: Array<{ name: string }>, tooMany: boolean) {
  o.onEvent?.({ type: 'tool', id: call.id, name: call.name, title: titleOf(call.name), about: aboutCall(call.name, call.args) });
  const { text, error } = tooMany
    ? { text: 'Too many lookups at once. Answer with what you have, or ask for less.', error: true }
    : call.broken
      ? { text: 'The arguments were not valid JSON. Try again.', error: true }
      : !offered.some((t) => t.name === call.name)
        ? { text: `There is no tool "${call.name.slice(0, 60)}".`, error: true }
        : await runTool({ provider: o.provider, auth: o.auth, timeZone: o.timeZone, source: 'Copilot', signal: o.signal }, call.name, call.args);
  const suggestion = suggestionIn(call.name, text, error);
  o.onEvent?.({ type: 'tool-done', id: call.id, error, ...(suggestion && { suggestion }) });
  return { id: call.id, name: call.name, text, error };
}
