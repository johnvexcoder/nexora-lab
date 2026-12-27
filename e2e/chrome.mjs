// A browser for the tests: starts the Chrome or Chromium of this computer and
// drives it over its DevTools protocol. Clicks and keys are real input events.
import { spawn } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  const found = (process.env.PATH ?? '').split(path.delimiter).flatMap((dir) => names.map((name) => path.join(dir, name)));
  found.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ...globSync(`${homedir()}/.cache/ms-playwright/chromium-*/chrome-linux*/chrome`).sort().reverse());
  const chrome = found.find((file) => existsSync(file));
  if (!chrome) throw new Error('No Chrome or Chromium found. Say where it is: CHROME=/path/to/chrome npm run e2e');
  return chrome;
}

export async function launch() {
  const profile = mkdtempSync(path.join(tmpdir(), 'nexora-e2e-chrome-'));
  const child = spawn(findChrome(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--force-color-profile=srgb', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const clean = () => {
    child.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  process.once('exit', clean);
  const address = await new Promise((resolve, reject) => {
    let said = '';
    const late = setTimeout(() => reject(new Error(`Chrome does not answer:\n${said}`)), 20_000);
    child.on('exit', (code) => reject(new Error(`Chrome ended with ${code}:\n${said}`)));
    child.stderr.on('data', (chunk) => {
      said += chunk;
      const match = /DevTools listening on (ws:\S+)/.exec(said);
      if (!match) return;
      clearTimeout(late);
      resolve(match[1]);
    });
  });
  const socket = new WebSocket(address, { perMessageDeflate: false });
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));

  let last = 0;
  const waiting = new Map();
  const listeners = new Map();
  socket.on('message', (raw) => {
    const message = JSON.parse(raw);
    if (message.id === undefined) return void listeners.get(message.sessionId)?.(message.method, message.params);
    const { resolve, reject, method } = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) reject(new Error(`${method}: ${message.error.message}`));
    else resolve(message.result);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject, method });
      socket.send(JSON.stringify({ id: last, method, params, sessionId }));
    });

  return {
    /** A window of its own, with its own cookies. */
    async newPage({ width = 1440, height = 900, phone = false } = {}) {
      const { browserContextId } = await send('Target.createBrowserContext');
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const page = new Page((method, params) => send(method, params, sessionId));
      listeners.set(sessionId, (method, params) => page.heard(method, params));
      await Promise.all(['Page', 'Runtime', 'Log', 'Network', 'Accessibility', 'DOM'].map((domain) => page.send(`${domain}.enable`)));
      await page.send('Emulation.setDeviceMetricsOverride', phone ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width, height, deviceScaleFactor: 1, mobile: false });
      if (phone) await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      page.close = async () => {
        listeners.delete(sessionId);
        await send('Target.disposeBrowserContext', { browserContextId });
      };
      return page;
    },
    async close() {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.removeAllListeners('exit').once('exit', () => {
        clean();
        process.off('exit', clean);
      });
      await send('Browser.close').catch(() => child.kill());
      await Promise.race([gone, sleep(5_000)]);
      socket.close();
    },
  };
}

const matches = (wanted, found) => (wanted instanceof RegExp ? wanted.test(found) : wanted === found);

class Page {
  constructor(send) {
    this.send = send;
    /** What went wrong in the page since the last look. */
    this.errors = [];
    this.loaded = 0;
  }

  heard(method, params) {
    if (method === 'Page.loadEventFired') this.loaded++;
    if (method === 'Runtime.exceptionThrown') this.errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') this.errors.push(params.args.map((a) => a.value ?? a.description).join(' '));
    if (method === 'Log.entryAdded' && params.entry.level === 'error') this.errors.push(`${params.entry.text} ${params.entry.url ?? ''}`);
  }

  async goto(url) {
    const before = this.loaded;
    const { errorText } = await this.send('Page.navigate', { url });
    if (errorText) throw new Error(`${url}: ${errorText}`);
    const until = Date.now() + 15_000;
    while (this.loaded === before) {
      if (Date.now() > until) throw new Error(`${url} did not load`);
      await sleep(20);
    }
  }

  /** Runs a function in the page. What it is given and returns has to be plain data. */
  async run(fn, ...args) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  /** Waits until a function gives something true. */
  async until(fn, { timeout = 10_000, what = 'what was waited for' } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() > end) throw new Error(`${what} did not come within ${timeout / 1000} s. The page says:\n${(await this.text()).slice(0, 600)}`);
      await sleep(50);
    }
  }

  text = () => this.run(() => document.body.innerText);
  see = (wanted, options) => this.until(async () => { const t = await this.text(); return wanted instanceof RegExp ? wanted.test(t) : t.includes(wanted); }, { what: `"${wanted}"`, ...options });
  gone = (wanted, options) => this.until(async () => { const t = await this.text(); return !(wanted instanceof RegExp ? wanted.test(t) : t.includes(wanted)); }, { what: `the end of "${wanted}"`, ...options });
  path = () => this.run(() => location.pathname + location.search);

  /** The page as a screen reader gets it. */
  async tree() {
    const { nodes } = await this.send('Accessibility.getFullAXTree');
    return nodes.filter((n) => !n.ignored).map((n) => ({ role: n.role?.value, name: n.name?.value ?? '', node: n.backendDOMNodeId, disabled: n.properties?.some((p) => p.name === 'disabled' && p.value.value) ?? false }));
  }

  find = (role, name, options) => this.until(async () => (await this.tree()).find((n) => n.role === role && matches(name, n.name) && !n.disabled), { what: `${role} "${name}"`, ...options });

  async click(role, name, options) {
    const { node } = await this.find(role, name, options);
    await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: node });
    // Dialogs and menus still move while they open
    let at;
    for (let last = null; ; last = at) {
      const { quads } = await this.send('DOM.getContentQuads', { backendNodeId: node });
      const [q] = quads;
      if (!q) throw new Error(`${role} "${name}" is not on the screen`);
      at = [(q[0] + q[4]) / 2, (q[1] + q[5]) / 2];
      if (last && last[0] === at[0] && last[1] === at[1]) break;
      await sleep(60);
    }
    const mouse = (type, extra) => this.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], ...extra });
    await mouse('mouseMoved');
    await mouse('mousePressed', { button: 'left', clickCount: 1 });
    await mouse('mouseReleased', { button: 'left', clickCount: 1 });
  }

  /** Into a field, in place of what is there. */
  async type(role, name, text) {
    await this.click(role, name);
    await this.run(() => document.activeElement.select?.());
    await this.send('Input.insertText', { text });
  }

  async key(key, { ctrl = false } = {}) {
    const code = { Enter: 13, Escape: 27, Tab: 9 }[key] ?? key.toUpperCase().charCodeAt(0);
    const event = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code, modifiers: ctrl ? 2 : 0, ...(key === 'Enter' && { text: '\r' }) };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event, text: undefined });
  }

  offline = (offline) => this.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  async screenshot() {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(data, 'base64');
  }

  /** Errors since the last call, without those a test expects. */
  takeErrors(...expected) {
    return this.errors.splice(0).filter((e) => !expected.some((x) => x.test(e)));
  }
}
