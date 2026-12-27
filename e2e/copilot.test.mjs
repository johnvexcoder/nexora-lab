// The copilot with an AI behind it. The AI is a stand-in on this machine that
// speaks the same language as Ollama, LM Studio and vLLM.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { startApp } from './app.mjs';
import { launch } from './chrome.mjs';

const shots = path.join(import.meta.dirname, 'screenshots');
const SUMMARY = 'The backup disk filled up at night. Old snapshots were never pruned.';

let app;
let ai;
let chrome;
let page;
let incident;
const asked = [];

/** Calls one tool, then answers. Without tools it writes the summary. */
function standIn() {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (req.url.endsWith('/models')) return res.setHeader('content-type', 'application/json').end(JSON.stringify({ data: [{ id: 'test-model' }] }));
      const body = JSON.parse(raw || '{}');
      asked.push(body);
      const tools = (body.tools ?? []).map((t) => t.function.name);
      const last = body.messages.at(-1);
      let delta = { content: tools.length ? 'Nothing is on fire in your lab.' : SUMMARY };
      let stop = 'stop';
      if (last.role === 'tool' && tools.includes('connection_test')) delta = { content: /"number":\s*(\d+)/.exec(last.content)[1] };
      else if (last.role !== 'tool' && tools.length) {
        const word = /word "([^"]+)"/.exec(JSON.stringify(last.content).replaceAll('\\"', '"'))?.[1];
        const call = tools.includes('connection_test') ? { name: 'connection_test', arguments: JSON.stringify({ word }) } : { name: 'get_overview', arguments: '{}' };
        delta = { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: call }] };
        stop = 'tool_calls';
      }
      res.setHeader('content-type', 'text/event-stream');
      const send = (part) => res.write(`data: ${JSON.stringify({ id: 'x', ...part })}\n\n`);
      send({ choices: [{ index: 0, delta }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: stop }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const shot = async (name) => writeFileSync(path.join(shots, `copilot-${name}.png`), await page.screenshot());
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
  [app, ai, chrome] = await Promise.all([startApp({ demo: false }), standIn(), launch()]);
  const db = new Database(path.join(app.data, 'homelab.db'));
  const at = Date.now() - 600_000;
  incident = Number(db.prepare(`INSERT INTO incidents (title, severity, status, opened_at, last_alert_at) VALUES ('Disk almost full on nas', 'critical', 'open', ?, ?)`).run(at, at).lastInsertRowid);
  db.prepare(`INSERT INTO alerts (rule_id, rule_name, host, host_name, severity, summary, value, started_at, fired_at, incident_id) VALUES ('test', 'Disk almost full', 'nas', 'nas', 'critical', 'Disk at 96 %', 96, ?, ?, ?)`).run(at, at, incident);
  db.close();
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
  ai?.close();
});

describe('the copilot', () => {
  it('is off, and nobody is asked, until somebody turns it on', async () => {
    const { body } = await api('GET', '/ai');
    assert.notEqual(body.state, 'ready', JSON.stringify(body));
    assert.equal((await api('POST', `/ai/incidents/${incident}/summary`)).status, 409);
    assert.equal(asked.length, 0);
  });

  it('takes an AI only after a real test', async () => {
    assert.equal((await api('POST', '/auth/step-up', { password: app.password })).status, 200);
    const made = await api('POST', '/ai/connections', { provider: 'custom', name: 'Test AI', url: `http://127.0.0.1:${ai.address().port}/v1`, model: 'test-model' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const { id } = made.body.connection;
    assert.equal((await api('POST', `/ai/connections/${id}/use`)).status, 409, 'not tested yet');
    const tested = await api('POST', `/ai/connections/${id}/test`);
    assert.equal(tested.body.test.ok, true, JSON.stringify(tested.body));
    assert.equal((await api('POST', `/ai/connections/${id}/use`)).status, 200);
    assert.equal((await api('PUT', '/ai/settings', { enabled: true, digestAi: true })).status, 200);
    await page.goto(`${app.url}/settings?tab=copilot`);
    await page.see('Test AI');
    await shot('settings');
  });

  it('answers a question', async () => {
    await page.goto(`${app.url}/`);
    await page.click('button', 'Copilot');
    await page.type('textbox', 'Ask about your lab', 'Is anything wrong?');
    await page.key('Enter');
    await page.see('Nothing is on fire in your lab.');
    await shot('answer');
  });

  it('sums up an incident', async () => {
    await page.goto(`${app.url}/alerts/incidents/${incident}`);
    await page.see('Disk almost full on nas');
    await page.click('button', /sum|write/i);
    await page.see(SUMMARY);
    await shot('incident');
  });

  it('opens the daily digest with a few sentences', async () => {
    await page.goto(`${app.url}/digest`);
    await page.click('button', 'Make one now');
    await page.see(SUMMARY);
    await page.see('Disk almost full on nas');
    await shot('digest');
  });

  it('never sees the password or the key that keeps secrets', async () => {
    const all = JSON.stringify(asked);
    assert.ok(all.length > 0 && !all.includes(app.password));
    assert.doesNotMatch(all, /nxr_|nxe_|hl_[A-Za-z0-9]{8}/);
  });
});
