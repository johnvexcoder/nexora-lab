import { listModels } from './chat';
import { postEvents, readArgs } from './http';
import { ProviderError, type Adapter, type Endpoint, type Message, type ToolCall, type Turn } from './types';

/** OpenAI and Grok, through the Responses API. Nothing is kept there: `store` is off. */

type Item = Record<string, any> & { type?: string };

function toInput(system: string, messages: Message[], print: string): Item[] {
  return [
    { role: 'system', content: system },
    ...messages.flatMap((m): Item[] => {
      if (m.role === 'user') return [{ role: 'user', content: m.context ? `${m.context}\n\n${m.text}` : m.text }];
      if (m.role === 'tools') return m.results.map((r) => ({ type: 'function_call_output', call_id: r.id, output: r.text }));
      // Without its encrypted content reasoning only refers to something that isn't stored
      if (m.print === print && Array.isArray(m.raw)) return (m.raw as Item[]).filter((i) => i.type !== 'reasoning' || i.encrypted_content);
      return [...(m.text ? [{ role: 'assistant', content: m.text }] : []), ...m.calls.map((c) => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.args ?? {}) }))];
    }),
  ];
}

/** Models that don't reason refuse to be asked for their reasoning. Which ones is only known from the refusal. */
const plain = new Set<string>();

export const responses: Adapter = {
  async turn(at, input): Promise<Turn> {
    const id = `${at.url} ${at.model}`;
    try {
      return await ask(at, input, !plain.has(id));
    } catch (err) {
      if (!(err instanceof ProviderError) || err.status !== 400 || plain.has(id) || !/encrypted|include|reasoning/i.test(err.detail)) throw err;
      plain.add(id);
      return ask(at, input, false);
    }
  },
  models: (at, signal) => listModels(at, signal),
};

async function ask(at: Endpoint, { system, tools, messages, print, signal, onText }: Parameters<Adapter['turn']>[1], reasoning: boolean): Promise<Turn> {
  const events = postEvents(
    `${at.url}/responses`,
    { authorization: `Bearer ${at.key}` },
    {
      model: at.model,
      stream: true,
      store: false,
      ...(reasoning && { include: ['reasoning.encrypted_content'] }),
      input: toInput(system, messages, print),
      ...(tools.length > 0 && { tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: false })) }),
    },
    signal,
  );
  const items: Item[] = [];
  let text = '';
  let final: Record<string, any> | null = null;
  for await (const e of events) {
    if (e.type === 'response.output_text.delta') {
      text += e.delta;
      onText?.(e.delta);
    } else if (e.type === 'response.output_item.done') items[e.output_index ?? items.length] = e.item;
    else if (e.type === 'response.completed' || e.type === 'response.incomplete') final = e.response;
    else if (e.type === 'response.failed' || e.type === 'error') throw new ProviderError(`The provider broke off: ${String(e.response?.error?.message ?? e.error?.message ?? e.message ?? 'no reason given').slice(0, 300)}`);
    // A server that doesn't stream answers with the whole response
    else if (e.object === 'response') final = e;
  }
  if (!final) throw new ProviderError('The answer broke off.');
  const output = (Array.isArray(final.output) && final.output.length > 0 ? (final.output as Item[]) : items).filter(Boolean);
  const parts = output.filter((i) => i.type === 'message').flatMap((i) => (i.content ?? []) as Array<{ type: string; text?: string; refusal?: string }>);
  const refused = parts.some((p) => p.type === 'refusal');
  const said = parts.map((p) => p.text ?? p.refusal ?? '').join('');
  if (!text && said) onText?.(said);
  const calls: ToolCall[] = output.filter((i) => i.type === 'function_call').map((i) => ({ id: i.call_id, name: i.name, ...readArgs(String(i.arguments ?? '')) }));
  const cut = final.status === 'incomplete';
  return {
    text: said || text,
    calls: cut ? [] : calls,
    raw: output,
    stop: cut ? (final.incomplete_details?.reason === 'content_filter' ? 'refusal' : 'length') : calls.length > 0 ? 'tools' : refused ? 'refusal' : 'end',
    usage: { input: final.usage?.input_tokens ?? 0, output: final.usage?.output_tokens ?? 0 },
  };
}
