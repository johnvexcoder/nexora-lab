import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../config';

/**
 * One Nexora per data folder. Two would overwrite each other's work, and with the
 * folder on shared storage the database itself could break.
 *
 * Whoever runs writes to the lock every few seconds. So a lock that stands still
 * was left behind by a crash, no matter what the clocks of the machines say.
 */

const BEAT_MS = 5_000;
const WATCH_MS = 20_000;

interface Lock {
  id: string;
  host: string;
  pid: number;
  beat: number;
}

const lockFile = () => path.join(config.dataDir, 'instance.lock');
let mine: Lock | null = null;
let timer: NodeJS.Timeout | null = null;

const raw = (): string | null => {
  try {
    return fs.readFileSync(lockFile(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
};
const parse = (text: string): Lock | null => {
  try {
    return JSON.parse(text) as Lock;
  } catch {
    return null;
  }
};

/** On the same machine there is no need to wait and see. */
function goneHere(lock: Lock | null): boolean {
  if (!lock || lock.host !== os.hostname()) return false;
  // A container starts counting anew, so this can be our own number
  if (lock.pid === process.pid) return true;
  try {
    process.kill(lock.pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Who else is using the data folder, if anybody. Takes a while only if somebody might. */
export async function otherInstance(watchMs = WATCH_MS): Promise<Lock | null> {
  const first = raw();
  if (first === null || goneHere(parse(first))) return null;
  for (let waited = 0; waited < watchMs; waited += 500) {
    await sleep(500);
    const now = raw();
    if (now === null) return null;
    if (now !== first) return parse(now) ?? { id: '?', host: '?', pid: 0, beat: 0 };
  }
  return null;
}

export class InUseError extends Error {
  constructor(by: Lock) {
    super(`Another Nexora is using ${config.dataDir} (process ${by.pid} on ${by.host}). Stop it first: two of them would damage each other's data.`);
  }
}

/** Resolves when the data folder is ours. `lost` is called if somebody takes it nevertheless. */
export async function takeLock(lost: () => void, o: { watchMs?: number; beatMs?: number } = {}): Promise<void> {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const other = await otherInstance(o.watchMs);
  if (other) throw new InUseError(other);
  fs.rmSync(lockFile(), { force: true });
  const lock: Lock = { id: randomUUID(), host: os.hostname(), pid: process.pid, beat: 0 };
  try {
    fs.writeFileSync(lockFile(), JSON.stringify(lock), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    // Two started at the same moment, and the other one was faster
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new InUseError(parse(raw() ?? '') ?? lock);
    throw err;
  }
  mine = lock;
  timer = setInterval(() => {
    if (!mine) return;
    try {
      const now = raw();
      const there = now === null ? null : parse(now);
      if (there && there.id !== mine.id) {
        mine = null;
        clearInterval(timer!);
        return lost();
      }
      mine.beat++;
      fs.writeFileSync(lockFile(), JSON.stringify(mine), { mode: 0o600 });
    } catch (err) {
      console.error('[lock] could not be renewed:', err instanceof Error ? err.message : err);
    }
  }, o.beatMs ?? BEAT_MS);
  timer.unref();
}

export function releaseLock(): void {
  if (timer) clearInterval(timer);
  if (mine && parse(raw() ?? '')?.id === mine.id) fs.rmSync(lockFile(), { force: true });
  mine = null;
}
