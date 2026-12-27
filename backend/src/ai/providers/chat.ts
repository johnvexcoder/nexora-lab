import { getJson, postEvents, readArgs } from './http';
import { PROVIDERS } from './index';
import { ProviderError, type Adapter, type Endpoint, type Message, type ModelInfo, type ToolCall, type Turn } from './types';

/**
 * Everything that speaks OpenAI's Chat Completions: Gemini, DeepSeek, Mistral,
 * Groq, OpenRouter, NVIDIA, and models at home in Ollama, LM Studio or vLLM.
 * They agree on the outline and differ in the details handled here.
 */

type Json = Record<string, any>;

const headers = (at: Endpoint): Record<string, string> => (at.key ? { authorization: `Bearer ${at.key}` } : {});

function toMessages(system: string, messages: Message[], print: string): Json[] {
  return [
    { role: 'system', content: system },
    ...messages.flatMap((m): Json[] => {
      if (m.role === 'user') return [{ role: 'user', content: m.context ? `${m.context}\n\n${m.text}` : m.text }];
      if (m.role === 'tools') return m.results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.text }));
      if (m.print === print && m.raw) return [m.raw as Json];
      return [{ role: 'assistant', content: m.text, ...(m.calls.length > 0 && { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) }) }];
    }),
  ];
}

/** Servers that don't know `stream_options` say so once. */
const noUsage = new Set<string>();

export const chat: Adapter = {
  async turn(at, input): Promise<Turn> {
    try {
      return await ask(at, input, !noUsage.has(at.url));
    } catch (err) {
      if (!(err instanceof ProviderError) || ![400, 422].includes(err.status) || noUsage.has(at.url) || !/stream_options|include_usage|extra/i.test(err.detail)) throw err;
      noUsage.add(at.url);
      return ask(at, input, false);
    }
  },
  models: (at, signal) => listModels(at, signal),
};

/** Local models without a parser for it write their reasoning into the answer. */
export class ThinkFilter {
  private inside = false;
  private held = '';
  private begun = false;

  push(text: string): string {
    this.held += text;
    let out = '';
    for (;;) {
      const tag = this.inside ? '</think>' : '<think>';
      const at = this.held.indexOf(tag);
      if (at >= 0) {
        if (!this.inside) out += this.held.slice(0, at);
        this.held = this.held.slice(at + tag.length);
        this.inside = !this.inside;
        continue;
      }
      // The end may be the beginning of a tag
      let keep = Math.min(tag.length - 1, this.held.length);
      while (keep > 0 && !tag.startsWith(this.held.slice(-keep))) keep--;
      if (!this.inside) out += this.held.slice(0, this.held.length - keep);
      this.held = this.held.slice(this.held.length - keep);
      return this.trimmed(out);
    }
  }

  end(): string {
    return this.inside ? '' : this.trimmed(this.held);
  }

  /** No blank lines before the first word. */
  private trimmed(out: string): string {
    const text = this.begun ? out : out.trimStart();
    if (text) this.begun = true;
    return text;
  }
}

const plainText = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: Json) => (c?.type === 'text' ? String(c.text ?? '') : '')).join('') : '';

async function ask(at: Endpoint, { system, tools, messages, print, signal, onText }: Parameters<Adapter['turn']>[1], withUsage: boolean): Promise<Turn> {
  const provider = PROVIDERS[at.provider];
  const events = postEvents(
    `${at.url}/chat/completions`,
    headers(at),
    {
      model: at.model,
      stream: true,
      ...(withUsage && at.provider !== 'mistral' && { stream_options: { include_usage: true } }),
      ...(provider.maxTokens && { max_tokens: provider.maxTokens }),
      messages: toMessages(system, messages, print),
      ...(tools.length > 0 && { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })) }),
    },
    signal,
  );
  const filter = new ThinkFilter();
  const pending: Array<Json & { index: number; text: string }> = [];
  const thoughts: Json = {};
  const usage = { input: 0, output: 0 };
  let text = '';
  let reason = '';
  let seen = false;
  const say = (part: string) => {
    if (!part) return;
    text += part;
    onText?.(part);
  };
  for await (const e of events) {
    if (e.error) throw new ProviderError(`The provider broke off: ${String(e.error.message ?? e.error).slice(0, 300)}`);
    if (e.usage) Object.assign(usage, { input: e.usage.prompt_tokens ?? usage.input, output: e.usage.completion_tokens ?? usage.output });
    const choice = e.choices?.[0] as Json | undefined;
    if (!choice) continue;
    seen = true;
    if (choice.finish_reason) reason = choice.finish_reason;
    const d = (choice.delta ?? choice.message ?? {}) as Json;
    if (typeof d.reasoning_content === 'string') thoughts.reasoning_content = (thoughts.reasoning_content ?? '') + d.reasoning_content;
    if (Array.isArray(d.reasoning_details)) thoughts.reasoning_details = [...(thoughts.reasoning_details ?? []), ...d.reasoning_details];
    say(filter.push(plainText(d.content)));
    for (const [n, t] of ((d.tool_calls ?? []) as Json[]).entries()) {
      const index = typeof t.index === 'number' ? t.index : n;
      // Some number every call 0 and tell them apart by id only
      let call = pending.findLast((c) => c.index === index);
      if (!call || (t.id && call.id && t.id !== call.id)) pending.push((call = { index, text: '', name: '' }));
      if (t.id) call.id = t.id;
      if (t.function?.name && !call.name) call.name = t.function.name;
      if (t.extra_content) call.extra_content = t.extra_content;
      const args = t.function?.arguments;
      if (args !== undefined && args !== null) call.text += typeof args === 'string' ? args : JSON.stringify(args);
    }
  }
  if (!seen) throw new ProviderError('The provider sent an empty answer.');
  say(filter.end());
  const named = pending.filter((c) => c.name);
  const calls = named.map((c, i): ToolCall => ({ id: c.id || `call_${Date.now().toString(36)}_${i}`, name: c.name, ...readArgs(c.text) }));
  const stop: Turn['stop'] = reason === 'length' ? 'length' : reason === 'content_filter' ? 'refusal' : calls.length > 0 ? 'tools' : 'end';
  return {
    text: text.trimEnd(),
    calls: stop === 'tools' ? calls : [],
    raw: {
      role: 'assistant',
      content: text,
      ...(stop === 'tools' && { tool_calls: calls.map((c, i) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) }, ...(named[i].extra_content && { extra_content: named[i].extra_content }) })) }),
      // Only where the documentation asks for it: others refuse fields they don't know
      ...(provider.replay && thoughts[provider.replay] && { [provider.replay]: thoughts[provider.replay] }),
    },
    stop,
    usage,
  };
}

/** Not for conversations. */
const OTHER = /embed|whisper|tts|speech|transcri|moderation|dall-e|image|rerank|guard|ocr|realtime|sora|veo|imagen|lyria|aqa|davinci|babbage|parakeet|retriever/i;

export async function listModels(at: Endpoint, signal?: AbortSignal): Promise<ModelInfo[]> {
  const found = (await getJson(`${at.url}/models`, headers(at), signal)) as { data?: Json[]; models?: Json[] };
  const list = found.data ?? found.models ?? [];
  if (!Array.isArray(list)) return [];
  return list
    .filter((m) => typeof m?.id === 'string' && !OTHER.test(m.id) && (!Array.isArray(m.supported_parameters) || m.supported_parameters.includes('tools')))
    .map((m) => ({ id: (m.id as string).replace(/^models\//, ''), ...(typeof m.name === 'string' && { name: m.name }), ...(/:free$/.test(m.id) && { free: true }) }))
    .slice(0, 1_000);
}
