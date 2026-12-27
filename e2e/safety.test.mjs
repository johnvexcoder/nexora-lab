// What keeps a homelab safe, as people meet it: on an installation without
// demo data, since a demo account can't be changed.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { startApp } from './app.mjs';
import { launch } from './chrome.mjs';

const shots = path.join(import.meta.dirname, 'screenshots');
const NEXT = 'Another-One-For-Tests!2';

let app;
let chrome;
let page;
let recovery = [];

/** What an authenticator app shows for a secret. */
function code(secret, at = Date.now()) {
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const count = Buffer.alloc(8);
  count.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const sum = createHmac('sha1', key).update(count).digest();
  return String((sum.readUInt32BE(sum.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const shot = async (name) => writeFileSync(path.join(shots, `safety-${name}.png`), await page.screenshot());
const api = (method, url, body) =>
  page.run(
    async (method_, url_, body_) => {
      const { csrf } = (await (await fetch('/api/auth/me')).json()).session ?? {};
      const res = await fetch(`/api${url_}`, { method: method_, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf ?? '' }, ...(body_ && { body: JSON.stringify(body_) }) });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    method, url, body ?? null,
  );

before(async () => {
  mkdirSync(shots, { recursive: true });
  app = await startApp({ demo: false });
  chrome = await launch();
  page = await chrome.newPage();
  await page.goto(`${app.url}/login`);
  await page.type('textbox', 'Username', app.user);
  await page.type('textbox', 'Password', app.password);
  await page.key('Enter');
  await page.until(async () => !(await page.path()).startsWith('/login'), { what: 'the way in' });
});
after(async () => {
  await chrome?.close();
  await app?.stop();
});

describe('a new installation', () => {
  it('says what to do first', async () => {
    await page.goto(`${app.url}/`);
    await page.see('No hosts yet');
    await page.click('link', 'Add your first host');
    await page.see('Enroll a host');
  });
});

describe('an account', () => {
  it('gets an API token only for somebody who says again who they are', async () => {
    const token = { name: 'Test', scopes: ['read'], days: 30 };
    assert.equal((await api('POST', '/tokens', token)).body.error, 'step_up_required');
    assert.equal((await api('POST', '/auth/step-up', { password: app.password })).status, 200);
    assert.equal((await api('POST', '/tokens', token)).status, 201);
  });

  it('gets an authenticator app', async () => {
    await page.goto(`${app.url}/settings?tab=account`);
    await page.click('button', /^(Set up|Enable)/);
    await page.click('button', 'Set up 2FA');
    await page.type('textbox', /password/i, app.password);
    await page.click('button', 'Continue');
    await page.see('Recovery codes');
    const text = await page.text();
    const secret = /\b[A-Z2-7]{32,}\b/.exec(text)[0];
    recovery = text.match(/\b[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}\b/g);
    await page.type('textbox', /6-digit code/, code(secret));
    await page.click('button', 'Verify & enable');
    await page.see('2FA is enabled');
  });

  it('changes its password only for somebody who has that app or a recovery code', async () => {
    // As if some time had passed since the last confirmation
    const db = new Database(path.join(app.data, 'homelab.db'));
    db.exec('UPDATE sessions SET step_up_at = NULL');
    db.close();
    const asked = await api('POST', '/auth/change-password', { currentPassword: app.password, newPassword: NEXT });
    assert.equal(asked.body.error, 'step_up_required');

    await page.click('button', /^Change password|^Change$/);
    await page.type('textbox', /^Current password/, app.password);
    await page.type('textbox', 'New password', NEXT);
    await page.type('textbox', 'Confirm new password', NEXT);
    await page.click('checkbox', /Somebody else may know the old one/);
    await shot('password');
    await page.click('button', 'Update password');
    await page.see('Confirm that it is you');
    await page.type('textbox', /Code from your authenticator app/, recovery[0]);
    await shot('step-up');
    await page.key('Enter');
    await page.gone('Confirm that it is you');
    await page.gone('Rotate your account password\nCurrent');
    await page.until(async () => (await api('GET', '/tokens')).body.tokens.length === 0, { what: 'the end of the API token' });
  });
});

describe('enrolling a host', () => {
  it('shows a command that holds no secret', async () => {
    await page.goto(`${app.url}/settings?tab=agents`);
    await page.click('button', 'New token');
    await page.click('button', 'Create token');
    await page.see('Paste the token when it asks');
    await shot('enroll');
    const command = await page.run(() => [...document.querySelectorAll('pre, code')].map((e) => e.textContent).find((t) => t.includes('curl')));
    assert.match(command, /sudo sh -s -- --dashboard-url/);
    assert.doesNotMatch(command, /nxe_/);
    assert.match(await page.text(), /nxe_/);
  });
});

describe('visitors', () => {
  it('see nothing, or only what was chosen for them', async () => {
    const guest = await chrome.newPage();
    await guest.goto(`${app.url}/`);
    await guest.find('textbox', 'Username');
    assert.equal(await guest.run(() => fetch('/api/servers').then((r) => r.status)), 403);

    const saved = await api('PUT', '/admin/settings', { settings: { 'access.guest.enabled': true, 'access.guest.scopes': ['serverStatus'] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    await guest.goto(`${app.url}/servers`);
    await guest.see('Guest');
    const pages = await guest.run(() => [...document.querySelectorAll('nav a')].map((a) => a.textContent.trim()));
    assert.ok(pages.some((p) => p.startsWith('Fleet')) && !pages.some((p) => /Settings|Logs|Alerts|Terminal|Topology/.test(p)), pages.join(', '));
    assert.ok(!(await guest.tree()).some((n) => ['New note or issue', 'Add host', 'Add your first host', 'Copilot'].includes(n.name)));
    assert.equal(await guest.run(() => fetch('/api/servers').then((r) => r.status)), 200);
    for (const url of ['/api/logs/search?q=x', '/api/admin/settings', '/api/admin/audit', '/api/ai/config', '/api/admin/agents']) {
      const status = await guest.run((u) => fetch(u).then((r) => r.status), url);
      assert.ok(status === 401 || status === 403 || status === 404, `${url}: ${status}`);
    }
    await guest.close();
  });
});
