import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-backups-'));
const dataDir = path.join(root, 'data');
process.env.DATA_DIR = dataDir;
process.env.MOCK_MODE = 'false';
process.env.ADMIN_INITIAL_PASSWORD = 'Zq7!mN4pRt9W';
process.env.SECRET_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef';

type Backups = typeof import('../services/backups');
type Settings = typeof import('../security/settings');
let backups: Backups;
let settings: Settings;
let db: typeof import('../db/database');

before(async () => {
  db = await import('../db/database');
  backups = await import('../services/backups');
  settings = await import('../security/settings');
  (await import('../security/boot')).bootstrapSecurity();
});

after(() => {
  db.closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('restoring a backup', () => {
  let backup: string;

  before(async () => {
    settings.setSetting('test.restore', 'before');
    backup = (await backups.createBackup('manual', 'test')).file;
    settings.setSetting('test.restore', 'after');
  });

  const folder = (name: string) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    return dir;
  };

  /** What is on the disk when Nexora is cut off: the latest changes are in the `-wal` only. */
  const cutOff = (name: string) => {
    const dir = folder(name);
    for (const suffix of ['', '-wal']) fs.copyFileSync(path.join(dataDir, `homelab.db${suffix}`), path.join(dir, `homelab.db${suffix}`));
    assert.ok(fs.statSync(path.join(dir, 'homelab.db-wal')).size > 0);
    return dir;
  };

  /** As it is done for real: with the command, while Nexora is stopped. */
  const restore = (dir: string, file: string) => {
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/dashboardctl.ts', 'restore', file], {
      cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8',
    });
    return { ok: child.status === 0, out: child.stdout + child.stderr };
  };

  const valueIn = (file: string) => {
    const opened = new Database(file, { fileMustExist: true });
    try {
      assert.equal(opened.pragma('integrity_check', { simple: true }), 'ok');
      return (opened.prepare(`SELECT value FROM settings WHERE key = 'test.restore'`).get() as { value: string }).value;
    } finally {
      opened.close();
    }
  };

  const kept = (dir: string) => fs.readdirSync(dir).filter((f) => /\.pre-restore-\d+$/.test(f)).map((f) => path.join(dir, f));
  const unfinished = (dir: string) => fs.readdirSync(dir).filter((f) => f.includes('.restoring'));

  it('works on a new machine, where there is no database yet', () => {
    const dir = folder('new-machine');
    const { ok, out } = restore(dir, backup);
    assert.ok(ok, out);
    assert.equal(valueIn(path.join(dir, 'homelab.db')), 'before');
    assert.deepEqual([...kept(dir), ...unfinished(dir)], []);
    assert.equal(fs.statSync(path.join(dir, 'homelab.db')).mode & 0o777, 0o600);
  });

  it('is not undone by changes that were cut off, and can itself be undone', () => {
    const dir = cutOff('cut-off');
    const { ok, out } = restore(dir, backup);
    assert.ok(ok, out);
    assert.equal(valueIn(path.join(dir, 'homelab.db')), 'before');
    const [old, ...more] = kept(dir);
    assert.deepEqual(more, []);

    const back = restore(dir, old);
    assert.ok(back.ok, back.out);
    assert.equal(valueIn(path.join(dir, 'homelab.db')), 'after', 'the old database was kept without its latest changes');
  });

  it('reads a backup from a folder it may not write to', () => {
    const from = folder('read-only');
    fs.copyFileSync(backup, path.join(from, 'backup.db'));
    fs.chmodSync(from, 0o500);
    try {
      const dir = folder('from-read-only');
      const { ok, out } = restore(dir, path.join(from, 'backup.db'));
      assert.ok(ok, out);
      assert.equal(valueIn(path.join(dir, 'homelab.db')), 'before');
    } finally {
      fs.chmodSync(from, 0o700);
    }
  });

  it('leaves everything as it was when the backup is no good', () => {
    const dir = cutOff('bad-backup');
    const cut = path.join(root, 'half.db');
    fs.writeFileSync(cut, fs.readFileSync(backup).subarray(0, fs.statSync(backup).size / 2));
    const noise = path.join(root, 'noise.db');
    fs.writeFileSync(noise, 'This is not a database. '.repeat(100));
    for (const [file, why] of [[cut, /cannot use this backup/], [noise, /not a database/], [path.join(root, 'none.db'), /ENOENT/], [path.join(dir, 'homelab.db'), /not the live database/]] as const) {
      const { ok, out } = restore(dir, file);
      assert.equal(ok, false, file);
      assert.match(out, why);
      assert.doesNotMatch(out, /restart the backend/);
    }
    assert.deepEqual([...kept(dir), ...unfinished(dir)], []);
    assert.equal(valueIn(path.join(dir, 'homelab.db')), 'after');
  });
});

describe('scheduled backups', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  /** A Wednesday. Local time, as the schedule is. */
  const at = (day: number, hour: number, minute = 0) => new Date(2027, 1, day, hour, minute, 5).getTime();
  const made = (status = 'ok') =>
    (db.getDb().prepare(`SELECT type FROM backups WHERE type <> 'manual' AND status = ? ORDER BY rowid`).all(status) as Array<{ type: string }>).map((b) => b.type);
  const folder = path.join(dataDir, 'backups');

  let run: (now: number) => Promise<void>;
  let messages: string[];

  before(async () => {
    run = (await import('../services/backupScheduler')).runSchedule;
    const { notifyDispatcher } = await import('../services/notifyDispatch');
    mock.method(notifyDispatcher, 'notifyBackupFailure', (type: string) => void messages.push(type));
  });

  beforeEach(() => {
    messages = [];
    db.getDb().prepare(`DELETE FROM backups`).run();
    db.getDb().prepare(`DELETE FROM settings WHERE key LIKE 'backup.last.%'`).run();
    db.getDb().prepare('UPDATE users SET created_at = ?').run(at(10, 12));
  });

  const doneUpTo = (now: number) => {
    for (const type of ['daily', 'weekly', 'monthly']) settings.setSetting(`backup.last.${type}`, new Date(now).toISOString());
  };

  it('are made at their time, once', async () => {
    doneUpTo(at(10, 3));
    await run(at(11, 2, 59));
    assert.deepEqual(made(), []);
    await run(at(11, 3));
    await run(at(11, 3, 1));
    await run(at(11, 23));
    assert.deepEqual(made(), ['daily']);
    await run(at(12, 3));
    assert.deepEqual(made(), ['daily', 'daily']);
  });

  it('are made up for when Nexora was not running, one of each kind', async () => {
    doneUpTo(at(10, 3));
    await run(at(11, 9, 30));
    assert.deepEqual(made(), ['daily']);
    // Off over the Sunday and the first of the month
    await run(new Date(2027, 2, 4, 20).getTime());
    assert.deepEqual(made(), ['daily', 'daily', 'weekly', 'monthly']);
  });

  it('are not made up for from before Nexora was set up', async () => {
    await run(at(10, 12, 1));
    assert.deepEqual(made(), []);
    await run(at(11, 8));
    assert.deepEqual(made(), ['daily']);
  });

  it('understand what older versions wrote down, and a clock that was wrong', async () => {
    for (const type of ['daily', 'weekly', 'monthly']) settings.setSetting(`backup.last.${type}`, '2027-02-10');
    await run(at(10, 23));
    assert.deepEqual(made(), []);
    await run(at(12, 3));
    assert.deepEqual(made(), ['daily']);
    settings.setSetting('backup.last.daily', '2031-01-01T03:00:00.000Z');
    await run(at(12, 4));
    assert.deepEqual(made(), ['daily', 'daily']);
  });

  it('are tried again every hour after a failure, with one message and one line in the list', async () => {
    doneUpTo(at(10, 3));
    fs.rmSync(folder, { recursive: true, force: true });
    fs.writeFileSync(folder, 'in the way');
    await run(at(11, 3));
    await run(at(11, 3, 1));
    assert.deepEqual([messages, made('failed')], [['daily'], ['daily']]);
    // The list keeps the time of the real clock, so this one has to be later than the slot
    db.getDb().prepare('UPDATE backups SET created_at = ?').run(at(11, 3));
    mock.timers.enable({ apis: ['Date'], now: at(11, 4) });
    try {
      await run(at(11, 3) + HOUR);
    } finally {
      mock.timers.reset();
    }
    assert.deepEqual([messages, made('failed')], [['daily'], ['daily']]);

    fs.rmSync(folder);
    await run(at(11, 4, 30));
    assert.deepEqual(made(), []);
    await run(at(11, 5));
    assert.deepEqual(made(), ['daily']);
    assert.equal(fs.readdirSync(folder).filter((f) => f.endsWith('.db')).length, 1);
  });

  it('are not started twice when one takes long', async () => {
    doneUpTo(at(10, 3));
    await Promise.all([run(at(11, 3)), run(at(11, 3, 1)), run(at(11, 3, 2))]);
    assert.deepEqual(made(), ['daily']);
  });

  it('are left alone when switched off', async () => {
    doneUpTo(at(10, 3));
    settings.setSetting('backup.enabled', false);
    await run(at(20, 3));
    settings.setSetting('backup.enabled', true);
    assert.deepEqual(made(), []);
  });
});
