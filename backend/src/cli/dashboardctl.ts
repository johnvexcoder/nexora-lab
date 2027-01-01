#!/usr/bin/env node
/**
 * dashboardctl — the Nexora Lab administration & recovery CLI.
 *
 * Usage:
 *   npm run dashboardctl -- status
 *   npm run dashboardctl -- backup
 *   npm run dashboardctl -- restore <file-or-backup-id>
 *   npm run dashboardctl -- recover <recovery kit or folder> [--list] [--from <storage>] [--at <time>]
 *   npm run dashboardctl -- recovery
 *   npm run dashboardctl -- reset-admin [--password <pw>] [--username <u>]
 *   npm run dashboardctl -- reset-settings
 *   npm run dashboardctl -- disable-feature <feature-id>
 *   npm run dashboardctl -- disable-integration <integration-id>
 *   npm run dashboardctl -- emergency-unlock
 *   npm run dashboardctl -- verify-db
 *   npm run dashboardctl -- repair-db
 *   npm run dashboardctl -- key-to-file
 *   npm run dashboardctl -- rotate-secrets
 *   npm run dashboardctl -- seed-users
 *
 * Everything runs directly against the DATA_DIR SQLite database. No HTTP
 * server is started, so recovery works even when the app won't boot.
 */
import { config } from '../config';
import { getDb, closeDb } from '../db/database';
import {
  getAllSettings,
  setSetting,
  getFeaturesMap,
  settingsDefaults,
  publicFeatureStatus,
} from '../security/settings';
import { listUsers, createUser, getUserByUsername, updateUser, countUsers } from '../security/users';
import { endAccess, inShort } from '../security/access';
import { createBackup, listBackups, restoreBackup } from '../services/backups';
import { keyToFile, rotateSecrets } from '../security/secrets';
import { checkBackup } from '../services/checkBackup';
import { otherInstance } from '../services/instanceLock';
import { envKey } from '../copies/bringBack';
import { fetchCopy, findSources, placeKey, workFile, WrongKeyError } from '../copies/recovery';
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const [cmd, ...args] = process.argv.slice(2);

function fail(message: string): never {
  console.error(`[dashboardctl] ${message}`);
  process.exit(1);
}

function requireCmd(): void {
  if (!cmd) {
    console.log(USAGE);
    process.exit(0);
  }
}

const USAGE = `
dashboardctl — Nexora Lab administration & recovery CLI

Commands:
  status                    Show system/database/security overview
  logs [n]                  Tail the backend log file (default 100 lines)
  backup                    Create a manual backup (DB + manifest)
  restore <file|id>         Restore from a backup file or listed backup id
  recover <kit|folder>      Bring Nexora back from a copy on a NAS or cloud storage.
                            Asks for the recovery code, or takes NEXORA_RECOVERY_CODE.
                            --list shows the copies, --from <storage> and --at <time> pick one
  recovery                  Guided recovery: verify DB, show latest backup
  reset-admin               Reset/initialise the admin account
  reset-settings            Restore factory default settings & feature flags
  disable-feature <id>      Disable a feature flag
  disable-integration <id>  Disable an integration
  emergency-unlock          Clear the emergency lock (trusted operator)
  verify-db                 Run SQLite integrity checks
  repair-db                 Pre-backup + checkpoint/reindex/vacuum
  key-to-file               Move SECRET_ENCRYPTION_KEY to a file, so that it can be rotated
  rotate-secrets            Re-encrypt integration secrets with a new key
`;

requireCmd();

async function main(): Promise<void> {
  switch (cmd) {
    case 'status':
      status();
      break;
    case 'logs': {
      const n = args[0] ? Number.parseInt(args[0], 10) : 100;
      logs(n);
      break;
    }
    case 'backup': {
      const backup = await createBackup('manual', 'dashboardctl');
      console.log(`[dashboardctl] backup created: ${backup.file} (${backup.size} bytes)`);
      break;
    }
    case 'restore':
      await alone();
      restore();
      break;
    case 'recover':
      await recover();
      break;
    case 'recovery':
      recovery();
      break;
    case 'reset-admin':
      resetAdmin();
      break;
    case 'reset-settings':
      resetSettings();
      break;
    case 'disable-feature':
      disableFeature();
      break;
    case 'disable-integration':
      disableIntegration();
      break;
    case 'emergency-unlock':
      setSetting('security.emergencyLock', 'false');
      console.log('[dashboardctl] emergency lock cleared.');
      break;
    case 'verify-db':
      verifyDb();
      break;
    case 'repair-db':
      await repairDb();
      break;
    case 'key-to-file':
      console.log(`[dashboardctl] key written to ${keyToFile()}. Now remove SECRET_ENCRYPTION_KEY from .env, then run rotate-secrets.`);
      break;
    case 'rotate-secrets':
      await rotate();
      break;
    default:
      fail(`unknown command: ${cmd}`);
  }
}

function status(): void {
  getDb();
  const users = listUsers();
  const settings = getAllSettings();
  const features = getFeaturesMap();
  const backups = listBackups(3);
  console.log('[dashboardctl] ===== Nexora Lab status =====');
  console.log(`  data dir      : ${config.dataDir}`);
  console.log(`  database      : ${getDb() ? 'open' : 'error'}`);
  console.log(`  users         : ${users.length}`);
  for (const u of users) {
    console.log(`    - ${u.username} (${u.role})${u.twoFactorEnabled ? ' [2FA]' : ''}${u.disabled ? ' [DISABLED]' : ''}`);
  }
  console.log(`  read-only     : ${settings['security.readOnly']}`);
  console.log(`  safe mode     : ${settings['security.safeMode']}`);
  console.log(`  emergency lock: ${settings['security.emergencyLock']}`);
  console.log(`  2FA required  : ${settings['security.twoFactorEnabled']}`);
  console.log(`  audit log     : ${settings['security.auditEnabled']}`);
  console.log(`  guest access  : ${settings['access.guest.enabled']}`);
  console.log('  feature flags :');
  for (const [id, enabled] of Object.entries(features)) console.log(`    ${enabled ? 'ON ' : 'OFF'} ${id}`);
  if (backups.length) {
    console.log('  latest backups:');
    for (const b of backups) console.log(`    ${b.type.padEnd(7)} ${b.status.padEnd(7)} ${new Date(b.createdAt).toISOString()} ${b.file}`);
  } else {
    console.log('  latest backups: (none yet)');
  }
}

function logs(n: number): void {
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const file = path.join(config.dataDir, 'homelab.log');
  if (!fs.existsSync(file)) {
    console.log('[dashboardctl] no log file at ' + file + ' (log to file is not enabled in this deployment).');
    return;
  }
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-n);
  console.log(lines.join('\n'));
}

/** What replaces the database must not do so under a running Nexora. */
async function alone(): Promise<void> {
  const other = await otherInstance();
  if (other) fail(`Nexora is still running on ${config.dataDir} (process ${other.pid} on ${other.host}). Stop it first.`);
}

const option = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : (args[at + 1] ?? fail(`${name} needs a value`));
};

async function recover(): Promise<void> {
  const from = args[0];
  if (!from || from.startsWith('--')) fail('usage: dashboardctl recover <recovery kit or folder> [--list] [--from <storage>] [--at <time>]');
  if (!existsSync(from)) fail(`${from} isn't there.`);
  const [only, when] = [option('--from'), option('--at')];
  const before = when === undefined ? Infinity : Date.parse(when);
  if (Number.isNaN(before)) fail(`"${when}" is not a time. Use one like 2027-01-31T18:00.`);
  await alone();

  const code = process.env.NEXORA_RECOVERY_CODE || (await ask('[dashboardctl] recovery code: '));
  const { kit, sources } = await findSources(from, code, (line) => console.log(`[dashboardctl]   ${line}`)).catch((err: Error) => fail(err.message));
  const choices = sources
    .filter((s) => only === undefined || s.name === only)
    .flatMap((s) => s.copies.filter((c) => c.at <= before).map((copy) => ({ ...s, copy })))
    .sort((a, b) => b.copy.at - a.copy.at);
  if (args.includes('--list')) {
    for (const c of choices) console.log(`  ${new Date(c.copy.at).toISOString()}  ${c.name}`);
    return;
  }
  if (choices.length === 0) fail('there is no copy to use.');

  for (const { name, remote, copies, copy } of choices.slice(0, 10)) {
    console.log(`[dashboardctl] fetching the copy from ${new Date(copy.at).toISOString()} on ${name}`);
    const target = workFile('recover');
    try {
      const { secretsKey } = await fetchCopy(remote, copies, copy, Buffer.from(kit.key, 'hex'), target);
      checkBackup(target);
      const keyFile = placeKey(secretsKey, envKey());
      if (keyFile) console.log(`[dashboardctl] the key for stored passwords is in ${keyFile}`);
      const result = restoreBackup(target);
      if (!result.restored) fail(result.message);
      console.log(`[dashboardctl] ${result.message}`);
      console.log('[dashboardctl] Start Nexora now. Sign in as before.');
      return;
    } catch (err) {
      if (err instanceof WrongKeyError) fail(err.message);
      console.log(`[dashboardctl] this one can't be used: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(target + suffix, { force: true });
    }
  }
  fail('none of the newest copies can be used. Try an older one with --at.');
}

async function ask(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

function restore(): void {
  const target = args[0];
  if (!target) fail('usage: dashboardctl restore <file-or-backup-id>');
  let file = target;
  if (!file.includes('/')) {
    const row = getDb().prepare('SELECT file FROM backups WHERE id = ?').get(target) as { file: string } | undefined;
    if (row) file = row.file;
  }
  const result = restoreBackup(file);
  console.log(`[dashboardctl] restore ${result.restored ? 'OK' : 'FAILED'}: ${result.message}`);
  if (result.restored) console.log('[dashboardctl] restart the backend for the restored database to take effect.');
  process.exit(result.restored ? 0 : 1);
}

function recovery(): void {
  console.log('[dashboardctl] ===== recovery guide =====');
  verifyDbSoft();
  const backups = listBackups(5);
  if (backups.length) {
    console.log(`[dashboardctl] latest backups (restore with: dashboardctl restore <id>):`);
    for (const b of backups) console.log(`  ${b.id.padEnd(12)} ${b.type.padEnd(8)} ${b.status.padEnd(7)} ${new Date(b.createdAt).toISOString()}`);
  } else {
    console.log('[dashboardctl] WARNING: no backups exist yet. Create one with: dashboardctl backup');
  }
  const users = listUsers();
  if (users.length === 0) {
    console.log('[dashboardctl] no users — re-create the admin account with: dashboardctl reset-admin');
  }
  console.log('[dashboardctl] if the app will not start: run `dashboardctl repair-db` or restore a backup.');
}

function resetAdmin(): void {
  getDb();
  const passwordFlag = args.findIndex((a) => a === '--password');
  const usernameFlag = args.findIndex((a) => a === '--username');
  const username = usernameFlag !== -1 ? args[usernameFlag + 1] : 'admin';
  const password = passwordFlag !== -1 ? args[passwordFlag + 1] : randomBytes(18).toString('base64url');
  const existing = getUserByUsername(username);
  if (existing) {
    // Whoever has a shell on this machine is in anyway; an authenticator app that is gone must not keep them out
    updateUser(existing.id, { password, disabled: false, withoutTwoFactor: true });
    console.log(`[dashboardctl] password reset for '${username}'. ${inShort(endAccess(existing.id))}.`);
  } else {
    createUser({ username, role: 'SUPER_ADMIN', password, name: 'System Administrator' });
    console.log(`[dashboardctl] created SUPER_ADMIN '${username}'.`);
  }
  if (passwordFlag === -1) {
    console.log(`[dashboardctl] NEW PASSWORD: ${password}`);
    console.log('[dashboardctl] store it securely and change it after the next login.');
  }
}

function resetSettings(): void {
  getDb();
  const defaults = settingsDefaults();
  for (const [key, value] of Object.entries(defaults)) setSetting(key, value);
  for (const f of publicFeatureStatus()) setSetting(`feature.${f.id}`, String(f.enabled));
  console.log('[dashboardctl] settings reset to defaults. Config snapshots were not touched.');
}

function disableFeature(): void {
  const id = args[0];
  if (!id) fail('usage: dashboardctl disable-feature <feature-id>');
  getDb();
  const statuses = publicFeatureStatus();
  if (!statuses.some((f) => f.id === id)) fail(`unknown feature '${id}'. Available: ${statuses.map((f) => f.id).join(', ')}`);
  setSetting(`feature.${id}`, 'false');
  if (id === 'guest_mode') setSetting('access.guest.enabled', 'false');
  console.log(`[dashboardctl] feature '${id}' disabled.`);
}

function disableIntegration(): void {
  const id = args[0];
  if (!id) fail('usage: dashboardctl disable-integration <integration-id>');
  getDb();
  const res = getDb().prepare('UPDATE integrations SET enabled = 0, status = ? WHERE id = ?').run('disabled', id);
  if (res.changes === 0) fail(`integration '${id}' not found.`);
  console.log(`[dashboardctl] integration '${id}' disabled.`);
}

function verifyDb(): void {
  const db = getDb();
  const ic = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
  const qc = db.pragma('quick_check') as Array<{ quick_check: string }>;
  console.log(`[dashboardctl] integrity_check: ${ic[0].integrity_check}`);
  console.log(`[dashboardctl] quick_check     : ${qc[0].quick_check}`);
  if (ic[0].integrity_check !== 'ok') fail('database corruption detected — run `dashboardctl repair-db` or restore a backup.');
  console.log('[dashboardctl] database OK.');
}

function verifyDbSoft(): void {
  try {
    const db = getDb();
    const ic = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    console.log(`[dashboardctl] integrity_check: ${ic[0].integrity_check}`);
  } catch (err) {
    console.log(`[dashboardctl] integrity_check: FAILED (${String(err)})`);
  }
}

async function repairDb(): Promise<void> {
  const db = getDb();
  console.log('[dashboardctl] pre-repair backup…');
  const backup = await createBackup('manual', 'pre-repair');
  console.log(`[dashboardctl] pre-repair backup at ${backup.file}`);
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('journal_mode = DELETE');
    db.pragma('foreign_keys = OFF');
    db.exec('REINDEX;');
    db.exec('VACUUM;');
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    const ic = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    console.log(`[dashboardctl] post-repair integrity_check: ${ic[0].integrity_check}`);
  } catch (err) {
    closeDb();
    console.error('[dashboardctl] repair failed:', String(err));
    console.log('[dashboardctl] restore the pre-repair backup with: dashboardctl restore ' + backup.id);
    process.exit(1);
  }
  console.log('[dashboardctl] repair complete. restart the backend.');
}

async function rotate(): Promise<void> {
  getDb();
  if (process.env.SECRET_ENCRYPTION_KEY) fail('The key comes from SECRET_ENCRYPTION_KEY. Run key-to-file, remove it from .env, then run this again.');
  const backup = await createBackup('manual', 'pre-key-rotation');
  console.log(`[dashboardctl] Pre-rotation backup: ${backup.file}`);
  const result = rotateSecrets();
  console.log(`[dashboardctl] re-encrypted ${result.reencrypted} integration secret set(s) with the new key.`);
  console.log('[dashboardctl] keep the OLD key safe until you are sure nothing needs decryption (older backups).');
}

main().catch((err) => {
  console.error('[dashboardctl] fatal:', err);
  process.exit(1);
});
