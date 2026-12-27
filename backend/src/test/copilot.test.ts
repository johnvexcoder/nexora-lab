import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Endpoint, Message, ProviderId, TurnInput } from '../ai/providers/types';
import type { ServerRuntime } from '../types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-copilot-'));
const PASSWORD = 'Zq7!mN4pRt9W';
const KEY = 'sk-test-1234567890abcdefghij';
const DAY = 86_400_000;

let db: typeof import('../db/database');
let settings: typeof import('../security/settings');
let connections: typeof import('../ai/connections');
let copilot: typeof import('../ai/copilot');
let providers: typeof import('../ai/providers');
let chatAdapter: typeof import('../ai/providers/chat');
let httpModule: typeof import('../ai/providers/http');
let insight: typeof import('../ai/insight');
let digest: typeof import('../ai/digest');
let suggestions: typeof import('../ai/suggestions');
let demo: typeof import('../ai/demo');

const machine = (id: string, over: Partial<ServerRuntime> = {}): ServerRuntime =>
  ({
    spec: { id, name: id, hostname: `${id}.lan`, role: 'physical', os: 'Debian 13', ip: '192.0.2.7', cpuModel: 'Test', cpuCores: 4, ramTotalGb: 16, diskTotalGb: 100, description: '', profile: { containers: 0 } },
    status: 'online', cpu: 12, ramUsedGb: 4, diskUsedGb: 91, tempC: 44, netUpMbps: 1, netDownMbps: 2, load: 0.5, uptimeSeconds: 7_200, lastSeen: Date.now(), sensors: [], containers: [], ...over,
  }) as unknown as ServerRuntime;
const guest = machine('vm1');
(guest.spec as { parentId?: string }).parentId = 'nas';
const servers = [machine('nas'), machine('docker', { containers: [{ id: '1', name: 'plex', running: true, image: 'plex:latest' }] } as never), guest];
const provider = { getServers: () => servers, getServer: (id: string) => servers.find((s) => s.spec.id === id), getGlobalHealth: () => ({ activeAlerts: 0 }), getClusters: () => [], getNetwork: () => ({ nodes: [], links: [] }), getQuickStats: () => [] } as unknown as import('../providers/types').MetricsProvider;

/* ── A stand-in for providers ───────────────────────────────────────── */

interface Asked { path: string; headers: http.IncomingHttpHeaders; body: any; closed: boolean }
type Reply = (res: http.ServerResponse, asked: Asked) => void | Promise<void>;
let standIn: http.Server;
let ai = '';
let asked: Asked[] = [];
let replies: Reply[] = [];

const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Events cut into pieces of a few bytes, so that no event, line or letter arrives whole. */
const stream = (events: unknown[], o: { size?: number; done?: boolean; named?: boolean; type?: string } = {}): Reply => async (res) => {
  res.writeHead(200, { 'content-type': o.type ?? 'text/event-stream; charset=utf-8' });
  const all = Buffer.from(events.map((e) => `${o.named ? `event: ${(e as { type: string }).type}\r\n` : ''}data: ${JSON.stringify(e)}${o.named ? '\r\n\r\n' : '\n\n'}`).join('') + (o.done === false ? '' : 'data: [DONE]\n\n'));
  for (let i = 0; i < all.length; i += o.size ?? 7) {
    res.write(all.subarray(i, i + (o.size ?? 7)));
    if (i % 70 === 0) await later(0);
  }
  res.end();
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => (res) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const say = (text: string) => stream([{ choices: [{ delta: { role: 'assistant', content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 7 } }]);
const use = (name: string, args: unknown, id = 'c1') => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);

/** A model that does what the test of a connection asks for. */
const obedient = (o: { word?: string; number?: string } = {}): Reply => (res, { body }) => {
  const last = body.messages.at(-1);
  if (last.role !== 'tool') return use('connection_test', { word: o.word ?? /word "(\w+)"/.exec(last.content)![1] })(res, null as never);
  return say(o.number ?? `It is ${JSON.parse(last.content).number}.`)(res, null as never);
};

const SYSTEM = 'You help.';
const TOOLS = [{ name: 'look', description: 'Look.', schema: { type: 'object', properties: { at: { type: 'string' } } } }];
const at = (p: ProviderId, over: Partial<Endpoint> = {}): Endpoint => ({ provider: p, url: ai, model: 'm1', key: KEY, ...over });
const ask = (where: Endpoint, messages: Message[] = [{ role: 'user', text: 'Hi' }], over: Partial<TurnInput> = {}) => {
  let heard = '';
  return providers.adapterFor(where.provider).turn(where, { system: SYSTEM, tools: TOOLS, messages, print: 'p1', onText: (d) => (heard += d), ...over }).then((turn) => ({ ...turn, heard }));
};
const fails = async (p: Promise<unknown>, pattern: RegExp) => {
  const err = await p.then(() => null, (e: Error) => e);
  assert.ok(err, 'should have failed');
  assert.equal(err.constructor.name, 'ProviderError', String(err));
  assert.match(err.message, pattern);
  assert.ok(!err.message.includes(KEY), 'no key in an error');
};

/* ── Nexora ─────────────────────────────────────────────────────────── */

let server: http.Server;
let base = '';
interface Jar { cookie: string; csrf: string }
const jars: Record<string, Jar> = {};

async function call(method: string, p: string, body?: unknown, who = 'admin') {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', cookie: jars[who].cookie, 'x-csrf-token': jars[who].csrf }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function chat(body: unknown, who = 'admin', signal?: AbortSignal) {
  const res = await fetch(`${base}/api/ai/chat`, { method: 'POST', signal, headers: { 'content-type': 'application/json', cookie: jars[who].cookie, 'x-csrf-token': jars[who].csrf }, body: JSON.stringify(body) });
  if (!res.headers.get('content-type')?.includes('event-stream')) return { status: res.status, json: (await res.json()) as any, events: [] as any[], text: '' };
  const events = (await res.text()).split('\n\n').filter((e) => e.startsWith('data: ')).map((e) => JSON.parse(e.slice(6)) as any);
  return { status: res.status, json: null, events, text: events.filter((e) => e.type === 'text').map((e) => e.delta).join('') };
}

async function loginAs(username: string): Promise<Jar> {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }) });
  assert.equal(res.status, 200);
  const jar = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return { cookie: jar.join('; '), csrf: decodeURIComponent(jar.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '') };
}

async function stepUp(who: string): Promise<void> {
  const { sha256 } = await import('../security/crypto');
  const { noteStepUp } = await import('../security/session');
  noteStepUp(sha256(decodeURIComponent(/homelab_session=([^;]+)/.exec(jars[who].cookie)![1])));
}

const connect = async (over: Record<string, unknown> = {}) => {
  const r = await call('POST', '/api/ai/connections', { provider: 'custom', name: 'Home', url: ai, model: 'm1', key: KEY, ...over });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.connection as { id: string };
};

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: PASSWORD,
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '', SMTP_HOST: '',
  });
  db = await import('../db/database');
  settings = await import('../security/settings');
  connections = await import('../ai/connections');
  copilot = await import('../ai/copilot');
  providers = await import('../ai/providers');
  chatAdapter = await import('../ai/providers/chat');
  httpModule = await import('../ai/providers/http');
  insight = await import('../ai/insight');
  digest = await import('../ai/digest');
  suggestions = await import('../ai/suggestions');
  demo = await import('../ai/demo');
  const { bootstrapSecurity } = await import('../security/boot');
  const { createApp } = await import('../app');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  const { createPasswordHash } = await import('../security/crypto');
  db.getDb();
  bootstrapSecurity();
  server = http.createServer(createApp({ metrics: provider, notifications: new MockNotificationsProvider() }));
  standIn = http.createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (text += c));
    req.on('end', () => {
      const one: Asked = { path: req.url!, headers: req.headers, body: text ? JSON.parse(text) : null, closed: false };
      res.on('close', () => (one.closed = !res.writableFinished));
      asked.push(one);
      const reply = replies.length > 1 ? replies.shift()! : replies[0];
      void (reply ?? json(500, { error: 'nothing prepared' }))(res, one);
    });
  });
  for (const s of [server, standIn]) await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ai = `http://127.0.0.1:${(standIn.address() as AddressInfo).port}/v1`;
  jars.admin = await loginAs('admin');
  for (const [name, role] of [['viewer', 'VIEWER'], ['operator', 'OPERATOR'], ['other', 'OPERATOR']]) {
    const { hash, salt } = createPasswordHash(PASSWORD);
    db.getDb().prepare(`INSERT INTO users (id, username, role, password_hash, password_salt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)`).run(name, name, role, hash, salt);
    jars[name] = await loginAs(name);
  }
});

afterEach(() => {
  asked = [];
  replies = [];
});

after(async () => {
  for (const s of [server, standIn]) {
    s?.closeAllConnections();
    await new Promise<void>((r) => (s ? s.close(() => r()) : r()));
  }
  db?.closeDb?.();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('Claude', () => {
  const thinking = { type: 'thinking', thinking: '', signature: 'c2lnbmVk' };
  const answer = (over: { model?: string } = {}) => [
    { type: 'message_start', message: { id: 'x', model: over.model ?? 'm1', usage: { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 0, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'c2lnbmVk' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'ping' },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Ich schaue nach: 44 °C ' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '🔥' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'look', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"at": "n' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'as"}' } },
    { type: 'content_block_stop', index: 2 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 25 } },
    { type: 'message_stop' },
  ];

  it('reads an answer with reasoning, words and a tool call, however it is cut up', async () => {
    replies = [stream(answer(), { named: true, size: 3, done: false })];
    const t = await ask(at('anthropic'));
    assert.equal(t.text, 'Ich schaue nach: 44 °C 🔥');
    assert.equal(t.heard, t.text);
    assert.deepEqual(t.calls, [{ id: 't1', name: 'look', args: { at: 'nas' } }]);
    assert.equal(t.stop, 'tools');
    assert.deepEqual(t.usage, { input: 100, output: 25 });
    const [{ path: p, headers, body }] = asked;
    assert.equal(p, '/v1/messages');
    assert.equal(headers['x-api-key'], KEY);
    assert.equal(headers['anthropic-version'], '2026-10-21');
    assert.equal(headers.authorization, undefined);
    assert.equal(body.system, SYSTEM);
    assert.deepEqual(body.tools, [{ name: 'look', description: 'Look.', input_schema: TOOLS[0].schema }]);
    for (const refused of ['temperature', 'top_p', 'top_k', 'tool_choice', 'thinking', 'fallbacks']) assert.ok(!(refused in body), refused);
  });

  it('gives reasoning back unchanged, and only to where it came from', async () => {
    replies = [stream(answer(), { named: true, done: false })];
    const t = await ask(at('anthropic'));
    const history: Message[] = [
      { role: 'user', text: 'Hot?', context: '<context>' }, { role: 'assistant', text: t.text, calls: t.calls, raw: t.raw, print: 'p1' },
      { role: 'tools', results: [{ id: 't1', name: 'look', text: '44', error: false }] },
    ];
    await ask(at('anthropic'), history);
    const same = asked[1].body.messages;
    assert.deepEqual(same[0], { role: 'user', content: [{ type: 'text', text: '<context>' }, { type: 'text', text: 'Hot?' }] });
    assert.deepEqual(same[1].content, [thinking, { type: 'text', text: t.text }, { type: 'tool_use', id: 't1', name: 'look', input: { at: 'nas' } }]);
    assert.deepEqual(same[2], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '44' }] });
    await ask(at('anthropic'), history, { print: 'p2' });
    assert.deepEqual(asked[2].body.messages[1].content.map((b: any) => b.type), ['text', 'tool_use'], 'another model gets words only');
  });

  it('lets Anthropic fall back when a safety check declines, and keeps what came after the switch', async () => {
    replies = [stream([
      { type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: 'b2xk' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-4-8' } } },
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: 'Fine.' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }, { type: 'message_stop' },
    ], { named: true })];
    const t = await ask(at('anthropic', { model: 'claude-opus-5-5' }));
    assert.equal(asked[0].headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
    assert.equal(asked[0].body.fallbacks, 'default');
    assert.equal(t.heard, 'Fine.');
    assert.deepEqual((t.raw as any[]).map((b) => b.type), ['fallback', 'text']);
  });

  it('says when it is declined, cut short or broken off', async () => {
    const end = (reason: string) => stream([{ type: 'message_start', message: {} }, { type: 'message_delta', delta: { stop_reason: reason } }, { type: 'message_stop' }]);
    replies = [end('refusal'), end('max_tokens'), stream([{ type: 'message_start', message: {} }, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]), stream([{ type: 'message_start', message: {} }])];
    assert.equal((await ask(at('anthropic'))).stop, 'refusal');
    assert.equal((await ask(at('anthropic'))).stop, 'length');
    await fails(ask(at('anthropic')), /Overloaded/);
    await fails(ask(at('anthropic')), /broke off/);
  });
});

describe('ChatGPT and Grok', () => {
  const reasoning = { type: 'reasoning', id: 'r1', summary: [], encrypted_content: 'gAAAA' };
  const message = { type: 'message', id: 'm1', role: 'assistant', content: [{ type: 'output_text', text: 'Looking. ' }] };
  const fn = { type: 'function_call', id: 'f1', call_id: 'c9', name: 'look', arguments: '{"at":"nas"}' };
  const done = (output: unknown[], over = {}) => ({ type: 'response.completed', response: { object: 'response', status: 'completed', output, usage: { input_tokens: 50, output_tokens: 9 }, ...over } });

  it('reads an answer and sends the whole conversation, because nothing is stored there', async () => {
    replies = [stream([{ type: 'response.created', response: {} }, { type: 'response.output_text.delta', delta: 'Look' }, { type: 'response.output_text.delta', delta: 'ing. ' }, done([reasoning, message, fn])], { named: true })];
    const t = await ask(at('openai'));
    assert.equal(t.heard, 'Looking. ');
    assert.deepEqual(t.calls, [{ id: 'c9', name: 'look', args: { at: 'nas' } }]);
    assert.deepEqual(t.usage, { input: 50, output: 9 });
    const { body, headers, path: p } = asked[0];
    assert.equal(p, '/v1/responses');
    assert.equal(headers.authorization, `Bearer ${KEY}`);
    assert.equal(body.store, false);
    assert.ok(!('previous_response_id' in body));
    assert.deepEqual(body.input, [{ role: 'system', content: SYSTEM }, { role: 'user', content: 'Hi' }]);
    assert.deepEqual(body.tools[0], { type: 'function', name: 'look', description: 'Look.', parameters: TOOLS[0].schema, strict: false });

    const history: Message[] = [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: t.text, calls: t.calls, raw: [...(t.raw as any[]), { type: 'reasoning', id: 'r2' }], print: 'p1' }, { role: 'tools', results: [{ id: 'c9', name: 'look', text: '44', error: false }] }];
    await ask(at('openai'), history);
    assert.deepEqual(asked[1].body.input.slice(2), [reasoning, message, fn, { type: 'function_call_output', call_id: 'c9', output: '44' }], 'reasoning that is not in there would only point to something that is not stored');
    await ask(at('grok'), history, { print: 'p2' });
    assert.deepEqual(asked[2].body.input.slice(2, 4), [{ role: 'assistant', content: t.text }, { type: 'function_call', call_id: 'c9', name: 'look', arguments: '{"at":"nas"}' }]);
  });

  it('asks again without reasoning when the model has none, and remembers', async () => {
    replies = [json(400, { error: { message: 'Encrypted content is not supported with this model.' } }), stream([done([message])])];
    const where = at('openai', { model: 'plain' });
    assert.equal((await ask(where)).text, 'Looking. ');
    await ask(where);
    assert.deepEqual(asked.map((a) => a.body.include), [['reasoning.encrypted_content'], undefined, undefined]);
  });

  it('understands an answer in one piece, a refusal, and one that is cut short', async () => {
    replies = [
      json(200, done([message]).response), stream([done([{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }])]),
      stream([{ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [fn] } }]), stream([{ type: 'response.failed', response: { error: { message: 'Server trouble' } } }]),
    ];
    assert.equal((await ask(at('grok'))).heard, 'Looking. ');
    assert.equal((await ask(at('grok'))).stop, 'refusal');
    const cut = await ask(at('grok'));
    assert.deepEqual([cut.stop, cut.calls], ['length', []]);
    await fails(ask(at('grok')), /Server trouble/);
  });
});

describe('everything that speaks Chat Completions', () => {
  it('sends Gemini the signature of a tool call back', async () => {
    const extra = { google: { thought_signature: 'c2ln' } };
    replies = [stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'g1', type: 'function', extra_content: extra, function: { name: 'look', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }])];
    const t = await ask(at('gemini'));
    await ask(at('gemini'), [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: '', calls: t.calls, raw: t.raw, print: 'p1' }, { role: 'tools', results: [{ id: 'g1', name: 'look', text: '44', error: false }] }]);
    const [, , said, result] = asked[1].body.messages;
    assert.deepEqual(said.tool_calls[0].extra_content, extra);
    assert.deepEqual(result, { role: 'tool', tool_call_id: 'g1', content: '44' });
  });

  it('gives DeepSeek its reasoning back, and nobody else', async () => {
    replies = [stream([{ choices: [{ delta: { reasoning_content: 'Hm, ' } }] }, { choices: [{ delta: { reasoning_content: 'look.' } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'd1', function: { name: 'look', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }])];
    assert.equal(((await ask(at('deepseek'))).raw as any).reasoning_content, 'Hm, look.');
    const other = await ask(at('groq'));
    assert.ok(!('reasoning_content' in (other.raw as any)));
    assert.equal(other.heard, '', 'reasoning is not part of the answer');
  });

  it('tells several calls apart, whether they are numbered or not', async () => {
    const one = (index: number | undefined, id: string, name: string, args: string) => ({ index, id, function: { name, arguments: args } });
    replies = [
      stream([{ choices: [{ delta: { tool_calls: [one(0, 'a', 'look', '{"at":')] } }] }, { choices: [{ delta: { tool_calls: [{ index: 1, id: 'b', function: { name: 'look', arguments: '' } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '{"at":"y"}' } }] }, finish_reason: 'tool_calls' }] }]),
      stream([{ choices: [{ delta: { tool_calls: [one(0, 'a', 'look', '{"at":"x"}')] } }] }, { choices: [{ delta: { tool_calls: [one(0, 'b', 'look', '{"at":"y"}')] }, finish_reason: 'tool_calls' }] }]),
      stream([{ choices: [{ delta: { content: '', tool_calls: [one(undefined, 'a', 'look', '{"at":"x"}'), one(undefined, 'b', 'look', '{"at":"y"}')] }, finish_reason: 'tool_calls' }] }]),
    ];
    for (const p of ['openrouter', 'groq', 'mistral'] as const) assert.deepEqual((await ask(at(p))).calls.map((c) => [c.id, c.args]), [['a', { at: 'x' }], ['b', { at: 'y' }]], p);
    assert.ok(!('stream_options' in asked[2].body), 'Mistral does not know that');
  });

  it('does without what an older server does not know', async () => {
    replies = [json(400, { error: 'Unrecognized field: stream_options' }), say('Hello')];
    assert.equal((await ask(at('custom'))).text, 'Hello');
    assert.deepEqual(asked.map((a) => 'stream_options' in a.body), [true, false]);
  });

  it('sends no key where there is none, and takes an answer in one piece', async () => {
    replies = [json(200, { choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } })];
    const t = await ask(at('ollama', { key: '' }));
    assert.deepEqual([t.text, t.heard, t.stop, t.usage], ['Hello', 'Hello', 'end', { input: 5, output: 1 }]);
    assert.equal(asked[0].headers.authorization, undefined);
  });

  it('keeps the reasoning of local models out of the answer', () => {
    const run = (...parts: string[]) => {
      const f = new chatAdapter.ThinkFilter();
      return parts.map((p) => f.push(p)).join('') + f.end();
    };
    assert.equal(run('<think>secret plan</think>\n\nHello'), 'Hello');
    assert.equal(run('<th', 'ink>a', 'b</thi', 'nk>', '\n', 'Hel', 'lo'), 'Hello');
    assert.equal(run('a < b and <t', 'd>'), 'a < b and <td>');
    assert.equal(run('Hello <'), 'Hello <');
    assert.equal(run('<think>never ends'), '');
  });

  it('notices arguments that are not JSON', async () => {
    replies = [use('look', undefined as never), stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'look', arguments: '{"at": nas}' } }] }, finish_reason: 'tool_calls' }] }])];
    assert.deepEqual((await ask(at('custom'))).calls[0].args, {});
    assert.equal((await ask(at('custom'))).calls[0].broken, true);
  });
});

describe('when something is wrong with a provider', () => {
  it('says what to do about it, without repeating the key', async () => {
    replies = [
      json(401, { error: { message: `Incorrect API key provided: ${KEY}` } }), json(402, { error: { message: 'Insufficient Balance' } }), json(404, { error: { message: 'model "x" not found' } }),
      json(429, { message: 'Requests rate limit exceeded' }, { 'retry-after': '12' }), json(502, '<html><body>Bad gateway</body></html>', { 'content-type': 'text/html' }),
      (res) => { res.writeHead(302, { location: 'http://169.254.169.254/latest' }); res.end(); }, json(200, 'Welcome to nginx!'), stream([{ error: { message: 'Rate limited upstream' } }]), stream([]),
    ];
    await fails(ask(at('custom')), /refused the key/);
    await fails(ask(at('custom')), /no credit left/);
    await fails(ask(at('custom')), /no such model.*not found/);
    await fails(ask(at('custom')), /limit.*reached\. Try again in 12 seconds/);
    await fails(ask(at('custom')), /has a problem right now\.$/);
    await fails(ask(at('custom')), /somewhere else/);
    await fails(ask(at('custom')), /does not answer like an AI provider/);
    await fails(ask(at('custom')), /Rate limited upstream/);
    await fails(ask(at('custom')), /empty answer/);
    assert.equal(asked.length, 9, 'a redirect is not followed');
  });

  it('does not go where Nexora must not go', async () => {
    await fails(ask(at('custom', { url: 'http://169.254.169.254/v1' })), /does not send anything/);
    await fails(ask(at('custom', { url: 'http://[::ffff:169.254.169.254]/v1' })), /does not send anything/);
    await fails(ask(at('custom', { url: 'http://127.0.0.1:1/v1' })), /Nothing answers/);
  });

  it('stops asking when nobody waits any more', async () => {
    const stop = new AbortController();
    replies = [(res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n'); }];
    const heard = new Promise<void>((resolve) => void ask(at('custom'), undefined, { signal: stop.signal, onText: () => resolve() }).catch(() => undefined));
    await heard;
    stop.abort();
    for (let i = 0; i < 100 && !asked[0].closed; i++) await later(10);
    assert.ok(asked[0].closed);
  });

  it('lists only models one can talk to, free ones first', async () => {
    replies = [json(200, { data: [{ id: 'models/gemini-x' }, { id: 'text-embedding-3' }, { id: 'whisper-1' }, { id: 'a/b', supported_parameters: ['temperature'] }, { id: 'c/d:free', name: 'D', supported_parameters: ['tools'] }] })];
    assert.deepEqual(await connections.modelsOf(at('openrouter')), [{ id: 'c/d:free', name: 'D', free: true }, { id: 'gemini-x' }]);
    assert.equal(httpModule.explain(400, '').message, 'The provider refused the request.');
  });
});

describe('connections', () => {
  it('are for administrators who have just shown who they are', async () => {
    const body = { provider: 'custom', url: ai, model: 'm1' };
    assert.equal((await call('POST', '/api/ai/connections', body, 'operator')).status, 403);
    assert.equal((await call('POST', '/api/ai/connections', body)).json.error, 'step_up_required');
    await stepUp('admin');
    assert.equal((await call('GET', '/api/ai/settings', undefined, 'viewer')).status, 403);
    for (const bad of ['ftp://x/v1', 'http://user:pw@x/v1', 'nonsense', 'http://x/v1?key=1']) assert.equal((await call('POST', '/api/ai/connections', { ...body, url: bad })).status, 400, bad);
    assert.equal((await call('POST', '/api/ai/connections', { provider: 'openai', model: 'x' })).json.message, 'This provider needs an API key.');
    assert.equal((await call('POST', '/api/ai/connections', { provider: 'skynet', model: 'x' })).status, 400);
  });

  it('never show a key again, and store it encrypted', async () => {
    const { id } = await connect();
    const all = await call('GET', '/api/ai/settings');
    assert.ok(!JSON.stringify(all.json).includes(KEY));
    assert.equal(all.json.connections[0].hasKey, true);
    assert.ok(!all.json.providers.some((p: any) => 'adapter' in p));
    assert.ok(!(db.getDb().prepare('SELECT key FROM ai_connections WHERE id = ?').get(id) as { key: string }).key.includes(KEY));
    assert.ok(!JSON.stringify(db.getDb().prepare('SELECT * FROM audit_logs').all()).includes(KEY));
    assert.equal(connections.endpoint(id)!.key, KEY);
  });

  it('take a full address apart and send a key only to the address it was given for', async () => {
    const { id } = await connect({ url: `${ai}/chat/completions/` });
    assert.equal(connections.getConnection(id)!.url, ai);
    const moved = await call('PUT', `/api/ai/connections/${id}`, { provider: 'custom', name: 'Home', url: 'http://elsewhere.lan/v1', model: 'm1' });
    assert.equal(moved.json.connection.hasKey, false);
    replies = [json(200, { data: [] })];
    const kept = await connect();
    await call('POST', '/api/ai/models', { id: kept.id, provider: 'custom', url: ai, model: '' });
    await call('POST', '/api/ai/models', { id: kept.id, provider: 'custom', url: `${ai}/other`, model: '' });
    assert.deepEqual(asked.map((a) => a.headers.authorization), [`Bearer ${KEY}`, undefined]);
    for (const c of connections.listConnections()) connections.deleteConnection(c.id);
  });

  it('have to pass a real test before they can be used, and again after a change', async () => {
    const { id } = await connect();
    assert.equal((await call('POST', `/api/ai/connections/${id}/use`)).status, 409);
    replies = [say('I am fine, thanks!')];
    const chatty = await call('POST', `/api/ai/connections/${id}/test`);
    assert.deepEqual([chatty.json.test.ok, /did not use the tool/.test(chatty.json.test.message)], [false, true]);
    replies = [obedient({ word: 'wrong' })];
    assert.match((await call('POST', `/api/ai/connections/${id}/test`)).json.test.message, /wrong arguments/);
    replies = [obedient({ number: 'It is 7.' })];
    assert.match((await call('POST', `/api/ai/connections/${id}/test`)).json.test.message, /could not say what came back/);
    replies = [json(401, { error: { message: 'bad key' } })];
    assert.match((await call('POST', `/api/ai/connections/${id}/test`)).json.test.message, /refused the key/);
    assert.equal((await call('POST', `/api/ai/connections/${id}/use`)).status, 409);

    asked = [];
    replies = [obedient()];
    assert.deepEqual((await call('POST', `/api/ai/connections/${id}/test`)).json.test.ok, true);
    assert.equal(asked[0].body.tools[0].function.name, 'connection_test', 'first, so that a model with too little room forgets it');
    assert.ok(asked[0].body.tools.length > 10, 'with everything a real question needs');
    assert.ok(!/nas|docker\.lan|192\.0\.2/.test(JSON.stringify(asked[0].body.messages.slice(1))), 'nothing about the lab');
    assert.equal((await call('POST', `/api/ai/connections/${id}/use`)).status, 200);
    assert.equal(connections.activeConnection()!.id, id);

    const same = await call('PUT', `/api/ai/connections/${id}`, { provider: 'custom', name: 'Renamed', url: ai, model: 'm1' });
    assert.deepEqual([same.json.connection.active, same.json.connection.hasKey], [true, true], 'a new name changes nothing');
    const changed = await call('PUT', `/api/ai/connections/${id}`, { provider: 'custom', name: 'Renamed', url: ai, model: 'm2' });
    assert.deepEqual([changed.json.connection.active, changed.json.connection.test], [false, null]);
    replies = [obedient()];
    await call('POST', `/api/ai/connections/${id}/test`);
    await call('POST', `/api/ai/connections/${id}/use`);
  });
});

describe('the copilot', () => {
  const on = (over: Record<string, unknown> = {}) => call('PUT', '/api/ai/settings', { enabled: true, ...over });

  it('is off until somebody switches it on', async () => {
    assert.equal((await call('GET', '/api/ai')).json.state, 'off');
    assert.equal((await chat({ text: 'Hi' })).status, 409);
    assert.equal((await call('PUT', '/api/ai/settings', { enabled: true }, 'operator')).status, 403);
    assert.equal((await on()).status, 200);
    const s = (await call('GET', '/api/ai')).json;
    assert.deepEqual([s.state, s.connection.model], ['ready', 'm2']);
    assert.ok(!('endpoint' in s.connection) && !JSON.stringify(s).includes(KEY));
  });

  it('is not for viewers, whose questions would cost money', async () => {
    assert.equal((await chat({ text: 'Hi' }, 'viewer')).status, 403);
  });

  let id = '';
  it('looks things up, answers, and remembers the conversation', async () => {
    replies = [use('get_host', { host: 'nas' }), say('The nas is at 44 °C.')];
    const r = await chat({ text: 'How warm is the nas?', page: { kind: 'host', id: 'docker' }, timeZone: 'Asia/Manila' });
    assert.deepEqual(r.events.map((e) => e.type).filter((t, i, a) => t !== a[i - 1]), ['chat', 'tool', 'tool-done', 'text', 'done']);
    assert.equal(r.text, 'The nas is at 44 °C.');
    assert.deepEqual([r.events[1].name, r.events[1].about, r.events[2].error], ['get_host', 'nas', false]);
    id = r.events[0].id;
    const [first, second] = asked;
    assert.match(first.body.messages[1].content, /^<context>\nIt is .*Asia\/Manila.*\nThe person is looking at the page of the host docker\.[\s\S]*<\/context>\n\nHow warm is the nas\?$/);
    assert.equal(first.body.messages[0].content, second.body.messages[0].content, 'instructions stay the same');
    assert.match(second.body.messages.at(-1).content, /"temperatureC": 44/);

    const seen = (await call('GET', `/api/ai/chats/${id}`)).json;
    assert.equal(seen.title, 'How warm is the nas?');
    assert.deepEqual(seen.messages[0], { role: 'user', text: 'How warm is the nas?' }, 'without what was added for the model');
    assert.deepEqual(seen.messages[1].parts.map((p: any) => p.type), ['tool', 'text']);
    assert.equal(seen.messages.length, 2);

    asked = [];
    replies = [say('Yes.')];
    await chat({ chat: id, text: 'Is that normal?' });
    assert.deepEqual(asked[0].body.messages.map((m: any) => m.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
    const usage = (await call('GET', '/api/ai/settings')).json.usage;
    assert.deepEqual(Object.values(usage)[0], { requests: 3, input: 200, output: 14 });
  });

  it('keeps conversations to the person who had them', async () => {
    assert.equal((await call('GET', `/api/ai/chats/${id}`, undefined, 'operator')).status, 404);
    assert.equal((await chat({ chat: id, text: 'And?' }, 'operator')).status, 404);
    assert.equal((await call('DELETE', `/api/ai/chats/${id}`, undefined, 'operator')).status, 404);
    assert.deepEqual((await call('GET', '/api/ai/chats', undefined, 'operator')).json.chats, []);
    assert.equal((await call('DELETE', `/api/ai/chats/${id}`)).status, 200);
  });

  it('sees logs only when an administrator allows it', async () => {
    replies = [use('search_logs', { query: 'error' }), say('I can not.')];
    const r = await chat({ text: 'Any errors?' });
    assert.equal(r.events.find((e) => e.type === 'tool-done').error, true);
    assert.match(asked[1].body.messages.at(-1).content, /There is no tool "search_logs"/);
    assert.ok(!asked[0].body.tools.some((t: any) => t.function.name === 'search_logs'));
    assert.match(asked[0].body.messages[0].content, /no access to log lines/);
    await on({ logs: true });
    asked = [];
    replies = [say('Fine.')];
    await chat({ text: 'Any errors?' });
    assert.ok(asked[0].body.tools.some((t: any) => t.function.name === 'search_logs'));
    await on({ logs: false, suggestions: false });
    asked = [];
    await chat({ text: 'Restart plex' });
    assert.ok(!asked[0].body.tools.some((t: any) => t.function.name.startsWith('suggest_')));
    await on({ suggestions: true });
  });

  it('is told off, not crashed, by nonsense from a model', async () => {
    replies = [use('delete_everything', {}), stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'get_host', arguments: '{oops' } }] }, finish_reason: 'tool_calls' }] }]), use('get_host', { host: 'no-such-host' }), say('Sorry.')];
    const r = await chat({ text: 'Do something strange' });
    assert.deepEqual(r.events.filter((e) => e.type === 'tool-done').map((e) => e.error), [true, true, true]);
    assert.equal(r.text, 'Sorry.');
  });

  it('does not go round in circles for ever', async () => {
    replies = [use('get_overview', {})];
    const r = await chat({ text: 'Loop' });
    assert.equal(r.events.at(-1).stop, 'rounds');
    assert.ok(asked.length <= 14, String(asked.length));
    assert.match(asked[12].body.messages.at(-1).content, /That was the last lookup/);
  });

  it('keeps the question when the provider fails, and tries again', async () => {
    replies = [json(429, { error: { message: 'slow down' } })];
    const r = await chat({ text: 'Anybody there?' });
    assert.match(r.events.at(-1).message, /limit of this provider/);
    const failed = (await call('GET', `/api/ai/chats/${r.events[0].id}`)).json;
    assert.equal(failed.unanswered, true);
    asked = [];
    replies = [say('Now I am.')];
    assert.equal((await chat({ chat: r.events[0].id })).text, 'Now I am.');
    assert.equal(asked[0].body.messages.filter((m: any) => m.role === 'user').length, 1);
    // Asked for once more, the new answer takes the place of the old one
    replies = [say('Still here.')];
    assert.equal((await chat({ chat: r.events[0].id })).text, 'Still here.');
    assert.equal((await call('GET', `/api/ai/chats/${r.events[0].id}`)).json.messages.length, 2);
    assert.equal((await chat({})).status, 400);
  });

  it('stops when somebody presses Stop, and keeps what it had said', async () => {
    replies = [(res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"choices":[{"delta":{"content":"It began when"}}]}\n\n'); }];
    const stop = new AbortController();
    const res = await fetch(`${base}/api/ai/chat`, { method: 'POST', signal: stop.signal, headers: { 'content-type': 'application/json', cookie: jars.admin.cookie, 'x-csrf-token': jars.admin.csrf }, body: JSON.stringify({ text: 'Tell me a long story' }) });
    const reader = res.body!.getReader();
    let got = '';
    while (!got.includes('It began')) got += Buffer.from((await reader.read()).value!).toString();
    assert.equal((await chat({ text: 'Two at once' })).status, 409);
    stop.abort();
    for (let i = 0; i < 100 && !asked[0].closed; i++) await later(10);
    assert.ok(asked[0].closed, 'the provider is not kept busy');
    const chatId = /"id":"([\w-]+)"/.exec(got)![1];
    await later(30);
    const kept = (await call('GET', `/api/ai/chats/${chatId}`)).json;
    assert.deepEqual(kept.messages.at(-1).parts, [{ type: 'text', text: 'It began when' }]);
  });

  it('still answers in read-only mode, which nobody talks their way out of', async () => {
    settings.setSetting('security.readOnly', true);
    try {
      replies = [use('suggest_action', { host: 'docker', action: 'container.restart', args: { name: 'plex' }, reason: 'It hangs.' }), say('I can not.')];
      const r = await chat({ text: 'Restart plex' });
      assert.equal(r.events.find((e) => e.type === 'tool-done').error, true);
      assert.equal((await call('PUT', '/api/ai/settings', { logs: true, 'security.readOnly': false })).status, 423);
    } finally {
      settings.setSetting('security.readOnly', false);
    }
  });

  it('answers only so many questions a day', async () => {
    await on({ questionsPerDay: 1 });
    replies = [say('One.')];
    assert.equal((await chat({ text: 'One?' }, 'operator')).status, 200);
    assert.equal((await chat({ text: 'Two?' }, 'operator')).status, 429);
    assert.ok(copilot.takeQuestion('operator', Date.now() + DAY + 1), 'tomorrow again');
    await on({ questionsPerDay: 200 });
  });

  it('forgets nothing it was told about secrets: they never get that far', async () => {
    const { redact } = await import('../ai/redact');
    assert.ok(!redact(`Authorization: Bearer ${KEY}`).includes(KEY));
  });
});

describe('suggestions', () => {
  const put = () => suggestions.suggest({ kind: 'action', host: 'docker', hostName: 'docker', action: 'container.restart', args: { name: 'plex' }, runbookId: null, hosts: [] }, { label: 'Restart plex', reason: 'It hangs.', by: 'operator', source: 'Copilot', tell: false })!;

  it('need somebody who may do it', async () => {
    const s = put();
    assert.equal((await call('POST', `/api/ai/suggestions/${s.id}/approve`, {}, 'viewer')).status, 403);
    assert.equal((await call('POST', `/api/ai/suggestions/${s.id}/dismiss`, {}, 'viewer')).status, 403);
    const list = await call('GET', '/api/ai/suggestions?open=1', undefined, 'operator');
    assert.equal(list.json.suggestions[0].label, 'Restart plex');
  });

  it('stay open when the host can not do it, and can be turned down once', async () => {
    const s = put();
    const r = await call('POST', `/api/ai/suggestions/${s.id}/approve`, {}, 'operator');
    assert.equal(r.status, 409);
    assert.equal(suggestions.getSuggestion(s.id)!.status, 'open');
    assert.equal((await call('POST', `/api/ai/suggestions/${s.id}/dismiss`, {}, 'operator')).status, 200);
    assert.equal((await call('POST', `/api/ai/suggestions/${s.id}/dismiss`, {})).status, 409);
    assert.equal(suggestions.getSuggestion(s.id)!.decidedBy, 'operator');
  });

  it('show every step of a runbook with what the AI filled in, and are off once it changes', async () => {
    const { createBook, updateBook } = await import('../operate/runbooks');
    const { bookSchema } = await import('../operate/book');
    const book = bookSchema.parse({ name: 'Fresh start', inputs: [{ name: 'app', label: 'Container' }], steps: [{ do: 'container.restart', with: { name: '{{app}}' } }, { wait: 5 }, { do: 'host.restart', with: {} }] });
    const made = createBook(book, 'admin')!;
    const s = suggestions.suggest({ kind: 'runbook', host: '', hostName: 'docker', action: null, args: { app: 'plex' }, runbookId: made.id, hosts: ['docker'], version: made.updatedAt }, { label: 'Run "Fresh start"', reason: 'It hangs.', by: 'operator', source: 'Copilot', tell: false })!;
    const look = async () => (await call('GET', `/api/ai/suggestions/${s.id}`)).json.suggestion;
    const shown = await look();
    assert.deepEqual([shown.danger, shown.confirm], ['high', 'Fresh start']);
    assert.deepEqual(shown.effect.length, 4);
    assert.ok(shown.effect[0].endsWith(': plex') && shown.effect[1].includes('plex'), JSON.stringify(shown.effect));
    updateBook(made.id, { ...book, steps: book.steps.slice(0, 1) }, 'operator', made.updatedAt + 1);
    assert.match((await look()).problem, /changed after/);
    const r = await call('POST', `/api/ai/suggestions/${s.id}/approve`, {});
    assert.deepEqual([r.status, suggestions.getSuggestion(s.id)!.status], [409, 'open']);
    suggestions.decide(s.id, 'dismissed', 'admin');
  });
});

describe('what Nexora notices by itself', () => {
  const now = Date.now();
  const alert = (o: { incident: number | null; host?: string; rule?: string; at: number; resolved?: number | null; name?: string }) =>
    db.getDb().prepare(`INSERT INTO alerts (rule_id, rule_name, host, host_name, resource, severity, summary, started_at, fired_at, resolved_at, muted, incident_id, simulated) VALUES (?, ?, ?, ?, '', 'critical', 'Storage at 93%', ?, ?, ?, 0, ?, 0)`)
      .run(o.rule ?? 'r1', o.name ?? 'Storage full', o.host ?? 'nas', o.host ?? 'nas', o.at, o.at, o.resolved ?? null, o.incident);
  const incident = (at: number, title = 'Storage full on nas', resolved: number | null = null) =>
    Number(db.getDb().prepare(`INSERT INTO incidents (title, severity, status, opened_at, last_alert_at, resolved_at, simulated) VALUES (?, 'critical', ?, ?, ?, ?, 0)`).run(title, resolved ? 'resolved' : 'open', at, at, resolved).lastInsertRowid);
  const hints = async (id: number) => {
    const { getIncident } = await import('../alerts/incidents');
    return insight.hintsFor(provider, getIncident(id)!, { logs: true });
  };

  it('that the machine underneath has trouble too', async () => {
    const id = incident(now, 'Two hosts');
    alert({ incident: id, host: 'vm1', at: now, rule: 'r-vm' });
    alert({ incident: id, host: 'nas', at: now, rule: 'r-nas' });
    const [first] = await hints(id);
    assert.deepEqual([first.kind, first.weight, first.host], ['depends', 'likely', 'nas']);
    assert.match(first.text, /^vm1 runs on nas, which has trouble of its own/);
    db.getDb().prepare('UPDATE alerts SET resolved_at = ?').run(now);
  });

  it('that it comes back like clockwork, or just now and then', async () => {
    const id = incident(now);
    for (const h of [18, 12, 6]) alert({ incident: null, at: now - h * 3_600_000, resolved: now - h * 3_600_000 + 60_000, rule: 'even' });
    alert({ incident: id, at: now, rule: 'even' });
    assert.match((await hints(id)).find((h) => h.kind === 'repeats')!.text, /comes back about every 6h.*4 times so far/);
    const other = incident(now);
    for (const h of [100, 12]) alert({ incident: null, at: now - h * 3_600_000, resolved: now, rule: 'odd' });
    alert({ incident: other, at: now, rule: 'odd' });
    assert.match((await hints(other)).find((h) => h.kind === 'repeats')!.text, /fired 3 times in 30 days, the last time 12h/);
    db.getDb().prepare('UPDATE alerts SET resolved_at = ?').run(now);
  });

  it('how fast something grows', () => {
    const line = (perDay: number) => Array.from({ length: 50 }, (_, i) => ({ v: 50 + (perDay * i) / 8, ts: i * (DAY / 8) }));
    assert.ok(Math.abs(insight.slopePerDay(line(2))! - 2) < 1e-9);
    assert.equal(insight.slopePerDay(line(2).slice(0, 4)), null, 'too little to tell');
  });

  it('has an incident summarised, and says when that is out of date', async () => {
    const id = incident(now);
    alert({ incident: id, at: now, rule: 'sum' });
    replies = [say('**What happened** The storage filled up.')];
    const r = await call('POST', `/api/ai/incidents/${id}/summary`, {}, 'other');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.summary.text, r.json.summary.stale], ['**What happened** The storage filled up.', false]);
    assert.ok(!('tools' in asked[0].body), 'nothing to look up, so no tools');
    assert.match(asked[0].body.messages[1].content, /<facts>[\s\S]*Storage at 93%[\s\S]*<\/facts>/);
    alert({ incident: id, at: now, host: 'docker', rule: 'sum' });
    assert.equal((await call('GET', `/api/ai/incidents/${id}`)).json.summary.stale, true);
    assert.equal((await call('GET', `/api/alerts/incidents/${id}`)).json.summary.text, r.json.summary.text);
  });

  it('writes about new incidents by itself only when that is switched on', async () => {
    const { summariseNew } = await import('../ai/writer');
    db.getDb().exec('DELETE FROM incident_summaries; DELETE FROM alerts; DELETE FROM incidents');
    const id = incident(now - 10 * 60_000);
    alert({ incident: id, at: now - 10 * 60_000 });
    replies = [say('Summary.')];
    await summariseNew(provider, now);
    assert.equal(asked.length, 0);
    await call('PUT', '/api/ai/settings', { incidents: true });
    await summariseNew(provider, now - 9 * 60_000);
    assert.equal(asked.length, 0, 'not before it has settled');
    await summariseNew(provider, now);
    await summariseNew(provider, now);
    assert.equal(asked.length, 1, 'once');
    assert.equal(insight.summaryOf(id, { logs: true })!.text, 'Summary.');
    db.getDb().prepare(`UPDATE incidents SET status = 'resolved', resolved_at = ? WHERE id = ?`).run(now, id);
    await summariseNew(provider, now);
    assert.equal(asked.length, 2, 'and again when it is over');
  });
});

describe('the daily digest', () => {
  it('comes once a day, at the hour people picked', async () => {
    const at8 = new Date();
    at8.setHours(8, 1, 0, 0);
    assert.equal(await digest.digestIfDue(provider, at8.getTime()), false, 'off by default');
    settings.setSetting('digest.enabled', true);
    settings.setSetting('digest.lastSent', '');
    assert.equal(await digest.digestIfDue(provider, at8.getTime() - 2 * 60_000), false, 'too early');
    assert.equal(await digest.digestIfDue(provider, at8.getTime()), true);
    assert.equal(await digest.digestIfDue(provider, at8.getTime() + 3_600_000), false, 'only once');
    assert.equal(await digest.digestIfDue(provider, at8.getTime() + DAY), true);
    const days = (await call('GET', '/api/ai/digests')).json.days as string[];
    assert.equal(days.length, 2);
    const one = (await call('GET', `/api/ai/digests/${days[1]}`)).json.digest;
    assert.deepEqual([one.hosts.total, one.hosts.online, one.intro], [3, 3, null]);
  });

  it('says what matters in a few lines', () => {
    const d = { day: '2026-12-28', from: 0, to: 0, hosts: { total: 3, online: 2, offline: ['nas'] }, downtime: [{ id: 'nas', name: 'nas', percent: 90, minutes: 144 }], incidents: [{ id: 1, title: 'nas is offline', severity: 'critical', openedAt: 0, resolvedAt: null, hosts: ['nas'] }], changes: [], storage: [{ id: 'docker', name: 'docker', percent: 88, perDay: 2, fullInDays: 6 }], updates: { pending: 1, security: 1, hosts: ['docker'], restart: [] }, intro: null };
    const w = digest.inWords(d);
    assert.deepEqual([w.title, w.severity], ['Daily digest: 1 open incident', 'warning']);
    assert.match(w.text, /2 of 3 hosts are online\. Offline: nas\.\n1 incident, 1 still open:\n• nas is offline \(open\)\nNot there all the time: nas \(144 min\)\.\ndocker: storage at 88%, full in about 6 days at this rate\.\n1 update on 1 host, 1 for security\./);
  });

  it('gets a few words from the AI when asked to, and does without when that fails', async () => {
    settings.setSetting('digest.ai', true);
    replies = [say('All quiet.')];
    assert.equal((await digest.makeDigest(provider)).intro!.text, 'All quiet.');
    replies = [json(500, {})];
    assert.equal((await digest.makeDigest(provider)).intro, null);
  });
});

describe('secrets at rest', () => {
  it('are encrypted in the settings, and shown to nobody', async () => {
    const raw = () => (db.getDb().prepare(`SELECT value FROM settings WHERE key = 'security.smtpPassword'`).get() as { value: string }).value;
    db.getDb().prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('security.smtpPassword', 'from-before', 1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run();
    const { captureSnapshot, getSnapshot, restoreSnapshot } = await import('../services/snapshots');
    db.getDb().prepare(`INSERT INTO config_snapshots (id, name, created_at, data) VALUES ('old', 'old', 1, ?)`).run(JSON.stringify({ settings: { 'security.smtpPassword': 'from-before' } }));
    settings.sealSettings();
    assert.ok(!raw().includes('from-before'));
    assert.equal(settings.getSetting('security.smtpPassword'), 'from-before');
    assert.ok(!JSON.stringify(getSnapshot('old')).includes('from-before'), 'also out of old snapshots');
    assert.ok(!JSON.stringify((await call('GET', '/api/admin/settings')).json).includes('from-before'));
    const { id } = captureSnapshot('x', 'admin');
    assert.ok(!JSON.stringify(getSnapshot(id)).includes('from-before'));
    settings.setSetting('security.smtpPassword', 'newer');
    restoreSnapshot(id, 'admin');
    assert.equal(settings.getSetting('security.smtpPassword'), 'newer', 'a snapshot does not know it, so it keeps what is there');
  });

  it('move to a new key together', async () => {
    const { keyToFile, rotateSecrets } = await import('../security/secrets');
    const connection = connections.activeConnection()!;
    const env = process.env.SECRET_ENCRYPTION_KEY;
    assert.throws(() => rotateSecrets(), /Move it to a file first/);
    assert.equal(fs.statSync(keyToFile()).mode & 0o777, 0o600);
    delete process.env.SECRET_ENCRYPTION_KEY;
    try {
      assert.ok(rotateSecrets().reencrypted >= 2);
      assert.equal(connections.endpoint(connection.id)!.key, KEY);
      assert.equal(settings.getSetting('security.smtpPassword'), 'newer');
      assert.throws(() => keyToFile(), /not set/);
      process.env.SECRET_ENCRYPTION_KEY = 'not the one that is in use';
      assert.throws(() => keyToFile(), /holds another key/);
    } finally {
      process.env.SECRET_ENCRYPTION_KEY = env;
    }
  });
});

describe('the demo', () => {
  it('answers from real lookups and says that no AI was asked', async () => {
    const auth = { user: { id: 'admin', username: 'admin', name: '', role: 'ADMIN', twoFactorEnabled: false, disabled: false, mustChangePassword: false }, sessionId: '' } as const;
    for (const question of ['How is my lab?', 'Why is nas so hot?', 'Which storage fills up first?', 'What changed last night?', 'Any updates?', 'Errors in the logs?', 'incident #999', 'docker', 'restart plex']) {
      let heard = '';
      const messages = await demo.answerDemo({ auth, provider, timeZone: 'UTC', question, page: null, pace: 0, onEvent: (e) => e.type === 'text' && (heard += e.delta) });
      const last = messages.at(-1) as { text: string };
      assert.equal(heard, last.text, question);
      assert.match(last.text, /This is the demo/);
      assert.ok(!/undefined|NaN|\[object/.test(last.text), `${question}: ${last.text}`);
    }
  });
});
