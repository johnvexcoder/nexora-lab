import crypto from 'node:crypto';
import { guardedRequest, whyNot } from '../security/outbound';

/**
 * Web push: a message for one browser, left with the service its maker runs
 * (Google, Mozilla, Apple, Microsoft). It is encrypted for that browser
 * (RFC 8291), so the service sees when something is sent and how long it is,
 * and nothing else. The signature (RFC 8292) says that it is from this Nexora.
 */

export interface Target {
  endpoint: string;
  /** The browser's public key and a secret it shares with Nexora, both base64url. */
  p256dh: string;
  auth: string;
}

export interface PushOptions {
  /** For how long the service keeps it for a phone that is off. */
  ttlSeconds: number;
  urgency: 'normal' | 'high';
  /** A newer message with the same topic replaces one that still waits. */
  topic?: string;
}

/** Ends up in every message, so that a push service knows whom to turn to. */
const CONTACT = 'https://github.com/johnvexcoder/nexora-lab';
const RECORD_SIZE = 4096;
/** What fits into the one record browsers have to accept. */
export const MAX_PAYLOAD = 3_000;

const hkdf = (secret: Buffer, salt: Buffer, info: Buffer | string, length: number): Buffer => Buffer.from(crypto.hkdfSync('sha256', secret, salt, info, length));

/** The body of one message (RFC 8188, aes128gcm). The last two arguments are random unless a test says otherwise. */
export function encrypt(payload: Buffer, target: Pick<Target, 'p256dh' | 'auth'>, salt = crypto.randomBytes(16), sender = freshPair()): Buffer {
  const theirs = Buffer.from(target.p256dh, 'base64url');
  const ours = sender.getPublicKey();
  const shared = hkdf(sender.computeSecret(theirs), Buffer.from(target.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const key = hkdf(shared, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = hkdf(shared, salt, 'Content-Encoding: nonce\0', 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', key, nonce);
  // 2 marks the last record
  const sealed = Buffer.concat([cipher.update(payload), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, sealed]);
}

function freshPair(): crypto.ECDH {
  const pair = crypto.createECDH('prime256v1');
  pair.generateKeys();
  return pair;
}

/** Whether these can be the keys of a browser: a point on the curve, and 16 bytes. */
export function validKeys(target: Pick<Target, 'p256dh' | 'auth'>): boolean {
  try {
    const point = Buffer.from(target.p256dh, 'base64url');
    if (point.length !== 65 || point[0] !== 4 || Buffer.from(target.auth, 'base64url').length !== 16) return false;
    freshPair().computeSecret(point);
    return true;
  } catch {
    return false;
  }
}

/** A pair to sign with. The private half is kept as PEM. */
export function createSigningKey(): string {
  return crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
}

/** What a browser wants to know before it subscribes: the raw public key. */
export function publicKeyOf(privatePem: string): string {
  const { x, y } = crypto.createPublicKey(privatePem).export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
}

export function authorization(endpoint: string, privatePem: string, now = Date.now()): string {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const input = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: CONTACT })}`;
  const signature = crypto.sign('sha256', Buffer.from(input), { key: privatePem, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `vapid t=${input}.${signature}, k=${publicKeyOf(privatePem)}`;
}

/** `gone`: the browser has unsubscribed. `retry`: worth another try later. */
export type Outcome = { state: 'sent' } | { state: 'gone' } | { state: 'retry' | 'failed'; why: string };

export type Post = typeof guardedRequest;

export async function sendPush(target: Target, payload: Buffer, privatePem: string, o: PushOptions, post: Post = guardedRequest): Promise<Outcome> {
  const url = new URL(target.endpoint);
  try {
    const { status, body } = await post(url, {
      method: 'POST',
      publicOnly: true,
      headers: {
        authorization: authorization(target.endpoint, privatePem),
        'content-type': 'application/octet-stream',
        'content-encoding': 'aes128gcm',
        ttl: String(o.ttlSeconds),
        urgency: o.urgency,
        ...(o.topic && { topic: o.topic }),
      },
      body: encrypt(payload, target),
      timeoutMs: 15_000,
      maxBytes: 64 * 1024,
    });
    if (status >= 200 && status < 300) return { state: 'sent' };
    if (status === 404 || status === 410) return { state: 'gone' };
    const why = `${url.host} answered ${status}${reason(body)}`;
    return { state: status === 429 || status >= 500 ? 'retry' : 'failed', why };
  } catch (err) {
    return { state: 'retry', why: whyNot(err, url.host) };
  }
}

function reason(body: Buffer): string {
  const text = body.toString('utf8').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? `: ${text.slice(0, 200)}` : '';
}
