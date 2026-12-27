import type { Request } from 'express';

/**
 * Counts what happens per key, within a window that ends now. In memory: a
 * restart forgets it, and there is one process.
 */
interface Bucket {
  stamps: number[];
  windowMs: number;
}

const buckets = new Map<string, Bucket>();
const WINDOW_MS = 60_000;
/** Whoever makes up addresses must not fill the memory. */
const MAX_BUCKETS = 50_000;
let lastSweep = Date.now();

const fresh = (b: Bucket, now: number) => b.stamps.filter((t) => now - t < b.windowMs);

function sweep(now: number): void {
  if (now - lastSweep >= 60_000 || buckets.size > MAX_BUCKETS) {
    lastSweep = now;
    for (const [key, b] of buckets) {
      b.stamps = fresh(b, now);
      if (b.stamps.length === 0) buckets.delete(key);
    }
  }
  // Oldest first
  for (const key of buckets.keys()) {
    if (buckets.size <= MAX_BUCKETS) break;
    buckets.delete(key);
  }
}

function open(key: string, windowMs: number, now: number): Bucket {
  sweep(now);
  const bucket = buckets.get(key) ?? { stamps: [], windowMs };
  bucket.windowMs = windowMs;
  bucket.stamps = fresh(bucket, now);
  buckets.set(key, bucket);
  return bucket;
}

/** Counts one more, unless there have been `max` already. */
export function hit(key: string, max: number, windowMs = WINDOW_MS): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const { stamps } = open(key, windowMs, now);
  if (stamps.length >= max) return { allowed: false, retryAfterSeconds: Math.ceil((windowMs - (now - stamps[0])) / 1000) };
  stamps.push(now);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function clear(key: string): void {
  buckets.delete(key);
}

/**
 * Failed sign-ins. After `maxAttempts` failures within the time of a lockout
 * nothing more is tried until that time has passed since the last one.
 * Gives the seconds that are left, or 0.
 */
export function lockoutRemainingSeconds(key: string, lockoutMinutes: number, maxAttempts: number): number {
  const windowMs = lockoutMinutes * 60_000;
  const now = Date.now();
  const stamps = (buckets.get(key)?.stamps ?? []).filter((t) => now - t < windowMs);
  if (stamps.length < maxAttempts) return 0;
  return Math.ceil((windowMs - (now - stamps[stamps.length - 1])) / 1000);
}

export function recordLoginFailure(key: string, windowMs: number): void {
  const now = Date.now();
  open(key, windowMs, now).stamps.push(now);
}

/** What administrators change, 30 times a minute per person at most. */
export function assertSensitiveAllowed(req: Request): boolean {
  return hit(`admin:${clientKey(req)}:${req.auth?.user.id ?? '?'}`, 30).allowed;
}

/**
 * Where a request comes from, for counting. One household or server has a
 * whole /64 of IPv6 addresses, so those count as one.
 */
export const clientKey = (req: Request): string => networkOf(req.ip ?? '');

export function networkOf(address: string): string {
  const ip = address.replace(/^::ffff:(?=\d+\.)/, '');
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).join(':')}::/64`;
}
