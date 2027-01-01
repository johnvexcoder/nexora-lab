// Copies on other machines, from the first click to the day they are needed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { startApp } from './app.mjs';
import { checkAccess, checkLayout } from './checks.mjs';
import { launch } from './chrome.mjs';

const shots = path.join(import.meta.dirname, 'screenshots');
const nas = mkdtempSync(path.join(tmpdir(), 'nexora-e2e-nas-'));
const PAGE = '/settings?tab=backups';

let app;
let chrome;
let page;
let code = '';
let pings = 0;
const watcher = createServer((_req, res) => {
  pings++;
  res.end('OK');
});

const shot = async (name) => writeFileSync(path.join(shots, `copies-${name}.png`), await page.screenshot());
const fine = async (name) => {
  await shot(name);
  assert.deepEqual(await checkLayout(page), []);
  assert.deepEqual(await checkAccess(page), []);
};
const prove = async () => {
  await page.type('textbox', /password/i, app.password);
  await page.click('button', 'Confirm');
};
const signIn = async (p = page) => {
  await p.goto(`${app.url}/login`);
  await p.type('textbox', 'Username', app.user);
  await p.type('textbox', 'Password', app.password);
  await p.key('Enter');
  await p.until(async () => !(await p.path()).startsWith('/login'), { what: 'the way in' });
};
const auditDays = (dir) => {
  const db = new Database(path.join(dir, 'homelab.db'), { readonly: true });
  try {
    return db.prepare(`SELECT value FROM settings WHERE key = 'security.auditDays'`).get()?.value;
  } finally {
    db.close();
  }
};

before(async () => {
  mkdirSync(shots, { recursive: true });
  await new Promise((r) => watcher.listen(0, '127.0.0.1', r));
  app = await startApp({ demo: false });
  chrome = await launch();
  page = await chrome.newPage({ height: 1_300 });
  await signIn();
});
after(async () => {
  if (process.env.SHOW_LOG) console.error(app.log());
  await chrome?.close();
  await app?.stop();
  watcher.close();
  rmSync(nas, { recursive: true, force: true });
});

describe('copies on other machines', () => {
  it('begin with a recovery code', async () => {
    await page.goto(`${app.url}${PAGE}`);
    await page.see('Nexora is on this machine only');
    await fine('start');
    await page.click('button', 'Make a recovery code');
    await prove();
    await page.see('Your recovery code');
    code = await page.run(() => document.querySelector('input[aria-label="Recovery code"]').value);
    assert.match(code, /^(\w{5}-){5}\w{5}$/);
    await fine('code');
    await page.click('checkbox', /somewhere safe/);
    await page.click('button', 'Done');
    await page.see(/The code was made/);
  });

  it('say what is wrong with a storage before it is added', async () => {
    await page.click('button', 'Add storage');
    await page.type('textbox', /^Folder/, `${nas}/not-there`);
    await page.click('button', 'Add storage');
    await page.see(/isn't there\. Is it mounted/);
    for (const kind of ['s3', 'sftp']) {
      await page.run((k) => {
        const select = document.querySelector('#copy-storage-form select');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, k);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, kind);
      await page.see(kind === 's3' ? 'Secret access key' : 'ssh-ed25519');
      await fine(`storage-${kind}`);
    }
    await page.key('Escape');
  });

  it('arrive at once', async () => {
    await page.click('button', 'Add storage');
    await page.type('textbox', 'Name', 'NAS in the hallway');
    await page.type('textbox', /^Folder/, nas);
    await fine('storage-folder');
    await page.click('button', 'Add storage');
    await page.see('Up to date', { timeout: 20_000 });
    await page.see(/1 copy, .*restoring tested/);
    await fine('storages');
    const [lab] = readdirSync(nas);
    assert.match(readdirSync(path.join(nas, lab)).join(), /-full-\w+\.nxcopy,recovery\.json$/);
  });

  it('let somebody outside notice when Nexora is gone', async () => {
    await page.type('textbox', /Address to call/, `http://127.0.0.1:${watcher.address().port}/ping`);
    await page.click('button', 'Turn on');
    await page.see('Watched');
    assert.ok(pings > 0);
  });

  it('bring Nexora back to how it was', async () => {
    const change = (days) =>
      page.run(async (d) => {
        const { csrf } = (await (await fetch('/api/auth/me')).json()).session;
        return (await fetch('/api/admin/settings', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ settings: { 'security.auditDays': d } }) })).status;
      }, days);
    assert.equal(await change(100), 200);
    await page.click('button', 'Copy to NAS in the hallway now');
    await page.see(/2 copies/, { timeout: 20_000 });
    assert.equal(await change(200), 200);
    assert.equal(auditDays(app.data), '200');

    await page.click('button', 'Copies on NAS in the hallway');
    await page.click('button', 'Go back to this');
    await fine('go-back');
    await page.click('button', 'Go back');
    await page.see('Nexora is restarting', { timeout: 20_000 });
    await page.gone('Nexora is restarting', { timeout: 30_000 });
    await page.see('Copies on other machines');
    assert.equal(auditDays(app.data), '100');
    assert.ok(readdirSync(app.data).some((f) => f.includes('pre-restore')), 'the database of before is kept');
  });

  it('bring it back on a new machine, with the code alone', () => {
    const machine = mkdtempSync(path.join(tmpdir(), 'nexora-e2e-new-'));
    try {
      const out = execFileSync(process.execPath, ['dist/cli/dashboardctl.js', 'recover', nas], {
        cwd: path.join(import.meta.dirname, '../backend'), encoding: 'utf8', env: { PATH: process.env.PATH, DATA_DIR: machine, NEXORA_RECOVERY_CODE: code, NODE_ENV: 'production' },
      });
      assert.match(out, /Start Nexora now/);
      assert.equal(auditDays(machine), '100');
      assert.equal(readFileSync(path.join(machine, 'secrets.key')).length, 32);
    } finally {
      rmSync(machine, { recursive: true, force: true });
    }
  });

  it('fit on a phone', async () => {
    page.takeErrors();
    const desktop = page;
    page = await chrome.newPage({ phone: true });
    await signIn();
    await page.goto(`${app.url}${PAGE}`);
    await page.see('NAS in the hallway');
    await fine('phone');
    await page.close();
    page = desktop;
  });
});
