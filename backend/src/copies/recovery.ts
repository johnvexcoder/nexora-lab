import { createHash, randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { decryptSecret, encryptSecret } from '../security/crypto';
import { getSetting, setSetting } from '../security/settings';
import { parseName, restoreCopy, type Named } from './format';
import { openRemote, type Config, type Remote, type Secrets, type StorageKind } from './remotes';
import { copyKey, labId, listStorages, secretsOf } from './store';
import { workDir } from './snapshot';

/**
 * Getting everything back when the machine is gone, and the database and all
 * keys with it. The recovery kit holds the key of the copies and how to reach
 * the storages. It lies next to the copies, and only the recovery code opens it.
 */

export const KIT = 'recovery.json';

interface Kit {
  lab: string;
  key: string;
  storages: Array<{ name: string; kind: StorageKind; config: Config; secrets: Secrets }>;
}

/* ── The code ───────────────────────────────────────────────────────── */

/** Without letters and digits that look alike. */
const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const GROUPS = 6;
const PER_GROUP = 5;

/** About 147 bits, so nobody who finds a kit gets anywhere by trying. */
const newCode = () => Array.from({ length: GROUPS }, () => Array.from({ length: PER_GROUP }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-');
const keyOf = (code: string) => createHash('sha256').update('nexora-recovery:').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest();

/** Makes a new code. Kits made with the one before are replaced with the next copy. Nexora doesn't keep the code itself. */
export function renewRecoveryCode(now = Date.now()): string {
  const code = newCode();
  setSetting('copies.recovery', keyOf(code).toString('hex'));
  setSetting('copies.recoveryAt', String(now));
  return code;
}
export const recoveryCodeMadeAt = (): number | null => (getSetting('copies.recovery') ? Number(getSetting('copies.recoveryAt')) || null : null);

/* ── The kit ────────────────────────────────────────────────────────── */

/** The kit as a file, and a mark that changes when it has to be written anew. */
export function makeKit(now = Date.now()): { text: string; mark: string } | null {
  const lock = getSetting('copies.recovery');
  if (!lock) return null;
  const kit: Kit = {
    lab: labId(),
    key: copyKey().toString('hex'),
    storages: listStorages().flatMap((s) => {
      try {
        return [{ name: s.name, kind: s.kind, config: s.config, secrets: secretsOf(s.id) }];
      } catch {
        return [];
      }
    }),
  };
  const content = JSON.stringify(kit);
  return {
    mark: createHash('sha256').update(lock).update(content).digest('hex').slice(0, 16),
    text: `${JSON.stringify({ about: 'Recovery kit of Nexora Lab. With the recovery code, `dashboardctl recover` brings Nexora back from its copies.', version: 1, madeAt: new Date(now).toISOString(), kit: encryptSecret(content, Buffer.from(lock, 'hex')) }, null, 2)}\n`,
  };
}

export function openKit(text: string, code: string): Kit {
  let sealed: unknown;
  try {
    sealed = (JSON.parse(text) as { kit?: unknown }).kit;
  } catch {
    // Said below
  }
  if (typeof sealed !== 'string') throw new Error('This is not a recovery kit.');
  const plain = decryptSecret(sealed, keyOf(code));
  if (plain === null) throw new Error('The recovery code is not the one for this kit.');
  return JSON.parse(plain) as Kit;
}

/* ── Finding and fetching copies ────────────────────────────────────── */

/** Copies that can be used, newest first: whole, and with what they build on. */
export function usable(items: Array<{ name: string }>): Named[] {
  const copies = items.flatMap((i) => parseName(i.name) ?? []).filter((c) => !c.part);
  const full = new Set(copies.filter((c) => c.base === null).map((c) => c.id));
  return copies.filter((c) => c.base === null || full.has(c.base)).sort((a, b) => b.at - a.at);
}

/** Fetches a copy and makes a database of it. Returns the key for the secrets in it. */
export async function fetchCopy(remote: Remote, copies: Named[], copy: Named, key: Buffer, target: string): Promise<{ secretsKey: Buffer }> {
  const base = copy.base === null ? null : copies.find((c) => c.base === null && c.id === copy.base)!;
  const dir = fs.mkdtempSync(path.join(path.dirname(target), 'fetch-'));
  try {
    const at = { copy: path.join(dir, 'copy'), base: base && path.join(dir, 'base') };
    if (base) await remote.get(base.name, at.base!);
    await remote.get(copy.name, at.copy);
    const { inside } = await restoreCopy(at, key, target);
    return { secretsKey: Buffer.from(inside.secretsKey, 'hex') };
  } catch (err) {
    fs.rmSync(target, { force: true });
    throw err;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── On a new machine ───────────────────────────────────────────────── */

export interface Source {
  name: string;
  remote: Remote;
  copies: Named[];
}

/**
 * Where a kit leads. Given a folder, the copies next to the kit are used, wherever
 * it was mounted before. Given the kit alone, the storages that are named in it.
 */
export async function findSources(from: string, code: string, say: (line: string) => void): Promise<{ kit: Kit; sources: Source[] }> {
  const inFolder = fs.statSync(from).isDirectory();
  const file = inFolder ? kitIn(from) : from;
  const kit = openKit(fs.readFileSync(file, 'utf8'), code);
  const sources: Source[] = [];
  const look = async (name: string, open: () => Remote) => {
    try {
      const remote = open();
      const copies = usable(await remote.list());
      say(`${name}: ${copies.length === 1 ? 'one copy' : `${copies.length} copies`}${copies[0] ? `, the newest from ${new Date(copies[0].at).toISOString()}` : ''}`);
      sources.push({ name, remote, copies });
    } catch (err) {
      say(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  if (inFolder) await look(path.dirname(file), () => plainFolder(path.dirname(file)));
  else for (const s of kit.storages) await look(s.name, () => openRemote(s.kind, s.config, s.secrets, kit.lab));
  return { kit, sources };
}

function kitIn(dir: string): string {
  if (fs.existsSync(path.join(dir, KIT))) return path.join(dir, KIT);
  const found = fs.readdirSync(dir).filter((n) => n.startsWith('nexora-') && fs.existsSync(path.join(dir, n, KIT)));
  if (found.length === 1) return path.join(dir, found[0], KIT);
  throw new Error(found.length === 0 ? `There is no ${KIT} in ${dir}.` : `There is more than one Nexora in ${dir}. Name the folder of one: ${found.join(', ')}`);
}

/** Only for reading, so it may be a read-only mount. */
function plainFolder(dir: string): Remote {
  const no = () => Promise.reject(new Error('This folder is only read.'));
  return {
    prepare: no, put: no, remove: no,
    list: async () => fs.readdirSync(dir).map((name) => ({ name, size: 0 })),
    get: async (name, to) => fs.copyFileSync(path.join(dir, name), to),
  };
}

export class WrongKeyError extends Error {}

/** Puts the key for the secrets where Nexora finds it. Before anything is replaced: with the wrong key, nothing stored could be read. */
export function placeKey(key: Buffer, fromEnv: Buffer | null): string | null {
  if (fromEnv) {
    if (fromEnv.equals(key)) return null;
    throw new WrongKeyError('SECRET_ENCRYPTION_KEY in .env is not the key of this copy. Leave it empty (SECRET_ENCRYPTION_KEY=), and the key from the copy is used.');
  }
  const file = path.join(config.dataDir, 'secrets.key');
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file).equals(key)) return null;
    fs.renameSync(file, `${file}.pre-restore-${Date.now()}`);
  }
  fs.writeFileSync(file, key, { mode: 0o600 });
  return file;
}

/** A file name in the work folder that nothing else uses. */
export function workFile(what: string): string {
  fs.mkdirSync(workDir(), { recursive: true, mode: 0o700 });
  return path.join(workDir(), `${what}-${randomBytes(4).toString('hex')}.db`);
}
