import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config';
import { getDb } from '../db/database';
import { decryptSecret, encryptSecret } from '../security/crypto';
import { getEncryptionKey } from '../security/secrets';
import { getSetting, setSetting } from '../security/settings';
import { checkConfig, STORAGE_KINDS, type Config, type Secrets, type StorageKind } from './remotes';

/** The places that copies of the database go to, as somebody has set them up. */

const HOUR = 3_600;

export const planSchema = z
  .object({
    everySeconds: z.number().int().min(30, 'every 30 seconds is the most often').max(7 * 24 * HOUR, 'once a week is the least often').default(600),
    keep: z
      .object({
        allHours: z.number().int().min(0).max(365 * 24).default(24),
        days: z.number().int().min(0).max(3_650).default(30),
        most: z.number().int().min(0).max(100_000).default(0),
      })
      .strict()
      .prefault({}),
    /** Put a copy from there together and check it, every so many days. 0 means never. */
    testDays: z.number().int().min(0).max(365).default(7),
  })
  .strict();
export type Plan = z.output<typeof planSchema>;

export const storageSchema = z
  .object({
    name: z.string().trim().min(1, 'give it a name').max(80),
    kind: z.enum(STORAGE_KINDS),
    enabled: z.boolean().default(true),
    config: z.record(z.string(), z.unknown()).default({}),
    /** Only what was typed: what is missing stays as it is. */
    secrets: z.record(z.string(), z.string().max(10_000)).default({}),
    plan: planSchema.prefault({}),
  })
  .strict();
export type StorageInput = z.output<typeof storageSchema>;

export interface State {
  triedAt?: number;
  okAt?: number;
  /** Why the last try failed. Gone when one works. */
  error?: string;
  errorAt?: number;
  /** Somebody was told that it falls behind. */
  told?: boolean;
  /** What is there. */
  count?: number;
  bytes?: number;
  oldestAt?: number;
  newestAt?: number;
  testedAt?: number;
  testError?: string;
  /** Which recovery kit is there. */
  kit?: string;
  /** It is on the same disk as Nexora. */
  sameDisk?: boolean;
}

export interface Storage {
  id: string;
  name: string;
  kind: StorageKind;
  config: Config;
  secretFields: string[];
  plan: Plan;
  enabled: boolean;
  state: State;
  createdAt: number;
}

interface Row {
  id: string;
  name: string;
  kind: StorageKind;
  config: string;
  secrets: string | null;
  plan: string;
  enabled: number;
  state: string;
  created_at: number;
}

const simulated = () => (config.mockMode ? 1 : 0);
const open = (row: Row): Secrets => {
  if (!row.secrets) return {};
  const plain = decryptSecret(row.secrets, getEncryptionKey());
  if (plain === null) throw new Error("Its login can't be read with the current encryption key. Enter it again.");
  return JSON.parse(plain) as Secrets;
};
const fields = (row: Row): string[] => {
  try {
    return Object.keys(open(row));
  } catch {
    return [];
  }
};
const show = (row: Row): Storage => ({
  id: row.id, name: row.name, kind: row.kind, config: JSON.parse(row.config) as Config, secretFields: fields(row), plan: JSON.parse(row.plan) as Plan,
  enabled: row.enabled === 1, state: JSON.parse(row.state) as State, createdAt: row.created_at,
});
const rowOf = (id: string) => getDb().prepare('SELECT * FROM copy_storages WHERE id = ? AND simulated = ?').get(id, simulated()) as Row | undefined;

export const listStorages = (): Storage[] => (getDb().prepare('SELECT * FROM copy_storages WHERE simulated = ? ORDER BY created_at, rowid').all(simulated()) as Row[]).map(show);
export function getStorage(id: string): Storage | null {
  const row = rowOf(id);
  return row ? show(row) : null;
}
export function secretsOf(id: string): Secrets {
  const row = rowOf(id);
  return row ? open(row) : {};
}

/** What a storage would be with this input, or what is wrong with it. */
export function resolveInput(input: StorageInput, id?: string): { config: Config; secrets: Secrets; problems: string[] } {
  const before = id ? getStorage(id) : null;
  // A login is for one address. At another one, it would be given away.
  const moved = before !== null && before.kind === input.kind && ['endpoint', 'url', 'host', 'port'].some((k) => before.config[k] !== undefined && String(before.config[k]) !== String(input.config[k] ?? before.config[k]));
  const kept = before && before.kind === input.kind && (!moved || input.kind === 'sftp') ? safeSecrets(id!) : {};
  return checkConfig(input.kind, { config: input.config, secrets: { ...kept, ...Object.fromEntries(Object.entries(input.secrets).filter(([, v]) => v !== '')) } });
}
const safeSecrets = (id: string): Secrets => {
  try {
    return secretsOf(id);
  } catch {
    return {};
  }
};

export function saveStorage(input: StorageInput, known: { config: Config; secrets: Secrets }, state: State, id?: string, now = Date.now()): Storage {
  const db = getDb();
  const secrets = Object.keys(known.secrets).length > 0 ? encryptSecret(JSON.stringify(known.secrets), getEncryptionKey()) : null;
  const values = [input.name, input.kind, JSON.stringify(known.config), secrets, JSON.stringify(input.plan), input.enabled ? 1 : 0];
  if (id) {
    db.prepare('UPDATE copy_storages SET name = ?, kind = ?, config = ?, secrets = ?, plan = ?, enabled = ? WHERE id = ?').run(...values, id);
    if (Object.keys(state).length > 0) noteState(id, state);
    return getStorage(id)!;
  }
  const made = randomBytes(8).toString('hex');
  db.prepare('INSERT INTO copy_storages (name, kind, config, secrets, plan, enabled, state, id, created_at, simulated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...values, JSON.stringify(state), made, now, simulated());
  return getStorage(made)!;
}

export const deleteStorage = (id: string): boolean => getDb().prepare('DELETE FROM copy_storages WHERE id = ? AND simulated = ?').run(id, simulated()).changes > 0;

/** Adds to what is known. `undefined` takes something away. */
export function noteState(id: string, change: State): void {
  const storage = getStorage(id);
  if (storage) getDb().prepare('UPDATE copy_storages SET state = ? WHERE id = ?').run(JSON.stringify({ ...storage.state, ...change }), id);
}

/* ── What all storages share ────────────────────────────────────────── */

/** Tells this Nexora from another one that uses the same storage. Stays the same when it is restored. */
export function labId(): string {
  const known = getSetting('copies.lab');
  if (known) return known;
  const made = randomBytes(4).toString('hex');
  setSetting('copies.lab', made);
  return made;
}

/**
 * The key that copies are encrypted with. Not the one for secrets: that one can
 * be replaced, and older copies have to stay readable.
 */
export function copyKey(): Buffer {
  const known = getSetting('copies.key');
  if (known) return Buffer.from(known, 'hex');
  const made = randomBytes(32);
  setSetting('copies.key', made.toString('hex'));
  return made;
}
