import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { startApp } from './app.mjs';
import { launch } from './chrome.mjs';

const HOSTS = 200;
const dist = path.resolve(import.meta.dirname, '../frontend/dist');

describe(`with ${HOSTS} hosts`, () => {
  let app;
  let chrome;
  let page;

  before(async () => {
    app = await startApp({ hosts: HOSTS });
    chrome = await launch();
    page = await chrome.newPage();
    await page.goto(`${app.url}/login`);
    await page.type('textbox', 'Username', app.user);
    await page.type('textbox', 'Password', app.password);
    await page.key('Enter');
    await page.see('Fleet health');
  });
  after(async () => {
    await chrome?.close();
    await app?.stop();
  });

  it('shows the overview within 1.5 s of the first visit', async (t) => {
    await page.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.send('Network.setBypassServiceWorker', { bypass: true });
    // A home network over Wi-Fi
    await page.send('Network.emulateNetworkConditions', { offline: false, latency: 5, downloadThroughput: 100e6 / 8, uploadThroughput: 50e6 / 8 });
    const times = [];
    for (let i = 0; i < 5; i++) {
      const start = Date.now();
      await page.goto(`${app.url}/`);
      await page.until(() => page.run(() => /Fleet health/.test(document.body.innerText) && document.querySelectorAll('main tbody tr').length > 3), { what: 'the list of hosts' });
      times.push(Date.now() - start);
    }
    const middle = times.sort((a, b) => a - b)[2];
    t.diagnostic(`first visit: ${middle} ms (${times.join(', ')})`);
    assert.ok(middle < 1_500, `${middle} ms`);

    const files = await page.run(() => performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname).filter((p) => /\.(js|css)$/.test(p)));
    const size = files.reduce((sum, file) => sum + gzipSync(readFileSync(path.join(dist, file))).length, 0);
    t.diagnostic(`scripts and styles: ${Math.round(size / 1024)} kB compressed`);
    assert.ok(size < 420 * 1024, `${size} bytes`);
    await page.send('Network.setCacheDisabled', { cacheDisabled: false });
    await page.send('Network.setBypassServiceWorker', { bypass: false });
    await page.offline(false);
  });

  for (const [name, where, box] of [['the overview', '/', 'main .overflow-y-auto, main'], ['the fleet', '/servers', 'main'], ['the topology', '/network', 'main']]) {
    it(`stays smooth on ${name}`, async (t) => {
      await page.goto(app.url + where);
      await page.until(() => page.run(() => !document.querySelector('main [data-loading]')), { what: 'the end of loading' });
      const { frames, late, longest } = await page.run(async (selector) => {
        const boxes = [...document.querySelectorAll(selector)].filter((b) => b.scrollHeight > b.clientHeight + 50);
        await new Promise((done) => setTimeout(done, 1_500));
        const gaps = [];
        let last = performance.now();
        const end = last + 5_000;
        let step = 0;
        await new Promise((done) => {
          const tick = (now) => {
            gaps.push(now - last);
            last = now;
            // Up and down, as somebody looking for something would
            for (const b of boxes) b.scrollTop = (Math.sin(step / 40) + 1) / 2 * (b.scrollHeight - b.clientHeight);
            step++;
            if (now < end) requestAnimationFrame(tick);
            else done();
          };
          requestAnimationFrame(tick);
        });
        return { frames: gaps.length / 5, late: gaps.filter((g) => g > 34).length, longest: Math.max(...gaps) };
      }, box);
      t.diagnostic(`${frames.toFixed(0)} frames a second, ${late} late ones, the longest ${longest.toFixed(0)} ms`);
      assert.ok(frames > 50, `${frames.toFixed(0)} frames a second`);
    });
  }
});
