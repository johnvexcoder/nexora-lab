import fs from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { config } from '../config';
import { dbFilePath, getDb } from '../db/database';
import { getEncryptionKey } from '../security/secrets';
import { CopyWriter, eachPage, HASH, hashPage, nameOf } from './format';

/**
 * Makes a copy of the database while it is in use, and without writing all of
 * it to the disk again each time: copies can be made every few minutes, on
 * machines with an SD card.
 *
 * It reads the database file itself. What changes meanwhile goes to the `-wal`
 * next to it and stays there as long as somebody reads the state before, so a
 * read transaction is all it takes to keep the file still.
 */

const HOUR = 3_600_000;
/** A full copy serves as the base for a day, unless so much changes that the others get nearly as large. */
const BASE_FOR_MS = 24 * HOUR;
const BASE_WHILE = 0.5;

export const workDir = (): string => path.join(config.dataDir, 'copies');

export interface Made {
  name: string;
  file: string;
  size: number;
  at: number;
  /** The full copy it builds on, which has to be there too. */
  base: { name: string; file: string; size: number } | null;
  tookMs: number;
}

interface Base {
  id: string;
  at: number;
  name: string;
  size: number;
  pageSize: number;
  pages: number;
  /** Which key it is encrypted with. */
  key: string;
  /** The largest copy that was built on it. */
  largest: number;
}

const baseFile = () => path.join(workDir(), 'base.json');
const hashesFile = () => path.join(workDir(), 'base.hashes');
const keyId = (key: Buffer) => createHash('sha256').update('id').update(key).digest('hex').slice(0, 16);

function readBase(key: Buffer, now: number): { base: Base; hashes: Buffer } | null {
  try {
    const base = JSON.parse(fs.readFileSync(baseFile(), 'utf8')) as Base;
    const hashes = fs.readFileSync(hashesFile());
    const usable =
      base.key === keyId(key) && hashes.length === base.pages * HASH && fs.statSync(path.join(workDir(), base.name)).size === base.size &&
      now >= base.at && now - base.at < BASE_FOR_MS && base.largest < base.size * BASE_WHILE;
    return usable ? { base, hashes } : null;
  } catch {
    return null;
  }
}

/* ── Keeping the file still ─────────────────────────────────────────── */

/**
 * Closing any handle on a file drops all locks this process has on it, those of
 * SQLite included. So this one is opened once and stays open.
 */
let handle: { file: FileHandle; path: string; ino: number } | null = null;
async function liveFile(): Promise<FileHandle> {
  const live = dbFilePath();
  const { ino } = fs.statSync(live);
  if (handle?.path !== live || handle.ino !== ino) handle = { file: await open(live, 'r'), path: live, ino };
  return handle.file;
}

async function still<T>(use: (file: FileHandle, pageSize: number, pages: number) => Promise<T>): Promise<T> {
  const live = dbFilePath();
  const file = await liveFile();
  for (let attempt = 0; attempt < 20; attempt++) {
    // No waiting in here: nothing of Nexora can write in between
    const [{ busy }] = getDb().pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>;
    const reader = new Database(live, { readonly: true, fileMustExist: true });
    try {
      reader.exec('BEGIN');
      reader.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get();
      // Somebody else did, such as dashboardctl
      if (busy === 0 && fs.statSync(`${live}-wal`).size === 0) {
        const pageSize = reader.pragma('page_size', { simple: true }) as number;
        const pages = reader.pragma('page_count', { simple: true }) as number;
        return await use(file, pageSize, pages);
      }
    } finally {
      reader.close();
    }
    await sleep(100);
  }
  throw new Error('the database was busy for too long');
}

/* ── Making one ─────────────────────────────────────────────────────── */

async function write(key: Buffer, now: number, since: { base: Base; hashes: Buffer } | null): Promise<{ made: Omit<Made, 'base' | 'tookMs'>; id: string; hashes: Buffer; pageSize: number; pages: number } | null> {
  return still(async (file, pageSize, pages) => {
    if (since && since.base.pageSize !== pageSize) return null;
    const id = randomBytes(8).toString('hex');
    const head = { id, base: since?.base.id ?? null, at: now, pageSize, pages };
    const name = nameOf(head);
    const target = path.join(workDir(), name);
    const hashes = Buffer.alloc(pages * HASH);
    const writer = await CopyWriter.create(target, key, head, { secretsKey: getEncryptionKey().toString('hex') });
    try {
      await eachPage(file, pageSize, pages, (number, page) => {
        const at = number * HASH;
        hashPage(page).copy(hashes, at);
        if (since && number < since.base.pages && hashes.compare(since.hashes, at, at + HASH, at, at + HASH) === 0) return;
        return writer.add(number, page);
      });
      const size = await writer.finish(createHash('sha256').update(hashes).digest('hex'));
      return { made: { name, file: target, size, at: now }, id, hashes, pageSize, pages };
    } catch (err) {
      await writer.abort();
      fs.rmSync(target, { force: true });
      throw err;
    }
  });
}

/** One at a time. The file is the caller's to delete, except for that of a base. */
export async function makeCopy(key: Buffer, now = Date.now()): Promise<Made> {
  const began = performance.now();
  const took = () => Math.round(performance.now() - began);
  fs.mkdirSync(workDir(), { recursive: true, mode: 0o700 });

  const since = readBase(key, now);
  const small = since && (await write(key, now, since));
  if (small) {
    const { base } = since;
    if (small.made.size > base.largest) fs.writeFileSync(baseFile(), JSON.stringify({ ...base, largest: small.made.size }));
    return { ...small.made, base: { name: base.name, file: path.join(workDir(), base.name), size: base.size }, tookMs: took() };
  }

  const { made, id, hashes, pageSize, pages } = (await write(key, now, null))!;
  const before = bases().filter((name) => name !== made.name);
  fs.writeFileSync(hashesFile(), hashes);
  const base: Base = { id, at: now, name: made.name, size: made.size, pageSize, pages, key: keyId(key), largest: 0 };
  fs.writeFileSync(baseFile(), JSON.stringify(base));
  for (const name of before) fs.rmSync(path.join(workDir(), name), { force: true });
  return { ...made, base: null, tookMs: took() };
}

const bases = () => fs.readdirSync(workDir()).filter((name) => /-full-[0-9a-f]{16}\.nxcopy$/.test(name));

/** What a copy that was cut off has left behind. */
export function tidyWork(): void {
  if (!fs.existsSync(workDir())) return;
  let base = '';
  try {
    base = (JSON.parse(fs.readFileSync(baseFile(), 'utf8')) as Base).name;
  } catch {
    // None yet
  }
  for (const name of fs.readdirSync(workDir())) {
    if (name !== base && !['base.json', 'base.hashes'].includes(name)) fs.rmSync(path.join(workDir(), name), { recursive: true, force: true });
  }
}
