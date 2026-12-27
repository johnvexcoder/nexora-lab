import crypto, { type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { signCommand } from '../security/agentPki';
import { agentStreams, type AgentChannel, type ChannelEvents } from '../services/agentStream';

/**
 * The Core's half of the conversation with an operator, the root process that
 * carries out actions on a host. The operator's half, and the reasons for all
 * of this, are in the agent's internal/operator/channel.go:
 *
 *   operator → Core  hello    {v, epk, id, sig}      one-time X25519 key, signed by the host's identity key
 *   Core → operator  request  {epk, cert, sig, box}  our one-time key and the sealed request, signed by the command key
 *
 * From then on both directions are AES-256-GCM. The agent in between, which
 * is not root, can neither read, change, replay nor invent a request.
 */

const HELLO = Buffer.from('nexora-operate-hello-v1\0');
const REQUEST = 'nexora-operate-request-v1';
const ANSWER_MS = 20_000;
const MAX_FRAME = 1 << 20;
const INPUT_CHUNK = 16 * 1024;

const b64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(512).transform((s) => Buffer.from(s, 'base64'));
const helloSchema = z.object({ v: z.literal(1), epk: b64, id: b64, sig: b64 });

export const resultSchema = z.object({
  ok: z.boolean(),
  exit: z.number().int().default(0),
  message: z.string().transform((m) => m.slice(0, 2_000)),
  data: z.unknown().optional(),
  unknown: z.boolean().default(false),
  endedAt: z.number().default(0),
});
export type OperatorResult = z.output<typeof resultSchema>;

export interface OperatorRequest {
  id: string;
  action: string;
  args?: Record<string, unknown>;
  /** For whom, for the host's own log. */
  by: string;
  attach?: boolean;
  offset?: number;
  /** Bytes of output it may send before `grant` allows more. */
  credit: number;
}

export interface SessionEvents {
  /** Why this host's identity key is not to be trusted, or null. */
  distrust(key: string): string | null;
  output?(data: Buffer): void;
  note?(data: unknown): void;
  result(result: OperatorResult): void;
  /**
   * It ended without a result. `sent` tells whether the request may have
   * reached the host; if not, nothing happened there.
   */
  lost(reason: string, sent: boolean): void;
}

export interface OperatorSession {
  input(data: Buffer): void;
  resize(cols: number, rows: number): void;
  grant(bytes: number): void;
  hangup(): void;
  close(): void;
}

class Half {
  private n = 0n;
  constructor(private readonly key: Buffer) {}

  private nonce(): Buffer {
    const b = Buffer.alloc(12);
    b.writeBigUInt64BE(this.n++, 4);
    return b;
  }

  seal(plain: Buffer): Buffer {
    const c = crypto.createCipheriv('aes-256-gcm', this.key, this.nonce());
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  }

  /** Throws on anything that was tampered with, repeated or left out. */
  open(box: Buffer): Buffer {
    if (box.length < 16) throw new Error('short frame');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, this.nonce(), { authTagLength: 16 });
    d.setAuthTag(box.subarray(box.length - 16));
    return Buffer.concat([d.update(box.subarray(0, box.length - 16)), d.final()]);
  }
}

const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

function publicKey(prefix: Buffer, raw: Buffer): KeyObject {
  if (raw.length !== 32) throw new Error('unexpected key');
  return crypto.createPublicKey({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki' });
}

/** How a host's identity key is shown, here and by `nexora-agent operator status`. */
export function keyFingerprint(key: string): string {
  const sum = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').toUpperCase();
  return sum.slice(0, 32).match(/.{4}/g)!.join('-');
}

type Opener = (events: ChannelEvents) => AgentChannel | null;

/**
 * Ask the operator behind an agent for something. Events may come before this
 * returns, but never after `result` or `lost`.
 */
export function converse(agentId: string, request: OperatorRequest, events: SessionEvents, open: Opener = (e) => agentStreams.openChannel(agentId, e)): OperatorSession {
  let keys: { out: Half; in: Half } | null = null;
  let answered = false;
  let over = false;
  let channel: AgentChannel | null = null;

  const end = (tell: () => void): void => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    channel?.close();
    tell();
  };
  const lose = (reason: string) => end(() => events.lost(reason, keys !== null));
  // Only until it speaks: a job may be quiet for hours
  const timer = setTimeout(() => lose('The host did not answer.'), ANSWER_MS);

  const greet = (raw: Buffer): void => {
    const hello = helloSchema.parse(JSON.parse(raw.toString('utf8')));
    if (!crypto.verify(null, Buffer.concat([HELLO, hello.epk]), publicKey(ED25519_SPKI, hello.id), hello.sig)) throw new Error('bad signature');
    const distrust = events.distrust(hello.id.toString('base64'));
    if (distrust) return lose(distrust);

    const mine = crypto.generateKeyPairSync('x25519');
    const epk = mine.publicKey.export({ type: 'spki', format: 'der' }).subarray(X25519_SPKI.length);
    const secret = crypto.diffieHellman({ privateKey: mine.privateKey, publicKey: publicKey(X25519_SPKI, hello.epk) });
    const salt = crypto.createHash('sha256').update(hello.epk).update(epk).digest();
    const derive = (side: string) => new Half(Buffer.from(crypto.hkdfSync('sha256', secret, salt, `nexora-operate-v1 ${side}`, 32)));
    const out = derive('core');
    const box = out.seal(Buffer.from(JSON.stringify({ ...request, args: request.args ?? {} })));
    const { cert, signature } = signCommand(
      Buffer.concat([Buffer.from(`${REQUEST}\0${agentId}\0`), hello.epk, epk, crypto.createHash('sha256').update(box).digest()]),
    );
    keys = { out, in: derive('operator') };
    channel!.send(Buffer.from(JSON.stringify({ epk: epk.toString('base64'), cert: cert.toString('base64'), sig: signature.toString('base64'), box: box.toString('base64') })));
  };

  const take = (box: Buffer): void => {
    // Before there is a sealed channel, a refusal comes in clear
    if (!answered && box.subarray(0, 11).toString() === '{"refused":') {
      const { refused } = JSON.parse(box.toString('utf8')) as { refused: unknown };
      const why = String(refused).slice(0, 500);
      return end(() => events.result({ ok: false, exit: 0, message: `The host refused: ${why}`, unknown: request.attach === true, endedAt: Date.now() }));
    }
    const plain = keys!.in.open(box);
    answered = true;
    clearTimeout(timer);
    const payload = plain.subarray(1);
    switch (String.fromCharCode(plain[0])) {
      case 'o':
        return events.output?.(payload);
      case 'n':
        return events.note?.(JSON.parse(payload.toString('utf8')));
      case 'r': {
        const result = resultSchema.parse(JSON.parse(payload.toString('utf8')));
        return end(() => events.result(result));
      }
    }
  };

  channel = open({
    frame: (data) => {
      if (over) return;
      try {
        if (data.length > MAX_FRAME) throw new Error('frame too large');
        if (keys) take(data);
        else greet(data);
      } catch (err) {
        console.warn(`[operate] agent ${agentId}: unusable message:`, err instanceof Error ? err.message : err);
        lose('What the host sent could not be verified.');
      }
    },
    closed: (reason) => lose(reason),
  });
  if (!channel) lose('The agent on this host is not connected.');

  const send = (kind: string, payload: Buffer): void => {
    if (!over && keys) channel!.send(keys.out.seal(Buffer.concat([Buffer.from(kind), payload])));
  };
  return {
    input: (data) => {
      // The host takes small frames only; a long paste goes in pieces
      for (let at = 0; at < data.length; at += INPUT_CHUNK) send('i', data.subarray(at, at + INPUT_CHUNK));
    },
    resize: (cols, rows) => send('w', Buffer.from(JSON.stringify({ cols, rows }))),
    grant: (bytes) => {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(bytes);
      send('c', n);
    },
    hangup: () => send('x', Buffer.alloc(0)),
    close: () => lose('Closed.'),
  };
}
