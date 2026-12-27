import { getJson, postEvents, readArgs } from './http';
import { ProviderError, type Adapter, type Endpoint, type Message, type ModelInfo, type ToolCall, type Turn } from './types';

/** Claude, through the Messages API. */

const VERSION = '2026-10-21';
const MAX_TOKENS = 16_000;
/** Models whose safety checks may decline a harmless question; Anthropic then retries it on the model it recommends. */
const FALLS_BACK = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;

type Block = Record<string, any> & { type: string };

const headers = (at: Endpoint) => ({ 'x-api-key': at.key, 'anthropic-version': VERSION });

/**
 * Reasoning is sealed to the conversation it belongs to, so an answer goes back
 * exactly as it came, or, when it came from another model, as plain words.
 */
function toMessages(messages: Message[], print: string): Array<{ role: 'user' | 'assistant'; content: Block[] }> {
  return messages.flatMap((m): Array<{ role: 'user' | 'assistant'; content: Block[] }> => {
    if (m.role === 'user') return [{ role: 'user', content: [...(m.context ? [{ type: 'text', text: m.context }] : []), { type: 'text', text: m.text }] }];
    if (m.role === 'tools') return [{ role: 'user', content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.text, ...(r.error && { is_error: true }) })) }];
    const content: Block[] = m.print === print && Array.isArray(m.raw) ? (m.raw as Block[]) : [...(m.text ? [{ type: 'text', text: m.text }] : []), ...m.calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} }))];
    return content.length > 0 ? [{ role: 'assistant', content }] : [];
  });
}

/** After a switch to another model in the middle, what the first one thought and asked for must not go back. */
function settle(blocks: Block[]): Block[] {
  const last = blocks.findLastIndex((b) => b.type === 'fallback');
  return last <= 0 ? blocks : blocks.filter((b, i) => i >= last || !['thinking', 'redacted_thinking', 'tool_use'].includes(b.type));
}

export const anthropic: Adapter = {
  async turn(at, { system, tools, messages, print, signal, onText }): Promise<Turn> {
    const fallback = FALLS_BACK.test(at.model);
    const events = postEvents(
      `${at.url}/messages`,
      { ...headers(at), ...(fallback && { 'anthropic-beta': 'server-side-fallback-2026-07-01' }) },
      {
        model: at.model,
        max_tokens: MAX_TOKENS,
        stream: true,
        cache_control: { type: 'ephemeral' },
        system,
        ...(tools.length > 0 && { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })) }),
        messages: toMessages(messages, print),
        ...(fallback && { fallbacks: 'default' }),
      },
      signal,
    );
    const blocks: Block[] = [];
    const json: string[] = [];
    const usage = { input: 0, output: 0 };
    let reason = '';
    let ended = false;
    const count = (u: Record<string, number | null> | undefined) => {
      if (!u) return;
      if (u.input_tokens != null) usage.input = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      if (u.output_tokens != null) usage.output = u.output_tokens;
    };
    for await (const e of events) {
      switch (e.type) {
        case 'message_start':
          count(e.message?.usage);
          break;
        case 'content_block_start':
          blocks[e.index] = { ...e.content_block };
          if (e.content_block.type === 'text' && e.content_block.text) onText?.(e.content_block.text);
          break;
        case 'content_block_delta': {
          const b = blocks[e.index];
          const d = e.delta;
          if (!b) break;
          if (d.type === 'text_delta') {
            b.text = (b.text ?? '') + d.text;
            onText?.(d.text);
          } else if (d.type === 'input_json_delta') json[e.index] = (json[e.index] ?? '') + d.partial_json;
          else if (d.type === 'thinking_delta') b.thinking = (b.thinking ?? '') + d.thinking;
          else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature;
          break;
        }
        case 'message_delta':
          reason = e.delta?.stop_reason ?? reason;
          count(e.usage);
          break;
        case 'message_stop':
          ended = true;
          break;
        case 'error':
          throw new ProviderError(`The provider broke off: ${String(e.error?.message ?? 'no reason given').slice(0, 300)}`);
      }
    }
    if (!ended) throw new ProviderError('The answer broke off.');
    const calls: ToolCall[] = [];
    for (const [i, b] of blocks.entries()) {
      if (b?.type !== 'tool_use') continue;
      const read = json[i] === undefined ? { args: b.input ?? {} } : readArgs(json[i]);
      b.input = read.args;
      calls.push({ id: b.id, name: b.name, ...read });
    }
    const raw = settle(blocks.filter(Boolean));
    const kept = new Set(raw.map((b) => b.id));
    return {
      text: raw.filter((b) => b.type === 'text').map((b) => b.text).join(''),
      calls: reason === 'tool_use' ? calls.filter((c) => kept.has(c.id)) : [],
      raw,
      stop: reason === 'tool_use' ? 'tools' : reason === 'refusal' ? 'refusal' : reason === 'max_tokens' || reason === 'model_context_window_exceeded' ? 'length' : 'end',
      usage,
    };
  },

  async models(at, signal): Promise<ModelInfo[]> {
    const { data } = (await getJson(`${at.url}/models?limit=1000`, headers(at), signal)) as { data?: Array<{ id: string; display_name?: string }> };
    return (data ?? []).map((m) => ({ id: m.id, name: m.display_name }));
  },
};
