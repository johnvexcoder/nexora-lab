import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { announceSystem } from '../alerts/deliver';
import { config } from '../config';
import { dbFilePath } from '../db/database';
import { getSetting, setSetting } from '../security/settings';
import { fmtDuration } from '../services/time';
import { demoCopies, seedDemoStorages } from './demo';
import { parseName } from './format';
import { expired } from './keep';
import { fetchCopy, KIT, makeKit, usable, workFile } from './recovery';
import { openRemote, type Remote } from './remotes';
import { makeCopy, tidyWork, workDir, type Made } from './snapshot';
import { copyKey, getStorage, labId, listStorages, noteState, secretsOf, type Storage } from './store';

/** Makes copies when they are due, takes them to the storages, and looks after what is there. */

const TICK_MS = 5_000;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const MB = 1024 * 1024;

/** Storages that something is being done with. */
const busy = new Map<string, 'copy' | 'test'>();
export const busyWith = (id: string): 'copy' | 'test' | null => busy.get(id) ?? null;

export function startCopies(): void {
  if (config.mockMode) {
    seedDemoStorages();
    demoCopies();
    setInterval(demoCopies, TICK_MS).unref();
    return;
  }
  tidyWork();
  const look = () => {
    try {
      tick();
    } catch (err) {
      console.error('[copies] check failed:', err instanceof Error ? err.message : err);
    }
  };
  setInterval(look, TICK_MS).unref();
  look();
}

/* ── When ───────────────────────────────────────────────────────────── */

/** Copies are made at round times, so that storages with the same rhythm share one. */
export function isDue({ plan, state }: Pick<Storage, 'plan' | 'state'>, now: number): boolean {
  const every = plan.everySeconds * 1_000;
  const last = state.triedAt ?? 0;
  if (last > now) return true;
  if (state.error) return now - last >= Math.min(Math.max(every, MIN), 5 * MIN);
  return Math.floor(now / every) > Math.floor(last / every);
}

export function tick(now = Date.now()): Promise<void> | null {
  const storages = listStorages().filter((s) => s.enabled);
  for (const s of storages) sayIfBehind(s, now);
  const due = storages.filter((s) => !busy.has(s.id) && isDue(s, now));
  return due.length > 0 ? copyTo(due, now) : null;
}

/** Trouble that is over by the next try or two is nobody's business. */
function sayIfBehind(s: Storage, now: number): void {
  const since = s.state.okAt ?? s.createdAt;
  if (!s.state.error || s.state.told || now - since < Math.max(3 * s.plan.everySeconds * 1_000, 15 * MIN)) return;
  noteState(s.id, { told: true });
  announceSystem('Backup copies are not arriving', `${s.state.okAt ? `The last copy reached "${s.name}" ${fmtDuration(since, now)} ago.` : `No copy has reached "${s.name}" yet.`} ${s.state.error}\nNexora keeps trying.`, 'critical');
}

/* ── Making and sending ─────────────────────────────────────────────── */

let making: Promise<unknown> = Promise.resolve();

/** One copy for all of them. Resolves when every one has it, or has failed. */
export async function copyTo(storages: Storage[], now = Date.now()): Promise<void> {
  for (const s of storages) {
    busy.set(s.id, 'copy');
    noteState(s.id, { triedAt: now });
  }
  try {
    const turn = making.then(() => make(now));
    making = turn.catch(() => undefined);
    const made = await turn;
    try {
      await Promise.all(storages.map((s) => send(s, made, now).catch((err) => fail(s, err, now))));
    } finally {
      if (made.base) fs.rmSync(made.file, { force: true });
    }
  } catch (err) {
    for (const s of storages) fail(s, err, now);
  } finally {
    for (const s of storages) busy.delete(s.id);
  }
  for (const s of storages) {
    const after = getStorage(s.id);
    if (after?.enabled && !after.state.error && testIsDue(after, now)) await testStorage(after, now);
  }
}

function fail(s: Storage, err: unknown, now: number): void {
  noteState(s.id, { error: err instanceof Error ? err.message : String(err), errorAt: now });
}

export interface Sizes {
  database: number;
  full: number;
  /** What a copy in between usually comes to. */
  change: number | null;
  tookMs: number;
}
export function sizes(): Sizes | null {
  const known = getSetting('copies.sizes');
  return known ? (JSON.parse(known) as Sizes) : null;
}

const freeSpace = () => {
  const { bavail, bsize } = fs.statfsSync(config.dataDir);
  return bavail * bsize;
};

async function make(now: number): Promise<Made> {
  const database = fs.statSync(dbFilePath()).size;
  // Nexora needs the space more urgently than its copies do
  if (freeSpace() < database / 2 + 100 * MB) throw new Error("There is too little space left on Nexora's own disk to make a copy.");
  const made = await makeCopy(copyKey(), now);
  const before = sizes();
  const change = made.base ? (before?.change ? Math.round(before.change * 0.9 + made.size * 0.1) : made.size) : (before?.change ?? null);
  setSetting('copies.sizes', JSON.stringify({ database, full: made.base?.size ?? made.size, change, tookMs: made.tookMs } satisfies Sizes));
  return made;
}

async function send(s: Storage, made: Made, now: number): Promise<void> {
  const remote = openRemote(s.kind, s.config, secretsOf(s.id), labId());
  const there = new Map((await remote.list()).map((i) => [i.name, i.size]));
  for (const file of [...(made.base ? [made.base] : []), made]) {
    if (there.get(file.name) === file.size) continue;
    await remote.put(file.name, file.file);
    there.set(file.name, file.size);
  }

  const kit = makeKit(now);
  if (kit && (s.state.kit !== kit.mark || !there.has(KIT))) {
    const file = path.join(workDir(), `kit-${s.id}`);
    fs.writeFileSync(file, kit.text, { mode: 0o600 });
    await remote.put(KIT, file);
    fs.rmSync(file, { force: true });
  }

  // Changed meanwhile: what it says now counts
  const current = getStorage(s.id);
  if (!current) return;
  const ours = () => [...there].flatMap(([name]) => parseName(name) ?? []);
  for (const old of expired(ours(), current.plan.keep, now)) {
    await remote.remove(old.name);
    there.delete(old.name);
  }
  const copies = usable([...there].map(([name]) => ({ name })));
  noteState(s.id, {
    okAt: now, error: undefined, errorAt: undefined, told: undefined, kit: kit?.mark,
    count: copies.length, bytes: [...there].reduce((sum, [name, size]) => sum + (parseName(name) ? size : 0), 0), newestAt: copies[0]?.at, oldestAt: copies.at(-1)?.at,
  });
  if (s.state.told) announceSystem('Backup copies arrive again', `"${s.name}" has a new copy.`, 'success');
}

/** Whether a storage does all that is asked of it. Throws the reason if not. */
export async function tryOut(remote: Remote): Promise<void> {
  const name = `nexora-test-${randomBytes(6).toString('hex')}`;
  const [from, to] = [workFile('try'), workFile('tried')];
  try {
    await remote.prepare();
    fs.writeFileSync(from, randomBytes(2_000), { mode: 0o600 });
    await remote.put(name, from);
    if (!(await remote.list()).some((i) => i.name === name && i.size === 2_000)) throw new Error('A test file was sent, but is not in the list of files there.');
    await remote.get(name, to);
    if (!fs.readFileSync(to).equals(fs.readFileSync(from))) throw new Error('A test file came back changed.');
    await remote.remove(name);
  } finally {
    for (const file of [from, to]) fs.rmSync(file, { force: true });
  }
}

/* ── Trying a copy out ──────────────────────────────────────────────── */

const testIsDue = ({ plan, state }: Storage, now: number) => plan.testDays > 0 && (state.testedAt === undefined || state.testedAt > now || now - state.testedAt >= (state.testError ? 1 : plan.testDays) * DAY);

/** Fetches the newest copy, makes a database of it and checks that one. */
export async function testStorage(s: Storage, now = Date.now()): Promise<void> {
  if (busy.has(s.id)) return;
  busy.set(s.id, 'test');
  let target: string | null = null;
  try {
    if (freeSpace() < 2 * fs.statSync(dbFilePath()).size + 100 * MB) throw new Error("There is too little space left on Nexora's own disk to put a copy together.");
    const remote = openRemote(s.kind, s.config, secretsOf(s.id), labId());
    const copies = usable(await remote.list());
    if (copies.length === 0) throw new Error('There is no copy that could be used.');
    target = workFile('test');
    await fetchCopy(remote, copies, copies[0], copyKey(), target);
    await inThread(target);
    noteState(s.id, { testedAt: now, testError: undefined });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    noteState(s.id, { testedAt: now, testError: why });
    if (!s.state.testError) announceSystem('A backup copy did not pass its test', `The newest copy on "${s.name}" could not be restored: ${why}`, 'critical');
  } finally {
    if (target) for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(target + suffix, { force: true });
    busy.delete(s.id);
  }
}

const inThread = (file: string) =>
  new Promise<void>((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, `check${path.extname(__filename)}`), { workerData: { file } });
    worker.once('message', (problem: string | null) => (problem === null ? resolve() : reject(new Error(problem))));
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('the check was cut off')));
  });
