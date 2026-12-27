import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startApp } from './app.mjs';
import { checkAccess, checkLayout } from './checks.mjs';
import { launch } from './chrome.mjs';

const PAGES = [
  '/', '/servers', '/servers?view=cards', '/servers/docker01', '/servers/pve0', '/workloads', '/explore', '/logs', '/network',
  '/alerts', '/alerts?tab=rules', '/alerts?tab=silences', '/alerts?tab=channels', '/alerts?tab=activity', '/alerts/incidents/1',
  '/boards', '/runbooks', '/runbooks?tab=runs', '/runbooks?tab=actions', '/runbooks?tab=suggestions', '/runbooks/new', '/runbooks/runs/1', '/updates', '/terminal', '/digest', '/docs/api',
  ...['account', 'theme', 'access', 'security', 'features', 'quick-actions', 'users', 'agents', 'copilot', 'api', 'backups', 'audit'].map((tab) => `/settings?tab=${tab}`),
];
const shots = path.join(import.meta.dirname, 'screenshots');

let app;
let chrome;

before(async () => {
  mkdirSync(shots, { recursive: true });
  app = await startApp();
  chrome = await launch();
});
after(async () => {
  await chrome?.close();
  await app?.stop();
});

/** A window in which somebody is signed in. */
async function signedIn(options) {
  const page = await chrome.newPage(options);
  await page.goto(`${app.url}/login`);
  await page.type('textbox', 'Username', app.user);
  await page.type('textbox', 'Password', app.password);
  await page.key('Enter');
  await page.until(async () => (await page.path()) === '/', { what: 'the overview' });
  await page.see('Fleet health');
  page.takeErrors();
  return page;
}

/** Nothing is loading any more. */
async function settled(page) {
  await page.until(() => page.run(() => !document.querySelector('main [data-loading]') && !/^\s*Loading/m.test(document.querySelector('main')?.innerText ?? '')), { what: 'the end of loading' });
  await page.run(() => new Promise((done) => setTimeout(done, 350)));
}

describe('signing in', () => {
  it('is asked of everybody, and leads back to where somebody wanted to go', async () => {
    const page = await chrome.newPage();
    await page.goto(`${app.url}/alerts?tab=rules`);
    await page.find('textbox', 'Username');
    assert.match(await page.path(), /^\/login\?next=/);
    assert.doesNotMatch(await page.text(), /Fleet|nominal/);

    await page.type('textbox', 'Username', app.user);
    await page.type('textbox', 'Password', 'not the password');
    await page.key('Enter');
    await page.see('do not belong together');

    await page.type('textbox', 'Password', app.password);
    await page.key('Enter');
    await page.until(async () => (await page.path()).startsWith('/alerts?tab=rules'), { what: 'the page asked for' });
    await page.close();
  });

  it('is over after signing out', async () => {
    const page = await signedIn();
    await page.click('button', 'Account and preferences');
    await page.click('menuitem', 'Sign out');
    await page.find('textbox', 'Username');
    assert.equal(await page.run(() => fetch('/api/servers').then((r) => r.status)), 403);
    await page.close();
  });

  it('keeps the page when the session ends in the middle', async () => {
    const page = await signedIn();
    await page.goto(`${app.url}/runbooks/new`);
    await page.type('textbox', /name/i, 'Half-written runbook');
    // As if signed out elsewhere
    await page.run(async () => {
      const { csrf } = (await (await fetch('/api/auth/me')).json()).session;
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'x-csrf-token': csrf } });
    });
    await page.see('Sign in to go on', { timeout: 45_000 });
    await page.type('textbox', 'Username', app.user);
    await page.type('textbox', 'Password', app.password);
    await page.key('Enter');
    await page.gone('Sign in to go on');
    assert.equal(await page.run(() => [...document.querySelectorAll('input')].some((i) => i.value === 'Half-written runbook')), true);
    await page.close();
  });
});

describe('working with it', () => {
  let page;
  before(async () => (page = await signedIn()));
  after(() => page.close());

  it('finds a host from the keyboard', async () => {
    await page.key('k', { ctrl: true });
    await page.find('combobox', 'Command palette');
    await page.send('Input.insertText', { text: 'nas01' });
    await page.until(() => page.run(() => /^nas01/.test(document.querySelector('[cmdk-item][aria-selected="true"]')?.textContent ?? '')), { what: 'nas01 as the choice' });
    await page.key('Enter');
    await page.until(async () => (await page.path()).startsWith('/servers/nas01'), { what: 'the page of nas01' });
  });

  it('restarts a container only after a yes, and shows the run', async () => {
    await page.goto(`${app.url}/servers/docker02`);
    await page.click('button', /^Actions for transmission/);
    await page.click('menuitem', 'Restart');
    await page.see('Restart container transmission');
    const button = (await page.tree()).filter((n) => n.role === 'button' && /^Restart/.test(n.name)).at(-1);
    await page.click('button', button.name);
    await page.see(/done|restarted/i, { timeout: 20_000 });
  });

  it('answers a question about the lab, and says that the demo has no AI', async () => {
    await page.goto(`${app.url}/`);
    await page.click('button', 'Copilot');
    await page.type('textbox', 'Ask about your lab', 'Which disks fill up soonest?');
    await page.key('Enter');
    await page.see(/backup01/, { timeout: 20_000 });
    await page.see(/demo/i);
  });

  it('does what the copilot suggests only after a yes', async () => {
    await page.goto(`${app.url}/`);
    await page.click('button', 'Copilot');
    await page.type('textbox', 'Ask about your lab', 'Restart transmission');
    await page.key('Enter');
    await page.see('Approve and do it', { timeout: 20_000 });
    const operations = () => page.run(() => fetch('/api/operate/operations?limit=1').then((r) => r.json()).then((r) => r.operations?.[0]?.id ?? null));
    const before = await operations();
    await page.run(() => new Promise((done) => setTimeout(done, 500)));
    assert.equal(await operations(), before, 'nothing happens by itself');
    writeFileSync(path.join(shots, 'suggestion.png'), await page.screenshot());
    await page.click('button', 'Approve and do it');
    await page.see(/Approved by/, { timeout: 20_000 });
    assert.notEqual(await operations(), before);
  });

  it('opens without a network and says so', async () => {
    await page.goto(`${app.url}/`);
    await page.run(() => navigator.serviceWorker.ready.then(() => true));
    // The second visit is the first that the service worker sees whole
    await page.goto(`${app.url}/servers`);
    await settled(page);
    await page.offline(true);
    await page.goto(`${app.url}/servers`);
    await page.see("Nexora can't be reached");
    const kept = await page.run(async () => (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname)))).flat());
    assert.deepEqual(kept.filter((p) => p.startsWith('/api') || p.startsWith('/ws')), []);
    await page.offline(false);
    // It notices by itself
    await page.see(/17 hosts/);
    page.takeErrors();
  });
});

for (const [name, options] of [['desktop', {}], ['phone', { phone: true }]]) {
  describe(`every page on a ${name}`, () => {
    let page;
    before(async () => (page = await signedIn(options)));
    after(() => page.close());

    for (const path_ of PAGES) {
      it(path_, async () => {
        const problems = [];
        for (const look of ['dark', 'light']) {
          await page.run((l) => localStorage.setItem('nexora-theme', JSON.stringify({ appearance: l, accent: 'green', density: 'comfortable' })), look);
          await page.goto(app.url + path_);
          await page.find(name === 'phone' ? 'navigation' : 'main', /.*/);
          await settled(page);
          writeFileSync(path.join(shots, `${name}-${look}${path_.replace(/[^\w]+/g, '-')}.png`), await page.screenshot());
          problems.push(...page.takeErrors(), ...(await checkLayout(page)), ...(await checkAccess(page)).map((p) => `${look}: ${p}`));
        }
        assert.deepEqual([...new Set(problems)], []);
      });
    }
  });
}
