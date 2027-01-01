import { createCipheriv, createDecipheriv, createHash, hash, hkdfSync, randomBytes } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { promisify } from 'node:util';
import { deflateRaw, inflateRaw } from 'node:zlib';

/**
 * What a copy of the database looks like outside of Nexora.
 *
 * A copy is one encrypted file. A full one holds every page of the database, the
 * others only the pages that are different from a full one, their base. So a copy
 * needs at most one other file, and any copy can be deleted without breaking
 * another one, as long as bases in use stay.
 *
 *   NXCOPY1\n | length, header (JSON, readable) | length, frame | length, frame | …
 *
 * Frames are compressed, then encrypted with AES-256-GCM under a key made for
 * this file alone. Each is bound to the header, to its place and to whether it
 * is the last, so nothing can be changed, swapped, left out or cut off unseen.
 */

const MAGIC = Buffer.from('NXCOPY1\n');
const FRAME_BYTES = 1024 * 1024;
const MAX_FRAME = 4 * FRAME_BYTES;
const TAG = 16;
export const HASH = 16;

const deflate = promisify(deflateRaw) as (b: Buffer) => Promise<Buffer>;
const inflate = promisify(inflateRaw) as (b: Buffer, o: { maxOutputLength: number }) => Promise<Buffer>;

export interface Header {
  id: string;
  /** The full copy this one builds on. */
  base: string | null;
  at: number;
  pageSize: number;
  pages: number;
  salt: string;
}

/** Travels inside, encrypted: what the database can't be used without. */
export interface Inside {
  /** The key that Nexora's own secrets in this database are encrypted with. */
  secretsKey: string;
}

/* ── Names ──────────────────────────────────────────────────────────── */

const NAME = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-(?:full-([0-9a-f]{16})|diff-([0-9a-f]{16})-([0-9a-f]{16}))\.nxcopy(\.part)?$/;

export interface Named {
  name: string;
  id: string;
  base: string | null;
  at: number;
  /** Not finished: the sender was cut off. */
  part: boolean;
}

/** A name says all it takes to clean up, so nobody has to read the files for that. */
export function nameOf(h: Pick<Header, 'id' | 'base' | 'at'>): string {
  const stamp = new Date(h.at).toISOString().replace(/[-:]|\.\d+/g, '');
  return `${stamp}-${h.base ? `diff-${h.id}-${h.base}` : `full-${h.id}`}.nxcopy`;
}

export function parseName(name: string): Named | null {
  const m = NAME.exec(name);
  if (!m) return null;
  return { name, id: m[7] ?? m[8], base: m[9] ?? null, at: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), part: m[10] !== undefined };
}

/* ── Writing ────────────────────────────────────────────────────────── */

export const hashPage = (page: Buffer): Buffer => hash('sha256', page, 'buffer').subarray(0, HASH);

const keyFor = (key: Buffer, salt: string) => Buffer.from(hkdfSync('sha256', key, Buffer.from(salt, 'hex'), 'nexora-copy-v1', 32));
const nonceOf = (index: number) => {
  const nonce = Buffer.alloc(12);
  nonce.writeUInt32BE(index, 8);
  return nonce;
};
const bind = (header: Buffer, index: number, last: boolean) => Buffer.concat([createHash('sha256').update(header).digest(), nonceOf(index), Buffer.from([last ? 1 : 0])]);

export class CopyWriter {
  private index = 0;
  private numbers: number[] = [];
  private pages: Buffer[] = [];
  private bytes = 0;
  /** How many pages are in the file so far. */
  count = 0;

  private constructor(
    private readonly file: FileHandle,
    private readonly key: Buffer,
    private readonly header: Buffer,
    readonly head: Header,
  ) {}

  static async create(path: string, key: Buffer, h: Omit<Header, 'salt'>, inside: Inside): Promise<CopyWriter> {
    const head: Header = { ...h, salt: randomBytes(16).toString('hex') };
    const header = Buffer.from(JSON.stringify(head));
    const file = await open(path, 'wx', 0o600);
    const writer = new CopyWriter(file, keyFor(key, head.salt), header, head);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    await file.write(Buffer.concat([MAGIC, length, header]));
    await writer.frame(Buffer.from(JSON.stringify(inside)), false);
    return writer;
  }

  private async frame(plain: Buffer, last: boolean): Promise<void> {
    const cipher = createCipheriv('aes-256-gcm', this.key, nonceOf(this.index));
    cipher.setAAD(bind(this.header, this.index++, last));
    const sealed = Buffer.concat([cipher.update(await deflate(plain)), cipher.final(), cipher.getAuthTag()]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(sealed.length);
    await this.file.writev([length, sealed]);
  }

  private async flush(): Promise<void> {
    if (this.pages.length === 0) return;
    const head = Buffer.alloc(4 + 4 * this.numbers.length);
    head.writeUInt32BE(this.numbers.length);
    this.numbers.forEach((n, i) => head.writeUInt32BE(n, 4 + 4 * i));
    const plain = Buffer.concat([head, ...this.pages]);
    this.numbers = [];
    this.pages = [];
    this.bytes = 0;
    await this.frame(plain, false);
  }

  /** Takes a copy of `page`, so it may be a view of a buffer that is used again. */
  async add(number: number, page: Buffer): Promise<void> {
    this.numbers.push(number);
    this.pages.push(Buffer.from(page));
    this.bytes += page.length;
    this.count++;
    if (this.bytes >= FRAME_BYTES) await this.flush();
  }

  /** `all` is the hash over the hashes of every page of the database, those in the base included. */
  async finish(all: string): Promise<number> {
    await this.flush();
    await this.frame(Buffer.from(JSON.stringify({ all })), true);
    await this.file.sync();
    const { size } = await this.file.stat();
    await this.file.close();
    return size;
  }

  async abort(): Promise<void> {
    await this.file.close().catch(() => undefined);
  }
}

/* ── Reading ────────────────────────────────────────────────────────── */

export class BadCopyError extends Error {}

export interface Opened {
  head: Header;
  inside: Inside;
  /** See `CopyWriter.finish`. */
  all: string;
}

/** Reads and checks a whole copy. Hands over its pages, a frame at a time: their numbers, and one after the other. */
export async function readCopy(path: string, key: Buffer, onPages: (numbers: number[], pages: Buffer, head: Header) => Promise<void>): Promise<Opened> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    let position = 0;
    const take = async (length: number): Promise<Buffer> => {
      if (position + length > size) throw new BadCopyError('the file is cut off');
      const buffer = Buffer.alloc(length);
      for (let done = 0; done < length; ) {
        const { bytesRead } = await file.read(buffer, done, length - done, position + done);
        if (bytesRead === 0) throw new BadCopyError('the file is cut off');
        done += bytesRead;
      }
      position += length;
      return buffer;
    };
    const lengthUpTo = async (most: number): Promise<number> => {
      const length = (await take(4)).readUInt32BE();
      if (length > most) throw new BadCopyError('the file is damaged');
      return length;
    };

    if (size < MAGIC.length || !(await take(MAGIC.length)).equals(MAGIC)) throw new BadCopyError('this is not a copy made by Nexora');
    const header = await take(await lengthUpTo(4_096));
    const head = JSON.parse(header.toString()) as Header;
    const fileKey = keyFor(key, head.salt);

    const frame = async (index: number): Promise<{ plain: Buffer; last: boolean }> => {
      const sealed = await take(await lengthUpTo(MAX_FRAME));
      const last = position === size;
      const decipher = createDecipheriv('aes-256-gcm', fileKey, nonceOf(index), { authTagLength: TAG });
      decipher.setAAD(bind(header, index, last));
      decipher.setAuthTag(sealed.subarray(sealed.length - TAG));
      let packed: Buffer;
      try {
        packed = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG)), decipher.final()]);
      } catch {
        throw new BadCopyError(index === 0 ? 'it was made with another key, or is damaged' : 'the file is damaged');
      }
      return { plain: await inflate(packed, { maxOutputLength: MAX_FRAME }), last };
    };

    const inside = JSON.parse((await frame(0)).plain.toString()) as Inside;
    for (let index = 1; ; index++) {
      const { plain, last } = await frame(index);
      if (last) return { head, inside, all: (JSON.parse(plain.toString()) as { all: string }).all };
      const count = plain.readUInt32BE();
      const from = 4 + 4 * count;
      await onPages(Array.from({ length: count }, (_, i) => plain.readUInt32BE(4 + 4 * i)), plain.subarray(from), head);
    }
  } finally {
    await file.close();
  }
}

/** Puts a database together from a copy and, if it has one, its base. Throws unless the result is exactly what was copied. */
export async function restoreCopy(files: { copy: string; base: string | null }, key: Buffer, target: string): Promise<Opened> {
  const out = await open(target, 'wx+', 0o600);
  try {
    const write = async (numbers: number[], pages: Buffer, { pageSize }: Header) => {
      // Pages that follow each other are written at once
      for (let i = 0; i < numbers.length; ) {
        let n = i + 1;
        while (n < numbers.length && numbers[n] === numbers[n - 1] + 1) n++;
        await out.write(pages, i * pageSize, (n - i) * pageSize, numbers[i] * pageSize);
        i = n;
      }
    };
    const base = files.base ? await readCopy(files.base, key, write) : null;
    const copy = await readCopy(files.copy, key, write);
    if ((copy.head.base ?? null) !== (base?.head.id ?? null)) throw new BadCopyError('the full copy it builds on is missing');
    await out.truncate(copy.head.pages * copy.head.pageSize);
    const all = createHash('sha256');
    await eachPage(out, copy.head.pageSize, copy.head.pages, (_, page) => void all.update(hashPage(page)));
    if (all.digest('hex') !== copy.all) throw new BadCopyError('what came out is not what was copied');
    await out.sync();
    return copy;
  } finally {
    await out.close();
  }
}

/** Goes through a database page by page, without holding up everything else for long. */
export async function eachPage(file: FileHandle, pageSize: number, pages: number, onPage: (number: number, page: Buffer) => void | Promise<void>): Promise<void> {
  const perRead = Math.max(1, Math.floor(FRAME_BYTES / pageSize));
  const buffer = Buffer.alloc(perRead * pageSize);
  for (let number = 0; number < pages; ) {
    const want = Math.min(perRead, pages - number) * pageSize;
    let got = 0;
    while (got < want) {
      const { bytesRead } = await file.read(buffer, got, want - got, number * pageSize + got);
      if (bytesRead === 0) throw new Error('the database is shorter than it says');
      got += bytesRead;
    }
    for (let at = 0; at < want; at += pageSize, number++) {
      const waiting = onPage(number, buffer.subarray(at, at + pageSize));
      if (waiting) await waiting;
    }
  }
}
