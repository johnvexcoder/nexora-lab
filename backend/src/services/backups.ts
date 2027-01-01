import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { config } from '../config';
import { getDb, closeDb, dbFilePath } from '../db/database';
import { getAllSettings, getFeaturesMap } from '../security/settings';

export type BackupType = 'manual' | 'daily' | 'weekly' | 'monthly';

export interface BackupMeta {
  id: string;
  type: BackupType;
  file: string;
  size: number;
  createdAt: number;
  status: 'ok' | 'failed';
  note: string | null;
}

const BACKUPS_DIR = () => path.join(config.dataDir, 'backups');

/**
 * Online SQLite backup via better-sqlite3's `db.backup()` — the safest way to
 * snapshot a WAL database without stopping the server. A JSON manifest records
 * settings/features/integration configs with secrets redacted.
 */
export async function createBackup(type: BackupType, note?: string, by?: string): Promise<BackupMeta> {
  const id = randomBytes(8).toString('hex');
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(BACKUPS_DIR(), `nexora-${ts}-${type}-${id}.db`);
  const db = getDb();
  let made: BackupMeta;

  try {
    fs.mkdirSync(BACKUPS_DIR(), { recursive: true });
    await db.backup(file);
    fs.chmodSync(file, 0o600);
    const size = fs.statSync(file).size;

    const manifest = {
      version: 1,
      createdAt: Date.now(),
      type,
      createdBy: by ?? null,
      note: note ?? null,
      settings: getAllSettings(),
      features: getFeaturesMap(),
      integrations: (getDb().prepare('SELECT id, name, kind, enabled, configured, config FROM integrations').all() as Array<{
        id: string;
        name: string;
        kind: string;
        enabled: number;
        configured: number;
        config: string | null;
      }>).map((i) => ({
        id: i.id,
        name: i.name,
        kind: i.kind,
        enabled: i.enabled === 1,
        configured: i.configured === 1,
        config: i.config ? JSON.parse(i.config) : null,
      })),
    };
    fs.writeFileSync(`${file}.manifest.json`, JSON.stringify(manifest, null, 2), { mode: 0o600 });

    getDb()
      .prepare('INSERT INTO backups (id, type, file, size, created_at, status, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, type, file, size, Date.now(), 'ok', note ?? null);
    made = { id, type, file, size, createdAt: Date.now(), status: 'ok', note: note ?? null };
  } catch (err) {
    for (const partial of [file, `${file}.manifest.json`]) {
      if (fs.existsSync(partial)) fs.rmSync(partial);
    }
    getDb()
      .prepare('INSERT INTO backups (id, type, file, size, created_at, status, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, type, file, 0, Date.now(), 'failed', String(err));
    throw err;
  }
  pruneRetention();
  return made;
}

/** Retention policy: keep N daily, M weekly, K monthly (manual backups kept). */
export function pruneRetention(): { removed: string[] } {
  const { getIntSetting } = require('../security/settings') as typeof import('../security/settings');
  const keepDaily = Math.max(1, getIntSetting('backup.retentionDaily', 7));
  const keepWeekly = Math.max(1, getIntSetting('backup.retentionWeekly', 4));
  const keepMonthly = Math.max(1, getIntSetting('backup.retentionMonthly', 12));

  const rows = getDb().prepare('SELECT id, type, file, created_at FROM backups WHERE status = ? ORDER BY created_at DESC').all('ok') as Array<{
    id: string;
    type: string;
    file: string;
    created_at: number;
  }>;

  const byType: Record<string, string[]> = { daily: [], weekly: [], monthly: [] };
  for (const row of rows) {
    if (row.type !== 'manual' && byType[row.type]) byType[row.type].push(row.id);
  }

  const caps: Record<string, number> = { daily: keepDaily, weekly: keepWeekly, monthly: keepMonthly };
  const redundant: string[] = [];
  for (const [type, ids] of Object.entries(byType)) redundant.push(...ids.slice(caps[type] ?? 7));
  const removed: string[] = [];
  const del = getDb().prepare('DELETE FROM backups WHERE id = ?');
  for (const id of redundant) {
    const row = rows.find((r) => r.id === id);
    if (row) {
      try {
        fs.unlinkSync(row.file);
        fs.unlinkSync(`${row.file}.manifest.json`);
      } catch {
        // ignore
      }
    }
    del.run(id);
    removed.push(id);
  }
  return { removed };
}

export function listBackups(limit = 50): BackupMeta[] {
  return getDb()
    .prepare('SELECT id, type, file, size, created_at AS createdAt, status, note FROM backups ORDER BY created_at DESC LIMIT ?')
    .all(limit) as BackupMeta[];
}

export function deleteBackup(id: string): boolean {
  const row = getDb().prepare('SELECT file FROM backups WHERE id = ?').get(id) as { file: string } | undefined;
  if (!row) return false;
  getDb().prepare('DELETE FROM backups WHERE id = ?').run(id);
  try {
    fs.unlinkSync(row.file);
    fs.unlinkSync(`${row.file}.manifest.json`);
  } catch {
    // ignore
  }
  return true;
}

/**
 * What a database consists of. The last two hold changes that were cut off, and
 * SQLite puts them into whatever database it finds next to them.
 */
const PARTS = ['', '-wal', '-journal'];

function removeDb(file: string): void {
  for (const suffix of [...PARTS, '-shm']) fs.rmSync(file + suffix, { force: true });
}

/** Throws unless the file is a whole Nexora database. Leaves it as a single file. */
function checkBackup(file: string): void {
  const db = new Database(file, { fileMustExist: true });
  try {
    if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('it is damaged');
    for (const table of ['users', 'settings', 'integrations', 'metrics']) {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)) throw new Error('it is not from Nexora Lab');
    }
    db.pragma('journal_mode = DELETE');
  } finally {
    db.close();
  }
}

/**
 * Restore a backup file: check a copy of it, move the current DB aside, then
 * put the copy in its place. Until the copy is known to be good, nothing
 * happens to the current DB. There may be none, on a new machine.
 * Requires a restart afterwards to fully resynchronize in-memory state.
 */
export function restoreBackup(file: string): { restored: boolean; needsRestart: boolean; message: string } {
  const live = dbFilePath();
  if (path.resolve(file) === path.resolve(live)) {
    return { restored: false, needsRestart: false, message: 'choose a backup, not the live database' };
  }

  // SQLite can't open a backup in a folder it may not write to, such as a read-only mount
  const next = `${live}.restoring`;
  try {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    removeDb(next);
    for (const suffix of PARTS) {
      if (suffix && !fs.existsSync(file + suffix)) continue;
      fs.copyFileSync(file + suffix, next + suffix);
      fs.chmodSync(next + suffix, 0o600);
    }
    checkBackup(next);
  } catch (err) {
    removeDb(next);
    return { restored: false, needsRestart: false, message: `cannot use this backup: ${err instanceof Error ? err.message : String(err)}` };
  }

  closeDb();
  const pre = `${live}.pre-restore-${Date.now()}`;
  const hadDb = fs.existsSync(live);
  // Nexora doesn't close its database when it is stopped, so there is nearly
  // always a `-wal`. Left here, it would undo the restore.
  for (const suffix of PARTS) {
    if (fs.existsSync(live + suffix)) fs.renameSync(live + suffix, pre + suffix);
  }
  fs.rmSync(`${live}-shm`, { force: true });
  fs.renameSync(next, live);
  getDb();
  return { restored: true, needsRestart: true, message: hadDb ? `previous db kept at ${pre}` : 'there was no database here before' };
}
