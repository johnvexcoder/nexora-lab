import crypto from 'node:crypto';

const SCRYPT_KEYLEN = 64;

export function randomBytes(length: number): string {
  return crypto.randomBytes(length).toString('hex');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Constant-time string comparison (length fixed by hashing both sides). */
export function safeEqual(a: string, b: string): boolean {
  const ah = crypto.createHash('sha256').update(a, 'utf8').digest();
  const bh = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ah, bh);
}

// ---- Passwords (scrypt) ----

interface Cost {
  N: number;
  r: number;
  p: number;
}

/** What OWASP asks for at least, with 32 MB for each. It stands in front of every hash, so it can grow. */
const COST: Cost = { N: 2 ** 15, r: 8, p: 3 };
/** Before the cost was written down. */
const FIRST_COST: Cost = { N: 2 ** 14, r: 8, p: 1 };
const PREFIX = `scrypt:${COST.N}:${COST.r}:${COST.p}:`;

const optionsFor = (cost: Cost) => ({ ...cost, maxmem: 256 * cost.N * cost.r });

function readHash(stored: string): { cost: Cost; hex: string } {
  const [kind, N, r, p, hex] = stored.split(':');
  return kind === 'scrypt' && hex ? { cost: { N: Number(N), r: Number(r), p: Number(p) }, hex } : { cost: FIRST_COST, hex: stored };
}

export function hashPassword(password: string, salt: string): string {
  return PREFIX + crypto.scryptSync(password, salt, SCRYPT_KEYLEN, optionsFor(COST)).toString('hex');
}

export function createPasswordHash(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  return { hash: hashPassword(password, salt), salt };
}

export function verifyPassword(password: string, salt: string, stored: string): boolean {
  const { cost, hex } = readHash(stored);
  return safeEqual(crypto.scryptSync(password, salt, SCRYPT_KEYLEN, optionsFor(cost)).toString('hex'), hex);
}

/** Made with less than what is asked for now. */
export const isWeakHash = (stored: string): boolean => !stored.startsWith(PREFIX);

/** Hashing takes time and memory. Those who aren't signed in get two at a time, and the rest of Nexora goes on. */
const AT_ONCE = 2;
const MAX_WAITING = 30;
let hashing = 0;
const waiting: Array<() => void> = [];

export class TooBusy extends Error {}

/**
 * The same as `verifyPassword`, without holding up everybody else. For a name
 * that doesn't exist (`null`) it takes as long, so that the time tells nothing.
 */
export async function checkPassword(password: string, known: { salt: string; hash: string } | null): Promise<boolean> {
  if (hashing >= AT_ONCE) {
    if (waiting.length >= MAX_WAITING) throw new TooBusy('too many passwords are being checked');
    // Whoever is done hands its place over
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else hashing++;
  try {
    const { cost, hex } = known ? readHash(known.hash) : { cost: COST, hex: '' };
    const made = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, known?.salt ?? '0'.repeat(32), SCRYPT_KEYLEN, optionsFor(cost), (err, key) => (err ? reject(err) : resolve(key)));
    });
    return safeEqual(made.toString('hex'), hex) && known !== null;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else hashing--;
  }
}

// ---- Session tokens ----

/** 32 random bytes, base64url. Only the SHA-256 hash is ever persisted. */
export function createSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

// ---- TOTP (RFC 6238, HMAC-SHA1, 30s window) ----

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(): string {
  const bytes = crypto.randomBytes(20);
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let secret = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) {
    secret += BASE32_ALPHABET[Number.parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  }
  return secret;
}

function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s=]/g, '');
  let bits = '';
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    bits += idx.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export function totpFor(secret: string, at = Date.now()): string {
  const counter = Math.floor(at / 30_000);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const key = base32Decode(secret);
  const hmac = crypto.createHmac('sha1', key);
  hmac.update(counterBuf);
  const digest = hmac.digest();

  const offset = digest[digest.length - 1] & 0x0f;
  const code =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return (code % 1_000_000).toString().padStart(6, '0');
}

/** Accepts the current 30s window plus one window either side for clock drift. */
export function verifyTotp(secret: string, code: string, at = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  for (const offset of [0, -1, 1]) {
    if (safeEqual(totpFor(secret, at + offset * 30_000), code)) return true;
  }
  return false;
}

export function generateRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const bytes = crypto.randomBytes(6).toString('hex').toUpperCase();
    return `${bytes.slice(0, 4)}-${bytes.slice(4, 8)}-${bytes.slice(8, 12)}`;
  });
}

export function hashRecoveryCode(code: string): string {
  return sha256(code);
}

// ---- Email OTP / one-time codes ----

/** Cryptographically random N-digit numeric code (default 6). */
export function generateOtpCode(digits = 6): string {
  return String(crypto.randomInt(10 ** digits)).padStart(digits, '0');
}

/** Normalise a security-question answer before hashing/comparing. */
export function normalizeAnswer(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Like a password: an answer is short and easy to guess, so guessing has to be slow. */
export function hashAnswer(value: string): string {
  const { hash, salt } = createPasswordHash(normalizeAnswer(value));
  return `${salt}:${hash}`;
}

export async function checkAnswer(value: string, stored: string): Promise<boolean> {
  const at = stored.indexOf(':');
  // Earlier versions kept a plain SHA-256
  if (at < 0) return safeEqual(sha256(normalizeAnswer(value)), stored);
  return checkPassword(normalizeAnswer(value), { salt: stored.slice(0, at), hash: stored.slice(at + 1) });
}

// ---- AES-256-GCM secret encryption (at-rest) ----

export function encryptSecret(plain: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptSecret(payload: string, key: Buffer): string | null {
  try {
    const [version, ivB64, tagB64, dataB64] = payload.split(':');
    if (version !== 'v1') return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}
