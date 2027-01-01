import './tempData';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { BadCopyError, CopyWriter, nameOf, parseName, readCopy, restoreCopy, type Named } from '../copies/format';
import { expired } from '../copies/keep';

process.env.MOCK_MODE = 'false';
process.env.ADMIN_INITIAL_PASSWORD = 'Zq7!mN4pRt9W';
process.env.SECRET_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-copies-'));
let n = 0;
const fresh = () => path.join(root, `f${n++}`);
const folder = () => {
  const dir = fresh();
  fs.mkdirSync(dir);
  return dir;
};

let db: typeof import('../db/database');
let snapshot: typeof import('../copies/snapshot');
let engine: typeof import('../copies/engine');
let store: typeof import('../copies/store');
let recovery: typeof import('../copies/recovery');
let settings: typeof import('../security/settings');

before(async () => {
  db = await import('../db/database');
  snapshot = await import('../copies/snapshot');
  engine = await import('../copies/engine');
  store = await import('../copies/store');
  recovery = await import('../copies/recovery');
  settings = await import('../security/settings');
  (await import('../security/boot')).bootstrapSecurity();
  db.getDb().exec('CREATE TABLE test_rows (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER, filler BLOB)');
  const add = db.getDb().prepare('INSERT INTO test_rows (a, b, filler) VALUES (?, ?, ?)');
  db.getDb().transaction(() => {
    for (let i = 0; i < 2_000; i++) add.run(0, 0, randomBytes(1_500));
  })();
});
after(() => {
  db.closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the file of a copy', () => {
  const key = randomBytes(32);
  const PAGE = 4_096;
  const page = (i: number) => Buffer.alloc(PAGE, i % 251);

  async function make(pages: number[], o: { base?: string; of?: number; all?: string } = {}) {
    const { createHash } = await import('node:crypto');
    const { hashPage } = await import('../copies/format');
    const file = fresh();
    const total = o.of ?? pages.length;
    const head = { id: randomBytes(8).toString('hex'), base: o.base ?? null, at: 1_700_000_000_000, pageSize: PAGE, pages: total };
    const writer = await CopyWriter.create(file, key, head, { secretsKey: 'aa' });
    for (const i of pages) await writer.add(i, page(i));
    const all = createHash('sha256');
    for (let i = 0; i < total; i++) all.update(hashPage(page(i)));
    await writer.finish(o.all ?? all.digest('hex'));
    return { file, id: head.id };
  }
  const range = (count: number) => Array.from({ length: count }, (_, i) => i);
  const read = (file: string, k = key) => readCopy(file, k, async () => undefined);

  it('gives back exactly what went in, over many frames', async () => {
    const { file } = await make(range(700));
    const out = fresh();
    const { inside } = await restoreCopy({ copy: file, base: null }, key, out);
    assert.equal(inside.secretsKey, 'aa');
    assert.deepEqual(fs.readFileSync(out), Buffer.concat(range(700).map(page)));
  });

  it('puts a base and what changed together, also when the database shrank', async () => {
    const base = await make(range(600));
    const diff = await make([3, 4, 5, 90], { base: base.id, of: 300 });
    const out = fresh();
    await restoreCopy({ copy: diff.file, base: base.file }, key, out);
    assert.deepEqual(fs.readFileSync(out), Buffer.concat(range(300).map(page)));
    const other = await make(range(600));
    await assert.rejects(restoreCopy({ copy: diff.file, base: other.file }, key, fresh()), BadCopyError);
    await assert.rejects(restoreCopy({ copy: diff.file, base: null }, key, fresh()), BadCopyError);
  });

  it('notices every change', async () => {
    const { file } = await make(range(700));
    const good = fs.readFileSync(file);
    const broken = async (bytes: Buffer, k = key) => {
      const copy = fresh();
      fs.writeFileSync(copy, bytes);
      await assert.rejects(read(copy, k), (err: Error) => err instanceof BadCopyError, `${bytes.length}`);
    };
    for (const at of [0, 9, 20, 40, 200, good.length >> 1, good.length - 1]) {
      const bytes = Buffer.from(good);
      bytes[at] ^= 1;
      await assert.rejects(async () => {
        const copy = fresh();
        fs.writeFileSync(copy, bytes);
        await read(copy);
      }, `byte ${at}`);
    }
    await broken(good.subarray(0, good.length - 5));
    await broken(good, randomBytes(32));

    // Frames: cut off after a whole one, and in another order
    const frames: Buffer[] = [];
    let at = 8;
    while (at < good.length) {
      const length = 4 + good.readUInt32BE(at);
      frames.push(good.subarray(at, at + length));
      at += length;
    }
    assert.ok(frames.length > 4);
    const start = good.subarray(0, 8);
    await broken(Buffer.concat([start, ...frames.slice(0, -1)]));
    await broken(Buffer.concat([start, frames[0], frames[1], frames[3], frames[2], ...frames.slice(4)]));
    await read(file);
  });

  it('checks the result as a whole', async () => {
    const { file } = await make(range(10), { all: 'ff' });
    await assert.rejects(restoreCopy({ copy: file, base: null }, key, fresh()), /not what was copied/);
  });

  it('says in its name all it takes to clean up', () => {
    const full = { id: '0123456789abcdef', base: null, at: Date.UTC(2027, 0, 2, 3, 4, 5) };
    assert.equal(nameOf(full), '20270102T030405Z-full-0123456789abcdef.nxcopy');
    assert.deepEqual(parseName(nameOf(full)), { ...full, name: nameOf(full), part: false });
    const diff = { ...full, base: 'fedcba9876543210' };
    assert.deepEqual(parseName(`${nameOf(diff)}.part`), { ...diff, name: `${nameOf(diff)}.part`, part: true });
    for (const other of ['recovery.json', 'photo.jpg', '../20270102T030405Z-full-0123456789abcdef.nxcopy', '']) assert.equal(parseName(other), null);
  });
});

describe('which copies stay', () => {
  const NOW = Date.UTC(2027, 5, 15, 12);
  const keep = { allHours: 24, days: 30, most: 0 };
  /** One full copy a day, and others in between that build on it. */
  const history = (days: number, perDay: number): Named[] => {
    const all: Named[] = [];
    for (let d = days - 1; d >= 0; d--) {
      for (let i = 0; i < perDay; i++) {
        const at = NOW - d * DAY - (perDay - 1 - i) * (DAY / perDay);
        all.push({ name: `${d}-${i}`, id: `${d}-${i}`, base: i === 0 ? null : `${d}-0`, at, part: false });
      }
    }
    return all;
  };
  const left = (all: Named[], k = keep, now = NOW) => {
    const gone = new Set(expired(all, k, now));
    return all.filter((c) => !gone.has(c));
  };

  it('all of the last day, then one a day, and what they build on', () => {
    const all = history(60, 24);
    const stay = left(all);
    for (const c of all.filter((x) => NOW - x.at < DAY)) assert.ok(stay.includes(c), c.name);
    const older = stay.filter((c) => NOW - c.at >= DAY + 12 * HOUR);
    const days = new Set(older.map((c) => new Date(c.at).toLocaleDateString('en-CA')));
    assert.ok(days.size >= 28 && days.size <= 30, String(days.size));
    assert.ok(older.length <= 2 * days.size + 1, `${older.length} files for ${days.size} days`);
    for (const c of stay) assert.ok(c.base === null || stay.some((b) => b.id === c.base), `${c.name} lost its base`);
    assert.equal(left(stay).length, stay.length);
  });

  it('never the newest one, whatever the plan or the clock says', () => {
    const all = history(3, 4);
    const newest = all.at(-1)!;
    for (const k of [keep, { allHours: 0, days: 0, most: 0 }, { allHours: 0, days: 0, most: 1 }]) {
      for (const now of [NOW, NOW + 400 * DAY, NOW - 400 * DAY]) assert.ok(left(all, k, now).includes(newest));
    }
    // Two months switched off: nothing has expired because of that
    assert.deepEqual(left(all, keep, NOW + 60 * DAY), left(all));
    assert.equal(left(all, keep, NOW - 400 * DAY).length, all.length);
  });

  it('a limit counts copies, not what they build on', () => {
    const stay = left(history(10, 24), { ...keep, most: 5 });
    assert.equal(stay.filter((c) => c.base !== null).length, 5);
    assert.ok(stay.length <= 6);
  });

  it('a file that was cut off goes after a day', () => {
    const part = (age: number): Named => ({ name: `p${age}`, id: 'x', base: null, at: NOW - age, part: true });
    assert.deepEqual(expired([part(HOUR), part(2 * DAY)], keep, NOW).map((c) => c.name), [`p${2 * DAY}`]);
  });
});

describe('copying the database while it is in use', () => {
  const key = randomBytes(32);
  const open = async (made: import('../copies/snapshot').Made) => {
    const target = fresh();
    await restoreCopy({ copy: made.file, base: made.base?.file ?? null }, key, target);
    return new Database(target, { readonly: false });
  };
  // The caller's to delete, as the engine does
  after(() => {
    for (const f of fs.readdirSync(snapshot.workDir()).filter((x) => x.includes('-diff-'))) fs.rmSync(path.join(snapshot.workDir(), f));
  });
  const sum = (d: Database.Database) => d.prepare('SELECT SUM(a) AS a, SUM(b) AS b, COUNT(*) AS n FROM test_rows').get() as { a: number; b: number; n: number };

  it('a full one first, then only what changed', async () => {
    const full = await snapshot.makeCopy(key, 1_000_000);
    assert.equal(full.base, null);
    db.getDb().prepare('UPDATE test_rows SET a = 7 WHERE id = 5').run();
    const small = await snapshot.makeCopy(key, 2_000_000);
    assert.equal(small.base?.name, full.name);
    assert.ok(small.size < full.size / 20, `${small.size} of ${full.size}`);
    const d = await open(small);
    assert.equal(d.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(sum(d).a, 7);
    d.close();
  });

  it('is of one moment, although writing goes on', async () => {
    const write = db.getDb().transaction((v: number) => {
      // The same in two far apart places, or the copy is of two moments
      db.getDb().prepare('UPDATE test_rows SET a = ? WHERE id % 50 = 0').run(v);
      db.getDb().prepare('UPDATE test_rows SET b = ? WHERE id % 50 = 0').run(v);
      db.getDb().prepare('INSERT INTO test_rows (a, b, filler) VALUES (0, 0, ?)').run(randomBytes(3_000));
    });
    db.getDb().prepare('UPDATE test_rows SET a = 0, b = 0').run();
    let writes = 0;
    const timer = setInterval(() => write(++writes), 15);
    try {
      for (let i = 0; i < 4; i++) {
        const before = writes;
        // Every other one from scratch
        const made = await snapshot.makeCopy(i % 2 ? key : randomBytes(32), 3_000_000 + i);
        assert.ok(writes > before, 'nothing was written meanwhile');
        if (i % 2 === 0) continue;
        const d = await open(made);
        assert.equal(d.pragma('integrity_check', { simple: true }), 'ok');
        const { a, b } = sum(d);
        assert.equal(a, b);
        d.close();
      }
    } finally {
      clearInterval(timer);
    }
    // And the original has taken no harm
    assert.equal(db.getDb().pragma('integrity_check', { simple: true }), 'ok');
  });

  it('keeps the locks of the database: another program still can not write in between', async () => {
    await snapshot.makeCopy(key, 4_000_000);
    db.getDb().exec('BEGIN IMMEDIATE');
    try {
      const script = `const D=require('better-sqlite3');const d=new D(process.argv[1],{timeout:50});try{d.exec('BEGIN IMMEDIATE');console.log('got in')}catch(e){console.log(e.code)}`;
      const other = spawnSync(process.execPath, ['-e', script, db.dbFilePath()], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8' });
      assert.match(other.stdout, /SQLITE_BUSY/, other.stderr);
    } finally {
      db.getDb().exec('ROLLBACK');
    }
  });

  it('starts anew after a day, with another key, and when the base is gone', async () => {
    const first = await snapshot.makeCopy(key, 10 * DAY);
    assert.ok((await snapshot.makeCopy(key, 10 * DAY + HOUR)).base);
    const nextDay = await snapshot.makeCopy(key, 11 * DAY + HOUR);
    assert.equal(nextDay.base, null);
    assert.ok(!fs.existsSync(first.file));
    assert.equal((await snapshot.makeCopy(randomBytes(32), 11 * DAY + 2 * HOUR)).base, null);
    const last = await snapshot.makeCopy(key, 11 * DAY + 3 * HOUR);
    fs.rmSync(last.file);
    assert.equal((await snapshot.makeCopy(key, 11 * DAY + 4 * HOUR)).base, null);
  });
});

describe('taking copies to storages', () => {
  const T = Date.UTC(2027, 2, 1, 12);
  const add = (at: string, over: object = {}, name = path.basename(at)) => {
    const input = store.storageSchema.parse({ name, kind: 'folder', config: { path: at }, ...over });
    return store.saveStorage(input, store.resolveInput(input), {}, undefined, T);
  };
  const at = (dir: string) => path.join(dir, `nexora-${store.labId()}`);
  const ready = (dir: string) => fs.mkdirSync(at(dir));
  const copiesIn = (dir: string) => fs.readdirSync(at(dir)).filter((f) => f.endsWith('.nxcopy'));
  const messages = () => db.getDb().prepare('SELECT message FROM alert_deliveries ORDER BY id').all().map((r) => JSON.parse((r as { message: string }).message) as { title: string; text: string });

  before(async () => {
    // Somebody who wants to hear about Nexora itself. Nothing listens there, so messages stay in the queue
    const { createIntegration } = await import('../services/integrations');
    const { id } = createIntegration({ name: 'ch', kind: 'webhook', enabled: true, config: { url: 'http://127.0.0.1:9/' }, secrets: {} } as never);
    const { setRoute } = await import('../alerts/channels');
    setRoute(id, { minSeverity: 'info', hosts: [], resolved: true, system: true, repeatMinutes: 0 });
  });
  beforeEach(() => {
    db.getDb().exec('DELETE FROM copy_storages; DELETE FROM alert_deliveries');
  });
  afterEach(() => assert.deepEqual(fs.readdirSync(snapshot.workDir()).filter((f) => !/^base\.|-full-/.test(f)), [], 'something was left in the work folder'));

  it('a new storage gets the full copy too, and all of them the same one', async () => {
    const [a, b] = [folder(), folder()];
    ready(a);
    ready(b);
    await engine.copyTo([add(a)], T);
    await engine.copyTo([store.listStorages()[0]], T + HOUR);
    assert.equal(copiesIn(a).length, 2);
    add(b);
    await engine.copyTo(store.listStorages(), T + 2 * HOUR);
    assert.equal(copiesIn(a).length, 3);
    assert.equal(copiesIn(b).length, 2);
    const { state } = store.listStorages()[1];
    assert.equal(state.okAt, T + 2 * HOUR);
    assert.equal(state.count, 2);
    assert.ok(state.bytes! > 1_000_000);
    assert.equal(state.testedAt, T + 2 * HOUR, 'the first copy is tried out at once');
    assert.equal(state.testError, undefined);
    assert.ok(engine.sizes()!.change! < engine.sizes()!.full / 2);
  });

  it('one that fails keeps nobody else waiting, is told about once, and catches up', async () => {
    const [good, gone] = [folder(), path.join(root, 'not-mounted')];
    ready(good);
    add(good, {}, 'good');
    add(gone, {}, 'gone');
    await engine.copyTo(store.listStorages(), T);
    const [g, x] = store.listStorages();
    assert.equal(g.state.error, undefined);
    assert.match(x.state.error!, /isn't there\. Is it mounted/);
    assert.ok(!fs.existsSync(gone), 'a folder that is not mounted must not be made');
    assert.equal(messages().length, 0);

    await engine.tick(T + 10 * 60_000);
    assert.equal(messages().length, 0, 'too early to worry somebody');
    await engine.tick(T + 40 * 60_000);
    await engine.tick(T + 50 * 60_000);
    assert.deepEqual(messages().map((m) => m.title), ['Backup copies are not arriving']);
    assert.match(messages()[0].text, /No copy has reached "gone" yet/);

    fs.mkdirSync(gone);
    ready(gone);
    await engine.tick(T + 60 * 60_000);
    assert.equal(store.listStorages()[1].state.error, undefined);
    assert.equal(copiesIn(gone).length, 2);
    assert.deepEqual(messages().map((m) => m.title), ['Backup copies are not arriving', 'Backup copies arrive again']);
  });

  it('keeps to the rhythm of each storage', () => {
    const plan = (everySeconds: number) => store.planSchema.parse({ everySeconds });
    const due = (every: number, state: object, now: number) => engine.isDue({ plan: plan(every), state }, now);
    assert.ok(due(600, {}, T));
    assert.ok(!due(600, { triedAt: T, okAt: T }, T + 599_000));
    assert.ok(due(600, { triedAt: T + 20_000, okAt: T + 20_000 }, T + 600_000), 'a slow start must not shift the rhythm');
    assert.ok(due(30, { triedAt: T, okAt: T }, T + 30_000));
    // After a failure sooner than in a day, but not all the time
    assert.ok(!due(86_400, { triedAt: T, error: 'x' }, T + 4 * 60_000));
    assert.ok(due(86_400, { triedAt: T, error: 'x' }, T + 5 * 60_000));
    assert.ok(!due(30, { triedAt: T, error: 'x' }, T + 30_000));
    assert.ok(due(600, { triedAt: T + DAY }, T), 'the clock was ahead');
  });

  it('cleans up, and leaves everything else alone', async () => {
    const dir = folder();
    ready(dir);
    fs.writeFileSync(path.join(at(dir), 'holiday.jpg'), 'x');
    fs.writeFileSync(path.join(dir, '20200101T000000Z-full-0123456789abcdef.nxcopy'), 'of somebody else');
    add(dir, { plan: { keep: { allHours: 1, days: 0 } } });
    for (let i = 0; i < 5; i++) await engine.copyTo(store.listStorages(), T + 100 * DAY + i * HOUR);
    const names = copiesIn(dir);
    assert.equal(names.length, 2, names.join());
    assert.ok(fs.existsSync(path.join(at(dir), 'holiday.jpg')));
    assert.equal(fs.readdirSync(dir).length, 2);
  });

  it('tells when a copy can not be restored, before it is needed', async () => {
    const dir = folder();
    ready(dir);
    add(dir, { plan: { testDays: 7 } });
    await engine.copyTo(store.listStorages(), T + 200 * DAY);
    assert.equal(store.listStorages()[0].state.testError, undefined);
    const file = path.join(at(dir), copiesIn(dir)[0]);
    const bytes = fs.readFileSync(file);
    bytes[bytes.length >> 1] ^= 1;
    fs.writeFileSync(file, bytes);
    await engine.testStorage(store.listStorages()[0], T + 200 * DAY + HOUR);
    assert.match(store.listStorages()[0].state.testError!, /damaged/);
    assert.deepEqual(messages().map((m) => m.title), ['A backup copy did not pass its test']);
  });

  it('tries a storage out before it is used', async () => {
    const { openRemote } = await import('../copies/remotes');
    const dir = folder();
    await engine.tryOut(openRemote('folder', { path: dir }, {}, 'test'));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'nexora-test')), []);
    await assert.rejects(engine.tryOut(openRemote('folder', { path: path.join(root, 'nope') }, {}, 'test')), /isn't there/);
    const { config } = await import('../config');
    assert.throws(() => openRemote('folder', { path: path.join(config.dataDir, 'x') }, {}, 'test'), /wouldn't survive/);
  });

  describe('and back, on a new machine', () => {
    const dir = path.join(root, 'nas');
    let code = '';
    const cli = (data: string, args: string[], env: Record<string, string> = {}) => {
      const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/dashboardctl.ts', 'recover', ...args], {
        cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', env: { ...process.env, SECRET_ENCRYPTION_KEY: '', DATA_DIR: data, NEXORA_RECOVERY_CODE: code, ...env },
      });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    const inside = (data: string, sql: string) => {
      const d = new Database(path.join(data, 'homelab.db'), { readonly: true });
      try {
        return d.prepare(sql).get() as Record<string, unknown>;
      } finally {
        d.close();
      }
    };
    const START = Date.UTC(2027, 3, 1, 8);

    before(async () => {
      db.getDb().exec('DELETE FROM copy_storages');
      fs.mkdirSync(dir);
      ready(dir);
      settings.setSetting('security.smtpPassword', 'the mail password');
      code = recovery.renewRecoveryCode();
      add(dir, {}, 'NAS');
      for (const [i, value] of ['first', 'second', 'third'].entries()) {
        settings.setSetting('test.value', value);
        await engine.copyTo(store.listStorages(), START + i * HOUR);
      }
    });

    it('from the folder alone, wherever it is mounted now, with passwords and all', () => {
      const elsewhere = path.join(root, 'mnt');
      fs.cpSync(dir, elsewhere, { recursive: true });
      const data = folder();
      const r = cli(data, [elsewhere]);
      assert.equal(r.code, 0, r.out);
      assert.equal(inside(data, `SELECT value FROM settings WHERE key = 'test.value'`).value, 'third');
      assert.equal(fs.statSync(path.join(data, 'secrets.key')).mode & 0o777, 0o600);
      const script = `process.env.DATA_DIR=${JSON.stringify(data)};const s=require('./src/security/settings');console.log(s.getSetting('security.smtpPassword'), s.getSetting('copies.lab'))`;
      const check = spawnSync(process.execPath, ['--import', 'tsx', '-e', script], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', env: { ...process.env, SECRET_ENCRYPTION_KEY: '', DATA_DIR: data } });
      assert.equal(check.stdout.trim(), `the mail password ${store.labId()}`, check.stderr);
    });

    it('from the kit, which knows the storages', () => {
      const kit = fresh();
      fs.copyFileSync(path.join(at(dir), 'recovery.json'), kit);
      const list = cli(folder(), [kit, '--list']);
      assert.equal(list.out.match(/ {2}2027-04-01T\d\d:00:00\.000Z {2}NAS/g)?.length, 3, list.out);
      const data = folder();
      const r = cli(data, [kit, '--at', '2027-04-01T09:30:00Z']);
      assert.equal(r.code, 0, r.out);
      assert.equal(inside(data, `SELECT value FROM settings WHERE key = 'test.value'`).value, 'second');
    });

    it('takes the one before when the newest is damaged', () => {
      const broken = path.join(root, 'broken');
      fs.cpSync(dir, broken, { recursive: true });
      const newest = copiesIn(dir).sort().at(-1)!;
      fs.truncateSync(path.join(at(broken), newest), 1_000);
      const data = folder();
      const r = cli(data, [broken]);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /can't be used: the file is cut off/);
      assert.equal(inside(data, `SELECT value FROM settings WHERE key = 'test.value'`).value, 'second');
    });

    it('changes nothing with a wrong code, or a key in .env that does not fit', () => {
      const data = folder();
      const wrong = cli(data, [dir], { NEXORA_RECOVERY_CODE: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF' });
      assert.equal(wrong.code, 1);
      assert.match(wrong.out, /recovery code is not the one/);
      const env = cli(data, [dir], { SECRET_ENCRYPTION_KEY: 'another key that is long enough for it' });
      assert.equal(env.code, 1);
      assert.match(env.out, /Leave it empty/);
      assert.ok(!fs.existsSync(path.join(data, 'homelab.db')));
      const fits = cli(data, [dir], { SECRET_ENCRYPTION_KEY: process.env.SECRET_ENCRYPTION_KEY! });
      assert.equal(fits.code, 0, fits.out);
      assert.ok(!fs.existsSync(path.join(data, 'secrets.key')));
    });

    it('the code can be typed as it is read: small letters, without dashes', () => {
      const kit = fs.readFileSync(path.join(at(dir), 'recovery.json'), 'utf8');
      assert.ok(!kit.includes(store.copyKey().toString('hex')));
      assert.equal(recovery.openKit(kit, code.toLowerCase().replaceAll('-', ' ')).lab, store.labId());
      assert.match(code, /^([A-HJKMNP-TV-Z2-9]{5}-){5}[A-HJKMNP-TV-Z2-9]{5}$/);
    });

    it('a new code replaces the kit on the storage with the next copy', async () => {
      add(dir, {}, 'NAS');
      await engine.copyTo(store.listStorages(), START + 4 * HOUR);
      assert.equal(recovery.openKit(fs.readFileSync(path.join(at(dir), 'recovery.json'), 'utf8'), code).storages.length, 1);
      const again = recovery.renewRecoveryCode();
      await engine.copyTo(store.listStorages(), START + 5 * HOUR);
      const kit = fs.readFileSync(path.join(at(dir), 'recovery.json'), 'utf8');
      assert.throws(() => recovery.openKit(kit, code), /not the one/);
      assert.equal(recovery.openKit(kit, again).storages.length, 1);
    });
  });

  it('goes back to a copy at the next start', async () => {
    const bring = await import('../copies/bringBack');
    const dir = folder();
    ready(dir);
    const s = add(dir);
    settings.setSetting('test.value', 'then');
    await engine.copyTo([s], T + 300 * DAY);
    settings.setSetting('test.value', 'now');
    await assert.rejects(bring.layOut(store.getStorage(s.id)!, 'nope'), /not there any more/);
    await bring.layOut(store.getStorage(s.id)!, copiesIn(dir)[0]);
    assert.equal(settings.getSetting('test.value'), 'now');
    bring.finishBringBack();
    assert.equal(settings.getSetting('test.value'), 'then');
    bring.finishBringBack();
    assert.equal(settings.getSetting('test.value'), 'then');
    // Copying goes on with the database that is there now
    settings.setSetting('test.value', 'later');
    const key = randomBytes(32);
    const made = await snapshot.makeCopy(key, T + 301 * DAY);
    const target = fresh();
    await restoreCopy({ copy: made.file, base: null }, key, target);
    const d = new Database(target);
    assert.equal((d.prepare(`SELECT value FROM settings WHERE key = 'test.value'`).get() as { value: string }).value, 'later');
    d.close();
  });
});

describe('one Nexora per data folder', () => {
  const run = (data: string, script: string) =>
    spawn(process.execPath, ['--import', 'tsx', '-e', script], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'] });
  const HOLD = `require('./src/services/instanceLock').takeLock(()=>{console.log('lost');process.exit(3)},{beatMs:100,watchMs:1500}).then(()=>{console.log('mine');setInterval(()=>{},1000)},e=>{console.log(e.message);process.exit(4)})`;
  const says = (child: ReturnType<typeof run>) => new Promise<string>((resolve) => child.stdout!.once('data', (d: Buffer) => resolve(d.toString().trim())));
  const ends = (child: ReturnType<typeof run>) => new Promise<number | null>((resolve) => child.once('exit', resolve));

  it('the second one is told, and a lock left by a crash is no obstacle', async () => {
    const data = folder();
    const first = run(data, HOLD);
    assert.equal(await says(first), 'mine');
    const second = run(data, HOLD);
    assert.match(await says(second), /Another Nexora is using/);
    assert.equal(await ends(second), 4);
    const restore = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/dashboardctl.ts', 'restore', '/nope'], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', env: { ...process.env, DATA_DIR: data } });
    assert.match(restore.stderr, /still running/);
    first.kill('SIGKILL');
    await ends(first);
    const third = run(data, HOLD);
    assert.equal(await says(third), 'mine');

    // As from another machine: that one is watched, whatever its clock says
    const lock = path.join(data, 'instance.lock');
    third.kill('SIGKILL');
    await ends(third);
    fs.writeFileSync(lock, JSON.stringify({ id: 'x', host: 'elsewhere', pid: 1, beat: 5 }));
    const fourth = run(data, HOLD);
    assert.equal(await says(fourth), 'mine');
    // And whoever loses it stops at once
    fs.writeFileSync(lock, JSON.stringify({ id: 'y', host: 'elsewhere', pid: 1, beat: 1 }));
    assert.equal(await ends(fourth), 3);
  });
});
