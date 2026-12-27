import crypto from 'node:crypto';
import { z } from 'zod';
import { getDb } from '../db/database';
import { decryptSecret, encryptSecret, sha256 } from '../security/crypto';
import { getEncryptionKey } from '../security/secrets';
import { PROVIDERS, adapterFor } from './providers';
import { PROVIDER_IDS, ProviderError, type Endpoint, type Message, type ModelInfo, type ProviderId } from './providers/types';
import { allSpecs } from './tools';
import { instructions } from './prompt';

/**
 * The AIs somebody connected. One of them is in use, and only one that has
 * just passed a real test: it had to use a tool and read what came back.
 */

const MAX_CONNECTIONS = 20;

const address = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && !u.search && !u.hash;
    } catch {
      return false;
    }
  }, 'write a full address like http://ollama.lan:11434/v1')
  .transform((v) => v.replace(/\/+$/, '').replace(/\/(chat\/completions|responses|models)$/, ''));

export const connectionSchema = z
  .object({
    provider: z.enum(PROVIDER_IDS),
    name: z.string().trim().max(60).default(''),
    url: address.optional(),
    model: z.string().trim().min(1, 'pick a model').max(200),
    /** Left out: keep what is stored. */
    key: z.string().trim().max(1_000).regex(/^[\x21-\x7e]*$/, 'a key has no spaces or special characters').optional(),
  })
  .strict();
export type ConnectionInput = z.output<typeof connectionSchema>;

export interface TestResult {
  ok: boolean;
  message: string;
  at: number;
  ms: number;
}

interface Row {
  id: string;
  provider: ProviderId;
  name: string;
  url: string;
  model: string;
  key: string | null;
  active: number;
  test: string | null;
  created_at: number;
  updated_at: number;
}

const show = (r: Row) => ({
  id: r.id, provider: r.provider, name: r.name, url: r.url, model: r.model, hasKey: r.key !== null, active: r.active === 1,
  test: r.test ? (JSON.parse(r.test) as TestResult) : null, createdAt: r.created_at, updatedAt: r.updated_at,
});
export type Connection = ReturnType<typeof show>;

const rowOf = (id: string) => getDb().prepare('SELECT * FROM ai_connections WHERE id = ?').get(id) as Row | undefined;

export function listConnections(): Connection[] {
  return (getDb().prepare('SELECT * FROM ai_connections ORDER BY active DESC, created_at').all() as Row[]).map(show);
}

export const getConnection = (id: string): Connection | null => {
  const row = rowOf(id);
  return row ? show(row) : null;
};

function endpointOf(r: Row): Endpoint {
  const key = r.key ? decryptSecret(r.key, getEncryptionKey()) : '';
  if (key === null) throw new ProviderError('The stored key can not be read any more. Enter it again.');
  return { provider: r.provider, url: r.url, model: r.model, key };
}

export const endpoint = (id: string): Endpoint | null => {
  const row = rowOf(id);
  return row ? endpointOf(row) : null;
};

/** The one in use. */
export function activeConnection(): (Connection & { endpoint: Endpoint }) | null {
  const row = getDb().prepare('SELECT * FROM ai_connections WHERE active = 1').get() as Row | undefined;
  return row ? { ...show(row), endpoint: endpointOf(row) } : null;
}

/** What a request with these settings goes to, before anything is stored. A key stays with the address it was given for. */
export function toEndpoint(input: Omit<ConnectionInput, 'name'>, stored?: string): Endpoint | string {
  const p = PROVIDERS[input.provider];
  const url = p.ownUrl ? input.url : p.url;
  if (!url) return 'Enter the address of the server.';
  const before = stored ? rowOf(stored) : undefined;
  let key = input.key ?? '';
  if (input.key === undefined && before?.key) {
    if (before.provider !== input.provider || before.url !== url) return p.key === 'required' ? 'Enter the key again: the address has changed.' : { provider: input.provider, url, model: input.model, key: '' };
    key = endpointOf(before).key;
  }
  if (p.key === 'required' && !key) return 'This provider needs an API key.';
  return { provider: input.provider, url, model: input.model, key };
}

/** Store settings, new or changed. A change has to pass the test again. */
export function saveConnection(input: ConnectionInput, id?: string, now = Date.now()): Connection | string | null {
  const before = id ? rowOf(id) : undefined;
  if (id && !before) return null;
  const at = toEndpoint(input, id);
  if (typeof at === 'string') return at;
  const db = getDb();
  if (!before && (db.prepare('SELECT COUNT(*) AS n FROM ai_connections').get() as { n: number }).n >= MAX_CONNECTIONS) return 'There are too many connections. Delete some first.';
  const name = input.name || PROVIDERS[input.provider].label;
  const same = before && before.provider === at.provider && before.url === at.url && before.model === at.model && endpointOf(before).key === at.key;
  const key = at.key ? encryptSecret(at.key, getEncryptionKey()) : null;
  const made = id ?? crypto.randomUUID();
  if (before) {
    db.prepare('UPDATE ai_connections SET provider = ?, name = ?, url = ?, model = ?, key = ?, test = ?, active = ?, updated_at = ? WHERE id = ?')
      .run(at.provider, name, at.url, at.model, key, same ? before.test : null, same ? before.active : 0, now, made);
  } else {
    db.prepare('INSERT INTO ai_connections (id, provider, name, url, model, key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(made, at.provider, name, at.url, at.model, key, now, now);
  }
  return getConnection(made);
}

export function deleteConnection(id: string): Connection | null {
  const gone = getConnection(id);
  if (gone) getDb().prepare('DELETE FROM ai_connections WHERE id = ?').run(id);
  return gone;
}

/** Use this one, or none. False when it has not passed its test. */
export function useConnection(id: string | null): boolean {
  const db = getDb();
  if (id !== null && !getConnection(id)?.test?.ok) return false;
  db.transaction(() => {
    db.prepare('UPDATE ai_connections SET active = 0').run();
    if (id !== null) db.prepare('UPDATE ai_connections SET active = 1 WHERE id = ?').run(id);
  })();
  return true;
}

export async function modelsOf(at: Endpoint, signal?: AbortSignal): Promise<ModelInfo[]> {
  const models = await adapterFor(at.provider).models(at, signal);
  return models.sort((a, b) => Number(b.free ?? false) - Number(a.free ?? false) || a.id.localeCompare(b.id));
}

/* ── The test ───────────────────────────────────────────────────────── */

/** Which model, instructions and tools an answer belongs to. */
export const printOf = (at: Endpoint, system: string, tools: unknown): string => sha256(JSON.stringify([at.provider, at.url, at.model, system, tools])).slice(0, 24);

const PROBE = {
  name: 'connection_test',
  description: 'Checks the connection. Returns a number for a word.',
  schema: { type: 'object', additionalProperties: false, properties: { word: { type: 'string', description: 'The word to look up.' } }, required: ['word'] },
};

/**
 * Everything a real question needs, in one go: the full instructions and all
 * tools (a model with too little room forgets the first of them, so the one it
 * has to use comes first), a tool call, and an answer made from its result.
 * Nothing about the lab is sent.
 */
export async function testEndpoint(at: Endpoint, signal?: AbortSignal): Promise<TestResult> {
  const started = Date.now();
  const outcome = (ok: boolean, message: string): TestResult => ({ ok, message, at: Date.now(), ms: Date.now() - started });
  const word = ['apple', 'river', 'candle', 'marble', 'saddle'][crypto.randomInt(5)];
  const number = String(crypto.randomInt(10_000, 99_999));
  const system = instructions({ timeZone: 'UTC', logs: true, suggestions: true });
  const tools = [PROBE, ...allSpecs()];
  const print = printOf(at, system, tools);
  const messages: Message[] = [{ role: 'user', text: `This is a test of the connection. Call the tool connection_test with the word "${word}". Then tell me the number it returns, and nothing else.` }];
  try {
    const { turn } = adapterFor(at.provider);
    const first = await turn(at, { system, tools, messages, print, signal });
    if (first.stop === 'refusal') return outcome(false, 'The model declined to answer.');
    const call = first.calls.find((c) => c.name === PROBE.name);
    if (!call) return outcome(false, 'It answers, but it did not use the tool it was asked to use. Nexora needs a model that can use tools. Pick another one; for a local model, also give it a longer context.');
    if (call.broken || (call.args as { word?: unknown } | null)?.word !== word) return outcome(false, 'It answers, but it uses tools with the wrong arguments. Pick another model.');
    messages.push(
      { role: 'assistant', text: first.text, calls: first.calls, raw: first.raw, print },
      { role: 'tools', results: first.calls.map((c) => ({ id: c.id, name: c.name, text: c === call ? `{"number": ${number}}` : 'Not needed for this test.', error: c !== call })) },
    );
    const second = await turn(at, { system, tools, messages, print, signal });
    if (!second.text.replace(/[\s,.]/g, '').includes(number)) return outcome(false, 'It used the tool, but could not say what came back. Pick another model.');
    return outcome(true, 'It answers and uses tools.');
  } catch (err) {
    if (signal?.aborted) throw err;
    if (!(err instanceof ProviderError)) console.error('[ai] connection test failed:', err instanceof Error ? err.message : err);
    return outcome(false, err instanceof ProviderError ? err.message : 'The test failed inside Nexora.');
  }
}

/** Test what is stored, and remember how it went for exactly these settings. */
export async function testConnection(id: string, signal?: AbortSignal): Promise<TestResult | null> {
  const before = rowOf(id);
  if (!before) return null;
  let result: TestResult;
  try {
    result = await testEndpoint(endpointOf(before), signal);
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    result = { ok: false, message: err.message, at: Date.now(), ms: 0 };
  }
  getDb().prepare('UPDATE ai_connections SET test = ?, active = CASE WHEN ? THEN active ELSE 0 END WHERE id = ? AND updated_at = ?').run(JSON.stringify(result), result.ok ? 1 : 0, id, before.updated_at);
  return result;
}

/* ── What it uses ───────────────────────────────────────────────────── */

export function noteUsage(connectionId: string, usage: { input: number; output: number }, now = Date.now()): void {
  const day = new Date(now).toISOString().slice(0, 10);
  getDb()
    .prepare(
      `INSERT INTO ai_usage (day, connection_id, requests, input, output) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT (day, connection_id) DO UPDATE SET requests = requests + 1, input = input + excluded.input, output = output + excluded.output`,
    )
    .run(day, connectionId, usage.input, usage.output);
}

/** The last 30 days, added up per connection. */
export function usageByConnection(now = Date.now()): Record<string, { requests: number; input: number; output: number }> {
  const since = new Date(now - 30 * 86_400_000).toISOString().slice(0, 10);
  const rows = getDb().prepare('SELECT connection_id AS id, SUM(requests) AS requests, SUM(input) AS input, SUM(output) AS output FROM ai_usage WHERE day > ? GROUP BY connection_id').all(since) as Array<{ id: string; requests: number; input: number; output: number }>;
  return Object.fromEntries(rows.map(({ id, ...u }) => [id, u]));
}
