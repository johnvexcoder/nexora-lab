import http from 'node:http';
import https from 'node:https';
import { checkUrlAddress, guardedLookup, RefusedAddressError } from '../../security/outbound';
import { redact } from '../redact';
import { ProviderError } from './types';

/** Talking to a provider: one request, an answer that may come in pieces, and errors people understand. */

/** A local model may have to be loaded from disk first. */
const SILENCE_MS = 180_000;
const TOTAL_MS = 15 * 60_000;
const MAX_BYTES = 16 * 1024 * 1024;

interface Answer {
  type: string;
  body: AsyncIterable<Buffer>;
}

function open(url: string, o: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: unknown; signal?: AbortSignal; silenceMs?: number }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
      checkUrlAddress(target);
    } catch (err) {
      return reject(new ProviderError(err instanceof RefusedAddressError ? `This address ${err.message}.` : 'This is not a valid address.'));
    }
    const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(TOTAL_MS)]) : AbortSignal.timeout(TOTAL_MS);
    const payload = o.body === undefined ? undefined : Buffer.from(JSON.stringify(o.body));
    const req = (target.protocol === 'https:' ? https : http).request(
      target,
      {
        method: o.method,
        lookup: guardedLookup,
        signal,
        timeout: o.silenceMs ?? SILENCE_MS,
        headers: { accept: 'application/json, text/event-stream', 'user-agent': 'nexora-lab', ...o.headers, ...(payload && { 'content-type': 'application/json', 'content-length': String(payload.length) }) },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) return resolve({ type: res.headers['content-type'] ?? '', body: capped(res) });
        if (status >= 300 && status < 400) {
          res.destroy();
          return reject(new ProviderError('This address sends Nexora somewhere else. Enter the address it should use directly.', status));
        }
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => {
          if (text.length < 20_000) text += c;
        });
        const done = () => reject(explain(status, text, res.headers['retry-after']));
        res.on('end', done);
        res.on('error', done);
      },
    );
    req.on('timeout', () => req.destroy(new ProviderError('It did not answer in time.')));
    req.on('error', (err: NodeJS.ErrnoException) => reject(o.signal?.aborted ? err : unreachable(err)));
    req.end(payload);
  });
}

async function* capped(res: http.IncomingMessage): AsyncIterable<Buffer> {
  let total = 0;
  try {
    for await (const chunk of res as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > MAX_BYTES) throw new ProviderError('The answer was too long.');
      yield chunk;
    }
  } catch (err) {
    throw err instanceof ProviderError || (err as Error).name === 'AbortError' ? err : unreachable(err as NodeJS.ErrnoException);
  } finally {
    res.destroy();
  }
}

function unreachable(err: NodeJS.ErrnoException): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof RefusedAddressError) return new ProviderError(`This address ${err.message}.`);
  const why: Record<string, string> = {
    ECONNREFUSED: 'Nothing answers at this address. Is it running, and does it listen on the network?',
    ENOTFOUND: 'There is no such host.',
    EAI_AGAIN: 'The name of the host can not be looked up right now.',
    ECONNRESET: 'The connection was cut off.',
    ETIMEDOUT: 'It did not answer in time.',
    EHOSTUNREACH: 'The host can not be reached.',
    EPROTO: 'It does not speak HTTPS there. Try http:// instead.',
  };
  if (err.code && err.code in why) return new ProviderError(why[err.code]);
  if (err.name === 'TimeoutError') return new ProviderError('It took too long.');
  if (/CERT|SIGNED|ALTNAME/.test(err.code ?? '')) return new ProviderError(`Its certificate is not trusted (${err.code}).`);
  return new ProviderError(`The connection failed (${err.code ?? err.message}).`);
}

/** What providers write into errors, whichever shape they use. */
function messageIn(text: string): string {
  try {
    const found = JSON.parse(text) as unknown;
    const body = (Array.isArray(found) ? found[0] : found) as Record<string, any> | null;
    const said = body?.error?.message ?? (typeof body?.error === 'string' ? body.error : undefined) ?? body?.message ?? body?.detail;
    return typeof said === 'string' ? said : said === undefined ? '' : JSON.stringify(said);
  } catch {
    return /<html|<!doctype/i.test(text) ? '' : text;
  }
}

/** Providers repeat part of a key they refuse, so what they say is cleaned too. */
export function explain(status: number, text: string, retryAfter?: string): ProviderError {
  const detail = redact(messageIn(text)).replace(/\s+/g, ' ').trim().slice(0, 400);
  const wait = Number(retryAfter) > 0 ? ` Try again in ${Math.ceil(Number(retryAfter))} seconds.` : '';
  const what =
    status === 401 || status === 403 ? 'The provider refused the key.'
    : status === 402 ? 'There is no credit left with this provider.'
    : status === 404 ? 'There is no such model, or the address is wrong.'
    : status === 413 ? 'That was too much for this model.'
    : status === 429 ? `The limit of this provider is reached.${wait}`
    : status >= 500 ? 'The provider has a problem right now.'
    : 'The provider refused the request.';
  return new ProviderError(detail ? `${what} It says: ${detail}` : what, status, detail);
}

export async function getJson(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
  const { body } = await open(url, { method: 'GET', headers, signal, silenceMs: 20_000 });
  return parse(await all(body));
}

async function all(body: AsyncIterable<Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of body) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError('This address does not answer like an AI provider. Check the path, it often ends in /v1.');
  }
}

/** POST and hand over the events of the stream. A server that answers in one piece gives one event. */
export async function* postEvents(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): AsyncGenerator<Record<string, any>> {
  const answer = await open(url, { method: 'POST', headers, body, signal });
  if (!answer.type.includes('text/event-stream')) {
    yield parse(await all(answer.body)) as Record<string, any>;
    return;
  }
  const decoder = new TextDecoder();
  let rest = '';
  let data: string[] = [];
  const event = (): Record<string, any> | null => {
    const text = data.join('\n');
    data = [];
    if (!text || text === '[DONE]') return null;
    try {
      const found = JSON.parse(text) as unknown;
      return found !== null && typeof found === 'object' ? (found as Record<string, any>) : null;
    } catch {
      throw new ProviderError('The provider sent something that can not be read.');
    }
  };
  for await (const chunk of answer.body) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split(/\r\n|\n|\r(?!$)/);
    rest = lines.pop()!;
    for (const line of lines) {
      if (line === '') {
        const e = event();
        if (e) yield e;
      } else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
  if (rest.startsWith('data:')) data.push(rest.slice(rest[5] === ' ' ? 6 : 5).replace(/\r$/, ''));
  const last = event();
  if (last) yield last;
}

/** Arguments of a tool call, which arrive as text. Models without arguments to give send nothing. */
export function readArgs(text: string): { args: unknown; broken?: boolean } {
  if (!text.trim()) return { args: {} };
  try {
    return { args: JSON.parse(text) };
  } catch {
    return { args: {}, broken: true };
  }
}
