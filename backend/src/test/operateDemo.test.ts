import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-operate-demo-'));
const PASSWORD = 'Zq7!mN4pRt9W';
const ORIGIN = 'http://localhost:5173';

let server: http.Server;
let base = '';
let cookie = '';
let csrf = '';
let db: typeof import('../db/database');
let engine: import('../telemetry/engine').TelemetryEngine;
let runEngine: import('../operate/runs').RunEngine;

async function api(method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(base + p, { method, headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function until<T>(what: string, f: () => T | Promise<T>): Promise<NonNullable<T>> {
  const end = Date.now() + 8_000;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const act = async (host: string, action: string, args: object = {}) => {
  const r = await api('POST', '/api/operate/actions', { host, action, args });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return until('done', async () => {
    const { json } = await api('GET', `/api/operate/operations/${r.json.operation.id}`);
    return json.operation.status === 'running' ? null : json;
  });
};

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'true', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: PASSWORD, CORS_ORIGIN: ORIGIN,
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '', SMTP_HOST: '',
  });
  db = await import('../db/database');
  const { TelemetryEngine } = await import('../telemetry/engine');
  const { MockMetricsProvider } = await import('../providers/mockMetricsProvider');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  const { bootstrapSecurity } = await import('../security/boot');
  const { createApp } = await import('../app');
  const { attachWebSocket } = await import('../ws');
  const { prepareRules } = await import('../alerts/store');
  const demo = await import('../operate/demo');
  const { startOperate } = await import('../operate');
  const { RunEngine } = await import('../operate/runs');
  const { seedDemoOperations } = await import('../services/demoOperations');
  const { prepareBoards } = await import('../services/demoBoards');
  db.getDb();
  bootstrapSecurity();
  engine = new TelemetryEngine();
  engine.tick(2);
  demo.useEngine(engine);
  demo.pace.factor = 0.001;
  const metrics = new MockMetricsProvider(engine);
  prepareRules();
  startOperate(metrics);
  seedDemoOperations(metrics);
  await prepareBoards(metrics);
  runEngine = new RunEngine(metrics);
  server = http.createServer(createApp({ metrics, notifications: new MockNotificationsProvider() }));
  attachWebSocket(server, { onTick: () => undefined, onNotifications: () => undefined } as any);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PASSWORD }) });
  const jar = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  cookie = jar.join('; ');
  csrf = decodeURIComponent(jar.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '');
});

after(() => {
  server.closeAllConnections();
  server.close();
  db.getDb().close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('the demo', () => {
  it('has something to look at from the start', async () => {
    const { json: h } = await api('GET', '/api/operate/hosts');
    assert.deepEqual([...new Set(h.hosts.map((x: any) => x.state))].sort(), ['agentless', 'off', 'ready']);
    const { json: u } = await api('GET', '/api/operate/updates');
    assert.ok(u.hosts.some((x: any) => x.security > 0) && u.hosts.some((x: any) => x.restart) && u.hosts.some((x: any) => x.worst === 'critical'));
    const { json: r } = await api('GET', '/api/operate/runs');
    assert.deepEqual(r.runs.map((x: any) => x.status), ['approval', 'ok']);
    assert.ok((await api('GET', '/api/operate/operations')).json.operations.length >= 7);
    const { json: b } = await api('GET', '/api/operate/runbooks');
    assert.equal(b.runbooks.length, 5);
    assert.ok(b.runbooks.some((x: any) => x.enabled && x.nextRunAt > Date.now()));
    assert.ok((await api('GET', '/api/operate/services?host=docker01')).json.services.some((s: any) => s.name === 'docker'));
  });

  it('has dashboards, a screen and a status page', async () => {
    const { json: b } = await api('GET', '/api/boards');
    assert.deepEqual(b.boards.map((x: any) => [x.name, x.shared]), [['Big screen', true], ['Lab overview', true], ['One host', true], ['Start page', true]]);
    const { json: w } = await api('GET', '/api/walls');
    assert.equal((await api('GET', `/api/wall/preview/${w.walls[0].id}`)).json.boards.length, 2);
    // Everything they point to is there
    const { json: p } = await api('GET', '/api/boards/places');
    const places = new Set(p.hosts.flatMap((h: any) => [`host:${h.key}`, ...h.containers.map((c: any) => `container:${h.key}/${c.name}`)]));
    const { json: start } = await api('GET', '/api/boards/demo-start');
    for (const l of start.board.widgets.find((x: any) => x.type === 'links').options.links) assert.ok(places.has(l.watch), l.watch);
    const res = await fetch(`${base}/api/status`);
    const page: any = await res.json();
    const items = page.groups.flatMap((g: any) => g.items);
    assert.equal(items.length, 9);
    assert.ok(items.every((i: any) => i.state !== 'unknown' && i.uptime > 95 && i.days.slice(0, -1).every((d: any) => d !== null)));
    assert.equal(items.find((i: any) => i.name === 'Downloads').state, 'degraded');
  });

  it('shows what was done to a container', async () => {
    const state = () => engine.servers.get('docker02')!.containers!.find((c) => c.name === 'transmission') as any;
    assert.equal(state().health, 'unhealthy');
    const { operation, output } = await act('docker02', 'container.restart', { name: 'transmission' });
    assert.equal(operation.status, 'ok');
    assert.match(output.text, /stop transmission\nstart transmission/);
    assert.equal(state().health, 'healthy');
    await act('docker02', 'container.stop', { name: 'transmission' });
    assert.equal(state().running, false);
    const { json } = await api('GET', '/api/network');
    assert.equal(json.nodes.find((n: any) => n.label === 'transmission').status, 'offline');
  });

  it('takes a hypervisor down with everything on it, and brings it back', async () => {
    const preview = await api('POST', '/api/operate/actions/preview', { host: 'pve0', action: 'host.restart', args: {} });
    assert.match(preview.json.effect.join(' '), /guests go down with it/);
    assert.match(preview.json.effect.join(' '), /Nexora itself runs there/);
    engine.outages.set('pve0', Date.now() + 60_000);
    engine.tick(2);
    assert.deepEqual(['pve0', 'docker01'].map((id) => engine.servers.get(id)!.status), ['offline', 'offline']);
    engine.outages.set('pve0', Date.now() - 1);
    engine.tick(2);
    assert.deepEqual(['pve0', 'docker01'].map((id) => engine.servers.get(id)!.status === 'offline'), [false, false]);
    assert.ok(engine.servers.get('docker01')!.uptimeSeconds < 60);
  });

  it('installs updates and then wants a restart', async () => {
    const one = async () => (await api('GET', '/api/operate/updates')).json.hosts.find((h: any) => h.key === 'docker01');
    assert.deepEqual([(await one()).restart, (await one()).security], [false, 5]);
    await act('docker01', 'updates.install', { security: true });
    await until('looked again', async () => (await one()).security === 0);
    assert.deepEqual([(await one()).restart, (await one()).pending], [true, 5]);
  });

  it('runs a runbook to its end', async () => {
    const { json } = await api('POST', '/api/operate/runbooks/demo-prune-docker/run', {});
    const run = await until('run over', async () => {
      await runEngine.tick();
      const r = (await api('GET', `/api/operate/runs/${json.id}`)).json;
      return r.endedAt ? r : null;
    });
    assert.deepEqual([run.status, run.stages[0].length], ['ok', 3]);
  });

  it('opens a shell that says it is simulated', async () => {
    const [{ json: agentless }, before] = [await api('POST', '/api/operate/terminals', { host: 'win-ad01', cols: 80, rows: 24 }), await api('POST', '/api/operate/terminals', { host: 'docker01', cols: 80, rows: 24 })];
    assert.ok(agentless.message ?? agentless.error);
    assert.equal(before.json.error, 'step_up_required');
    assert.equal((await api('POST', '/api/auth/step-up', { password: PASSWORD })).status, 200);
    const { json } = await api('POST', '/api/operate/terminals', { host: 'docker01', cols: 80, rows: 24 });
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/terminal`, { headers: { cookie, origin: ORIGIN } });
    let text = '';
    let closed = '';
    ws.on('open', () => ws.send(JSON.stringify({ ticket: json.ticket })));
    ws.on('message', (d, binary) => {
      if (binary) text += d.toString();
      else if (JSON.parse(d.toString()).type === 'closed') closed = JSON.parse(d.toString()).message;
    });
    await until('greeted', () => text.includes('simulated'));
    ws.send(Buffer.from('hostnane\x7f\x7fme\r'));
    await until('answered', () => text.includes('\r\ndocker01'));
    ws.send(Buffer.from('rm -rf /\r'));
    await until('refused', () => text.includes('rm: not part of this simulated shell'));
    ws.send(Buffer.from('exit\r'));
    await until('closed', () => closed);
    assert.equal((await api('GET', '/api/operate/terminals')).json.terminals[0].recording, true);
  });
});
