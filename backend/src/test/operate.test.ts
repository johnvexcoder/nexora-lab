import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { ServerRuntime } from '../types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-operate-'));
const PASSWORD = 'Zq7!mN4pRt9W';
const MIN = 60_000;
const ORIGIN = 'http://localhost:5173';

let db: typeof import('../db/database');
let pki: typeof import('../security/agentPki');
let channelModule: typeof import('../operate/channel');
let hostsModule: typeof import('../operate/hosts');
let bookModule: typeof import('../operate/book');
let operations: typeof import('../operate/operations');
let operators: typeof import('../operate/operators');
let runbooks: typeof import('../operate/runbooks');
let runs: typeof import('../operate/runs');
let updates: typeof import('../operate/updates');
let terminal: typeof import('../operate/terminal');
let mutes: typeof import('../alerts/mutes');
let settings: typeof import('../security/settings');
let cryptoLib: typeof import('../security/crypto');
let users: typeof import('../security/users');
let streams: typeof import('../services/agentStream')['agentStreams'];

type Sealed = { kind: string; data: Buffer };

// The same for every test: after an update Nexora looks again by itself, and that may only reach the host in the next test
const hostKey = crypto.generateKeyPairSync('ed25519');

/**
 * The operator's half of the conversation, written from the protocol and not
 * from the Core's code. The real one is Go: see internal/operator there.
 */
class FakeOperator {
  constructor(readonly identity: crypto.KeyPairKeyObjectResult = hostKey) {}
  allow: Record<string, string[]> = { containers: ['*'], services: ['*', '!ssh'], updates: ['*'], power: ['*'], terminal: ['*'], 'container-terminal': ['*'], maintenance: ['*'] };
  /** What was asked for, `describe` left out. */
  readonly asked: Array<{ id: string; action: string; args: any; by: string; attach?: boolean; offset?: number }> = [];
  connected = true;
  tamper = false;
  handle: (req: any, send: (kind: string, data: unknown) => void, next: () => Promise<Sealed>) => unknown = (_req, send) => send('r', { ok: true, message: 'done' });
  private readonly open = new Set<() => void>();

  get key(): string {
    return (this.identity.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(12).toString('base64');
  }

  channel(agentId: string, events: { frame(d: Buffer): void; closed(reason: string): void }) {
    if (!this.connected) return null;
    const one = crypto.generateKeyPairSync('x25519');
    const epk = (one.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(12);
    let over = false;
    let keys: { in: Buffer; out: Buffer; nIn: bigint; nOut: bigint } | null = null;
    const queue: Sealed[] = [];
    let wake: (() => void) | null = null;
    const nonce = (n: bigint) => {
      const b = Buffer.alloc(12);
      b.writeBigUInt64BE(n, 4);
      return b;
    };
    const unseal = (box: Buffer) => {
      const d = crypto.createDecipheriv('aes-256-gcm', keys!.in, nonce(keys!.nIn++));
      d.setAuthTag(box.subarray(-16));
      return Buffer.concat([d.update(box.subarray(0, -16)), d.final()]);
    };
    const send = (kind: string, data: unknown) => {
      if (over) return;
      const plain = Buffer.concat([Buffer.from(kind), Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data))]);
      const c = crypto.createCipheriv('aes-256-gcm', keys!.out, nonce(keys!.nOut++));
      const box = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
      if (this.tamper) box[0] ^= 1;
      setImmediate(() => over || events.frame(box));
    };
    const next = async () => {
      while (queue.length === 0) await new Promise<void>((r) => (wake = r));
      return queue.shift()!;
    };
    const cut = () => {
      if (over) return;
      over = true;
      events.closed('The connection to the agent was lost.');
    };
    this.open.add(cut);
    setImmediate(() => {
      const sig = crypto.sign(null, Buffer.concat([Buffer.from('nexora-operate-hello-v1\0'), epk]), this.identity.privateKey);
      if (!over) events.frame(Buffer.from(JSON.stringify({ v: 1, epk: epk.toString('base64'), id: this.key, sig: sig.toString('base64') })));
    });
    return {
      send: (data: Buffer) => {
        if (keys) {
          const plain = unseal(data);
          queue.push({ kind: String.fromCharCode(plain[0]), data: plain.subarray(1) });
          wake?.();
          return;
        }
        const m = JSON.parse(data.toString());
        const theirs = Buffer.from(m.epk, 'base64');
        const box = Buffer.from(m.box, 'base64');
        const cert = new crypto.X509Certificate(Buffer.from(m.cert, 'base64'));
        assert.ok(cert.verify(new crypto.X509Certificate(pki.getAgentCa().certPem).publicKey), 'the agent CA vouches for the command key');
        assert.ok(cert.keyUsage?.includes('1.3.6.1.5.5.7.3.3'), 'only for commands');
        const signed = Buffer.concat([Buffer.from(`nexora-operate-request-v1\0${agentId}\0`), epk, theirs, crypto.createHash('sha256').update(box).digest()]);
        assert.ok(crypto.verify('sha384', signed, cert.publicKey, Buffer.from(m.sig, 'base64')), 'signed for this agent and this connection');
        const secret = crypto.diffieHellman({ privateKey: one.privateKey, publicKey: crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), theirs]), format: 'der', type: 'spki' }) });
        const salt = crypto.createHash('sha256').update(epk).update(theirs).digest();
        const derive = (side: string) => Buffer.from(crypto.hkdfSync('sha256', secret, salt, `nexora-operate-v1 ${side}`, 32));
        keys = { in: derive('core'), out: derive('operator'), nIn: 0n, nOut: 0n };
        const req = JSON.parse(unseal(box).toString());
        if (req.action === 'describe') {
          return send('r', { ok: true, message: '', data: { version: 'test', allow: this.allow, terminalUser: 'alex', packages: 'apt', pools: [{ name: 'tank', health: 'ONLINE' }] } });
        }
        this.asked.push(req);
        void this.handle(req, send, next);
      },
      close: () => {
        over = true;
        this.open.delete(cut);
      },
    };
  }

  /** The connection to the agent drops. */
  cut(): void {
    for (const f of [...this.open]) f();
    this.open.clear();
  }
}

let fake: FakeOperator;
let operatorListener: (agentId: string, ready: boolean | undefined) => void;

interface TestHost {
  id: string;
  agent?: boolean;
  status?: string;
  parentId?: string;
  containers?: Array<{ name: string; running: boolean; health?: string; composeProject?: string; image?: string; ports?: string[] }>;
  cpu?: number;
  uptimeSeconds?: number;
}
let lab: TestHost[] = [];
let lastSeen = Number.MAX_SAFE_INTEGER;
const provider = {
  getServers: () =>
    lab.map((h) => ({
      spec: { id: h.id, name: h.id, hostname: h.id, location: '', parentId: h.parentId, ramTotalGb: 16, diskTotalGb: 100, profile: { containers: 0 } },
      agentHostId: h.agent === false ? undefined : h.id, status: h.status ?? 'online', lastSeen, containers: h.containers ?? [], sensors: [],
      cpu: h.cpu ?? 10, ramUsedGb: 4, diskUsedGb: 10, tempC: 40, netDownMbps: 1, netUpMbps: 1, load: 0.5, uptimeSeconds: h.uptimeSeconds ?? 1_000,
    }) as unknown as ServerRuntime),
  getGlobalHealth: () => ({ activeAlerts: 0 }),
} as unknown as import('../providers/types').MetricsProvider;
const hosts = () => new hostsModule.Hosts(provider);

let server: http.Server;
let base = '';
type Jar = { cookie: string; csrf: string };
let admin: Jar;
let operator: Jar;
let viewer: Jar;

async function api(method: string, p: string, body?: unknown, who: Jar = admin): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}/api/operate${p}`.replace('/api/operate/api', '/api'), { method, headers: { cookie: who.cookie, 'x-csrf-token': who.csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

async function loginAs(username: string): Promise<Jar> {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }) });
  assert.equal(res.status, 200);
  const jar = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return { cookie: jar.join('; '), csrf: decodeURIComponent(jar.find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '') };
}

async function until<T>(what: string, f: () => T | Promise<T>, ms = 5_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function addAgent(id: string): void {
  db.getDb().prepare(`INSERT OR IGNORE INTO agents (id, host_id, host_name, api_key_prefix, api_key_hash, status, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, 'online', 0, 0)`).run(`agent-${id}`, id, id, `hash-${id}`);
}

async function introduce(id: string): Promise<void> {
  addAgent(id);
  operatorListener(`agent-${id}`, true);
  await until(`${id} introduced`, () => hosts().get(id)?.state === 'ready');
}

const finished = (id: string) => until('operation over', () => {
  const row = operations.getOperation(id);
  return row && row.status !== 'running' ? row : null;
});
const start = async (host: string, action: string, args: Record<string, unknown> = {}) => {
  const r = await api('POST', '/actions', { host, action, args });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return finished(r.json.operation.id);
};

before(async () => {
  Object.assign(process.env, {
    DATA_DIR: dataDir, MOCK_MODE: 'false', PROXMOX_HOST: '', DOCKER_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: PASSWORD, CORS_ORIGIN: ORIGIN,
    SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef', VICTORIAMETRICS_URL: '', VICTORIALOGS_URL: '', SMTP_HOST: '',
  });
  db = await import('../db/database');
  pki = await import('../security/agentPki');
  channelModule = await import('../operate/channel');
  hostsModule = await import('../operate/hosts');
  bookModule = await import('../operate/book');
  operations = await import('../operate/operations');
  operators = await import('../operate/operators');
  runbooks = await import('../operate/runbooks');
  runs = await import('../operate/runs');
  updates = await import('../operate/updates');
  terminal = await import('../operate/terminal');
  mutes = await import('../alerts/mutes');
  settings = await import('../security/settings');
  cryptoLib = await import('../security/crypto');
  users = await import('../security/users');
  ({ agentStreams: streams } = await import('../services/agentStream'));

  const { bootstrapSecurity } = await import('../security/boot');
  const { createApp } = await import('../app');
  const { attachWebSocket } = await import('../ws');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  const { prepareRules } = await import('../alerts/store');
  db.getDb();
  bootstrapSecurity();
  for (const role of ['OPERATOR', 'VIEWER'] as const) users.createUser({ username: role.toLowerCase(), name: role, password: PASSWORD, role });

  mock.method(streams, 'openChannel', (agentId: string, events: any) => fake.channel(agentId, events));
  mock.method(streams, 'isConnected', () => fake.connected);
  mock.method(streams, 'operatorReady', () => (fake.connected ? true : undefined));
  mock.method(streams, 'onOperator', (fn: typeof operatorListener) => (operatorListener = fn));
  fake = new FakeOperator();
  prepareRules();
  runbooks.prepareBooks();
  operators.watchOperators();
  operations.startOperations(hosts);

  server = http.createServer(createApp({ metrics: provider, notifications: new MockNotificationsProvider() }));
  attachWebSocket(server, { onTick: () => undefined, onNotifications: () => undefined } as any);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await loginAs('admin');
  operator = await loginAs('operator');
  viewer = await loginAs('viewer');
});

after(() => {
  server.closeAllConnections();
  server.close();
  db.getDb().close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  const d = db.getDb();
  for (const t of ['operators', 'operations', 'host_updates', 'runs', 'terminal_sessions', 'alerts', 'incidents', 'incident_events']) d.prepare(`DELETE FROM ${t}`).run();
  fake = new FakeOperator();
  lastSeen = Number.MAX_SAFE_INTEGER;
  lab = [{ id: 'one', containers: [{ name: 'web', running: true, composeProject: 'shop', ports: ['8080:80/tcp'] }, { name: 'db', running: true, composeProject: 'shop' }] }, { id: 'two' }];
  await introduce('one');
  await introduce('two');
});
afterEach(() => {
  for (const k of ['security.readOnly', 'security.emergencyLock', 'security.safeMode']) settings.setSetting(k, 'false');
});

describe('what a host allows', () => {
  it('reads the list like the host does', () => {
    const covers = (patterns: string[], name?: string) => hostsModule.covers({ allow: { containers: patterns } } as never, 'containers', name);
    assert.equal(covers(['*'], 'web'), true);
    assert.equal(covers(['*', '!vault*'], 'vaultwarden'), false);
    assert.equal(covers(['!vaultwarden'], 'web'), true);
    assert.equal(covers(['web', 'db-?'], 'db-1'), true);
    assert.equal(covers(['web'], 'website'), false);
    assert.equal(covers(['a.c'], 'abc'), false);
    assert.equal(covers(['php[78]*'], 'php8.3-fpm'), true);
    assert.equal(covers([], 'web'), false);
    assert.equal(covers(['web']), true);
  });

  it('says why something is not possible, and how to allow it', async () => {
    fake.allow = { containers: ['web'] };
    await introduce('one');
    await until('new list', () => !hosts().get('one')!.description!.allow.services);
    const preview = (action: string, args: object) => api('POST', '/actions/preview', { host: 'one', action, args }).then((r) => r.json.problem);
    assert.equal(await preview('container.restart', { name: 'web' }), null);
    assert.match(await preview('container.restart', { name: 'db' }), /leaves out db/);
    assert.match(await preview('service.restart', { name: 'nginx' }), /sudo nexora-agent operator allow services/);
    fake.connected = false;
    assert.match(await preview('container.restart', { name: 'web' }), /not connected/);
  });

  it('stops talking to a host with another identity until an administrator accepts it', async () => {
    fake = new FakeOperator(crypto.generateKeyPairSync('ed25519'));
    operatorListener('agent-one', true);
    await until('noticed', () => hosts().get('one')!.state === 'changed');
    const refused = await api('POST', '/actions', { host: 'one', action: 'container.restart', args: { name: 'web' } });
    assert.equal(refused.status, 409);
    assert.match(refused.json.message, /another identity/);

    const agent = (await api('GET', '/api/admin/agents')).json.agents.find((a: any) => a.id === 'agent-one');
    assert.equal(agent.operator.changedTo, channelModule.keyFingerprint(fake.key));
    assert.equal((await api('POST', '/api/admin/agents/agent-one/accept-key', { fingerprint: '0000-0000' })).status, 409);
    assert.equal((await api('POST', '/api/admin/agents/agent-one/accept-key', { fingerprint: agent.operator.changedTo }, operator)).status, 403);
    assert.equal((await api('POST', '/api/admin/agents/agent-one/accept-key', { fingerprint: agent.operator.changedTo })).status, 200);
    await until('trusted again', () => hosts().get('one')!.state === 'ready');
  });
});

describe('actions', () => {
  it('carries one out, keeps what it printed and writes it down', async () => {
    fake.handle = (_req, send) => {
      send('o', Buffer.from('stop web\n'));
      send('o', Buffer.from('start web é\n'));
      send('r', { ok: true, exit: 0, message: 'web restarted' });
    };
    const row = await start('one', 'container.restart', { name: 'web' });
    assert.deepEqual([row.status, row.message, row.by], ['ok', 'web restarted', 'admin']);
    assert.deepEqual([fake.asked[0].action, fake.asked[0].args, fake.asked[0].by], ['container.restart', { name: 'web' }, 'admin']);
    const seen = await api('GET', `/operations/${row.id}`);
    assert.equal(seen.json.output.text, 'stop web\nstart web é\n');
    assert.equal((await api('GET', `/operations/${row.id}?from=9`)).json.output.text, 'start web é\n');
    const log = db.getDb().prepare(`SELECT username, target, result FROM audit_logs WHERE action = 'operate.container.restart' ORDER BY id DESC LIMIT 1`).get() as any;
    assert.deepEqual([log.username, log.target, log.result], ['admin', 'one', 'success']);
  });

  it('names what goes down with it', async () => {
    const r = await api('POST', '/actions/preview', { host: 'one', action: 'container.stop', args: { name: 'web' } });
    assert.equal(r.json.danger, 'medium');
    assert.match(r.json.effect.join(' '), /port 8080 until someone starts it/);
    assert.match(r.json.effect.join(' '), /stack shop keeps running and may miss it: db/);
    const down = await api('POST', '/actions/preview', { host: 'one', action: 'host.restart', args: {} });
    assert.match(down.json.effect.join(' '), /2 containers go down with it: web, db/);
  });

  it('refuses names that are none, unknown actions and unknown hosts', async () => {
    for (const [host, action, args] of [
      ['one', 'container.restart', { name: '-rf /' }], ['one', 'container.restart', { name: 'web', extra: 1 }], ['one', 'service.stop', { name: 'a;b' }],
      ['one', 'shell.run', { command: 'id' }], ['nowhere', 'host.restart', {}], ['one', 'constructor', {}],
    ] as const) {
      assert.equal((await api('POST', '/actions', { host, action, args })).status, 400, `${action} ${JSON.stringify(args)}`);
    }
    assert.equal(fake.asked.length, 0);
  });

  it('is for operators and administrators only', async () => {
    assert.equal((await api('POST', '/actions', { host: 'one', action: 'container.restart', args: { name: 'web' } }, viewer)).status, 403);
    assert.equal((await api('GET', '/hosts', undefined, viewer)).status, 403);
    assert.equal((await api('GET', '/hosts', undefined, { cookie: '', csrf: '' })).status, 401);
    assert.equal((await api('POST', '/actions', { host: 'one', action: 'container.restart', args: { name: 'web' } }, operator)).status, 201);
    assert.equal((await api('POST', '/actions', { host: 'one', action: 'container.restart', args: { name: 'web' } }, { ...admin, csrf: 'wrong' })).status, 403);
  });

  it('does nothing while Nexora must not change anything', async () => {
    settings.setSetting('security.readOnly', 'true');
    assert.notEqual((await api('POST', '/actions', { host: 'one', action: 'container.restart', args: { name: 'web' } })).status, 201);
    const { aim } = await import('../operate/catalog');
    assert.throws(() => operations.startOperation(aim(hosts(), 'host.restart', 'one') as never, { username: 'x' }), /read-only/);
    assert.equal(fake.asked.length, 0);
  });

  it('picks up an action again when the connection drops in the middle', async () => {
    fake.handle = (req, send) => {
      if (!req.attach) return send('o', Buffer.from('first half, '));
      send('o', Buffer.from('second half'));
      send('r', { ok: true, message: 'done' });
    };
    const { json } = await api('POST', '/actions', { host: 'one', action: 'updates.install', args: { security: true } });
    const { id } = json.operation;
    await until('first half', async () => (await api('GET', `/operations/${id}`)).json.output.text);
    fake.cut();
    assert.equal(operations.getOperation(id)!.status, 'running');
    operatorListener('agent-one', true);
    assert.equal((await finished(id)).status, 'ok');
    assert.equal((await api('GET', `/operations/${id}`)).json.output.text, 'first half, second half');
    assert.deepEqual(fake.asked.filter((a) => a.action === 'updates.install').map((a) => [a.attach ?? false, a.offset]), [[false, 0], [true, 12]]);
  });

  it('believes nothing that was changed on the way', async () => {
    fake.tamper = true;
    const row = await start('one', 'container.restart', { name: 'web' }).catch((e) => e);
    // It may have been carried out, so it stays open until the host can say
    assert.match(String(row), /timed out/);
    fake.tamper = false;
    operatorListener('agent-one', true);
    await until('settled', () => operations.runningOperations().length === 0);
  });

  it('passes on why the host refused', async () => {
    fake.handle = (_req, send) => send('r', { ok: false, exit: 1, message: 'Not allowed on this host.' });
    const row = await start('one', 'container.restart', { name: 'web' });
    assert.deepEqual([row.status, row.message], ['failed', 'Not allowed on this host.']);
  });
});

describe('what an AI suggests', () => {
  const tools = () => import('../ai/tools');
  const ctx = (username: string, role: 'OPERATOR' | 'VIEWER') => ({ provider, timeZone: 'UTC', source: 'Copilot', auth: { user: { id: username, username, name: username, role, twoFactorEnabled: false, disabled: false, mustChangePassword: false }, sessionId: '' } });
  const suggest = async (args: object, tool = 'suggest_action') => {
    const { text, error } = await (await tools()).runTool(ctx('operator', 'OPERATOR'), tool, args);
    assert.equal(error, false, text);
    return (JSON.parse(text) as { suggestion: string }).suggestion;
  };

  it('happens only when a person says so, in their name', async () => {
    const id = await suggest({ host: 'one', action: 'container.restart', args: { name: 'web' }, reason: 'It hangs.' });
    assert.equal(fake.asked.length, 0, 'nothing has happened yet');
    const shown = (await api('GET', `/api/ai/suggestions/${id}`)).json.suggestion;
    assert.deepEqual([shown.problem, shown.mayApprove, shown.reason], [null, true, 'It hangs.']);
    assert.ok(shown.effect.length > 0);
    assert.equal((await api('POST', `/api/ai/suggestions/${id}/approve`, {}, viewer)).status, 403);
    const both = await Promise.all([api('POST', `/api/ai/suggestions/${id}/approve`, {}, operator), api('POST', `/api/ai/suggestions/${id}/approve`, {}, admin)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], 'two people at once start it once');
    const done = await finished(both.find((r) => r.status === 201)!.json.operation);
    assert.equal(done.status, 'ok');
    assert.deepEqual(fake.asked.map((a) => [a.action, a.args.name]), [['container.restart', 'web']]);
    assert.ok(['operator', 'admin'].includes(fake.asked[0].by));
  });

  it('is checked again at that moment', async () => {
    const id = await suggest({ host: 'one', action: 'container.restart', args: { name: 'web' }, reason: 'It hangs.' });
    settings.setSetting('security.emergencyLock', 'true');
    assert.ok([403, 409, 423].includes((await api('POST', `/api/ai/suggestions/${id}/approve`, {})).status));
    settings.setSetting('security.emergencyLock', 'false');
    fake.allow = { containers: ['db'] };
    await introduce('one');
    await until('new list', () => hosts().get('one')!.description!.allow.containers[0] === 'db');
    const r = await api('POST', `/api/ai/suggestions/${id}/approve`, {});
    assert.deepEqual([r.status, /leaves out web/.test(r.json.message)], [409, true]);
    assert.equal(fake.asked.length, 0);
    assert.equal((await api('GET', `/api/ai/suggestions/${id}`)).json.suggestion.status, 'open');
  });

  it('may be a runbook', async () => {
    const book = runbooks.listBooks()[0];
    const { text, error } = await (await tools()).runTool(ctx('operator', 'OPERATOR'), 'suggest_runbook', { runbook: book.id, hosts: ['one'], reason: 'Due.' });
    if (error) return assert.match(text, /\w/);
    const id = (JSON.parse(text) as { suggestion: string }).suggestion;
    const r = await api('POST', `/api/ai/suggestions/${id}/approve`, {});
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.ok(Number(r.json.run) > 0);
  });
});

describe('updates', () => {
  const list = { manager: 'apt', packages: [{ name: 'openssl', from: '1', to: '2', security: true, severity: 'important' }, { name: 'curl', from: '1', to: '2' }], tellsSecurity: true, restart: false };

  it('shows what waits on each host', async () => {
    fake.handle = (_req, send) => send('r', { ok: true, message: '2 updates', data: list });
    await start('one', 'updates.check', { refresh: true });
    const one = (await api('GET', '/updates')).json.hosts.find((h: any) => h.key === 'one');
    assert.deepEqual([one.pending, one.security, one.worst, one.restart, one.problem], [2, 1, 'important', false, null]);
    assert.equal((await api('GET', '/updates/one')).json.packages[0].name, 'openssl');
    const { json } = await api('POST', '/actions/preview', { host: 'one', action: 'updates.install', args: { security: true } });
    assert.match(json.effect[0], /1 package on one is replaced: openssl/);
  });

  it('looks by itself twice a day where that is allowed', async () => {
    fake.handle = (_req, send) => send('r', { ok: true, message: '', data: list });
    lab.push({ id: 'three', agent: false });
    operations.checkForUpdates(hosts());
    await until('both looked', () => updates.updatesOf('one') && updates.updatesOf('two'));
    assert.equal(fake.asked.length, 2);
    operations.checkForUpdates(hosts());
    assert.equal(fake.asked.length, 2);
    operations.checkForUpdates(hosts(), Date.now() + 13 * 60 * MIN);
    await until('looked again', () => fake.asked.length === 4);
    assert.equal((await api('GET', '/operations')).json.operations.length, 0, 'not worth a line in the activity');
  });

  it('rolls out in groups and stops at the first one that goes wrong', async () => {
    let bad = '';
    fake.handle = (req, send) => send('r', req.action === 'updates.check' ? { ok: true, message: '', data: { ...list, packages: [] } } : { ok: !bad, message: bad || 'Updates installed' });
    const plan = await api('POST', '/updates/rollout/plan', { stages: [['one'], ['two']], security: true, watch: 0 });
    assert.equal(plan.json.stages.length, 2);
    assert.match(plan.json.stages[0][0].steps[0].label, /security updates/);
    const engine = new runs.RunEngine(provider);
    const go = async () => {
      const { json } = await api('POST', '/updates/rollout', { stages: [['one'], ['two']], security: true, watch: 0 });
      return until('rollout over', async () => {
        await engine.tick();
        const r = runs.getRun(json.id)!;
        return r.ended_at ? r : null;
      });
    };
    const good = await go();
    assert.deepEqual([good.status, good.state.stages.flat().map((l) => l.status)], ['ok', ['ok', 'ok']]);
    bad = 'dpkg was interrupted';
    const failed = await go();
    assert.deepEqual([failed.status, failed.state.stages.flat().map((l) => l.status)], ['failed', ['failed', 'skipped']]);
    assert.match(failed.message, /one: dpkg was interrupted/);
    assert.equal((await api('POST', '/updates/rollout', { stages: [['one'], ['one']] })).status, 400);
  });
});

describe('runbooks', () => {
  const book = (over: object = {}) => ({ name: 'Test', hosts: ['one'], steps: [{ do: 'container.restart', with: { name: 'web' } }], ...over });
  const parse = (over: object) => bookModule.bookSchema.safeParse(book(over));
  const run = async (id: number, engine = new runs.RunEngine(provider)) =>
    until('run over', async () => {
      await engine.tick();
      const r = runs.getRun(id)!;
      return r.ended_at ? r : null;
    });
  const make = async (over: object) => {
    const r = await api('POST', '/runbooks', book(over));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.runbook;
  };

  it('starts with a library in which nothing runs by itself', () => {
    const all = runbooks.listBooks();
    assert.equal(all.length, 5);
    assert.ok(all.every((b) => !b.enabled));
    assert.ok(all.some((b) => /unhealthy/.test(b.name)) && all.some((b) => /Docker/.test(b.name)) && all.some((b) => /Security/.test(b.name)) && all.some((b) => /logs/.test(b.name)) && all.some((b) => /ZFS/.test(b.name)));
  });

  it('says what is wrong with one', () => {
    const problems = (over: object) => parse(over).error?.issues.map((i) => i.message).join('; ') ?? '';
    assert.equal(problems({}), '');
    assert.match(problems({ steps: [] }), /at least one step/);
    assert.match(problems({ steps: [{ do: 'container.restart', with: { name: '{{which}}' } }] }), /\{\{which\}\} is not one of the inputs/);
    assert.equal(problems({ inputs: [{ name: 'which', kind: 'container' }], steps: [{ do: 'container.restart', with: { name: '{{which}}' } }] }), '');
    assert.equal(problems({ inputs: [{ name: 'days' }], steps: [{ do: 'logs.rotate', with: { days: '{{days}}' } }] }), '');
    assert.match(problems({ steps: [{ do: 'container.restart', with: {} }] }), /./);
    assert.match(problems({ steps: [{ do: 'shell.run', with: {} }] }), /./);
    assert.match(problems({ schedule: { days: ['mon'], at: '25:00', timeZone: 'UTC' } }), /time like/);
    assert.match(problems({ schedule: { days: ['mon'], at: '02:00', timeZone: 'Mars/Base' } }), /time zone/);
  });

  it('checks, acts and checks again', async () => {
    lab[0].containers![0].health = 'unhealthy';
    fake.handle = (_req, send) => {
      lab[0].containers![0].health = 'healthy';
      send('r', { ok: true, message: 'web restarted' });
    };
    const b = await make({ steps: [
      { check: 'container.unhealthy', with: { name: 'web' }, otherwise: 'finish' }, { do: 'container.restart', with: { name: 'web' } }, { check: 'container.healthy', with: { name: 'web' }, within: 5 },
    ] });
    const first = await run((await api('POST', `/runbooks/${b.id}/run`, {})).json.id);
    assert.deepEqual([first.status, first.state.stages[0][0].steps.map((s) => s.status)], ['ok', ['ok', 'ok', 'ok']]);
    const second = await run((await api('POST', `/runbooks/${b.id}/run`, {})).json.id);
    assert.deepEqual([second.status, second.state.stages[0][0].steps.map((s) => s.status)], ['ok', ['ok', 'skipped', 'skipped']]);
    assert.equal(fake.asked.length, 1, 'nothing is done to a healthy one');
  });

  it('waits for a report from after the action before it believes a check', async () => {
    lastSeen = Date.now() - 1_000;
    const b = await make({ steps: [{ do: 'container.restart', with: { name: 'web' } }, { check: 'container.running', with: { name: 'web' } }] });
    const { id } = (await api('POST', `/runbooks/${b.id}/run`, {})).json;
    const engine = new runs.RunEngine(provider);
    await until('at the check', async () => {
      await engine.tick();
      return runs.getRun(id)!.state.stages[0][0].steps[1].status === 'running';
    });
    assert.match(runs.getRun(id)!.state.stages[0][0].steps[1].message!, /waiting for the next report/);
    lastSeen = Number.MAX_SAFE_INTEGER;
    await engine.tick(Date.now() + 10_000);
    await engine.tick(Date.now() + 10_000);
    assert.equal(runs.getRun(id)!.status, 'ok');
  });

  it('knows a real restart from a host that never went down', async () => {
    const { ask } = await import('../operate/checks');
    const since = Date.now() - 60_000;
    lastSeen = Date.now();
    lab[0].uptimeSeconds = 5_000;
    assert.equal((await ask('host.back', {}, hosts().get('one')!, { since })).is, 'no');
    lab[0].uptimeSeconds = 20;
    assert.equal((await ask('host.back', {}, hosts().get('one')!, { since })).is, 'yes');
    lab[0].status = 'offline';
    assert.equal((await ask('host.back', {}, hosts().get('one')!, { since })).is, 'no');
  });

  it('stops at a failure, unless a step may fail', async () => {
    fake.handle = (req, send) => send('r', { ok: req.args.name !== 'web', message: req.args.name === 'web' ? 'no such thing' : 'done' });
    const steps = (onFailure: string) => [{ do: 'container.restart', with: { name: 'web' }, onFailure }, { do: 'container.restart', with: { name: 'db' } }];
    const strict = await run((await api('POST', `/runbooks/${(await make({ steps: steps('stop') })).id}/run`, {})).json.id);
    assert.deepEqual([strict.status, strict.state.stages[0][0].steps.map((s) => s.status)], ['failed', ['failed', 'skipped']]);
    const lax = await run((await api('POST', `/runbooks/${(await make({ steps: steps('continue') })).id}/run`, {})).json.id);
    assert.deepEqual([lax.status, lax.state.stages[0][0].steps.map((s) => s.status)], ['ok', ['failed', 'ok']]);
  });

  it('waits for an administrator where one has to agree', async () => {
    const b = await make({ approval: 'required' });
    const { id } = (await api('POST', `/runbooks/${b.id}/run`, {}, operator)).json;
    const engine = new runs.RunEngine(provider);
    await engine.tick();
    assert.deepEqual([runs.getRun(id)!.status, fake.asked.length], ['approval', 0]);
    assert.equal((await api('POST', `/runs/${id}/approve`, {}, operator)).status, 403);
    assert.equal((await api('POST', `/runs/${id}/approve`, {})).status, 200);
    const done = await run(id, engine);
    assert.deepEqual([done.status, done.by, done.approved_by], ['ok', 'operator', 'admin']);
    assert.equal((await api('POST', `/runs/${id}/approve`, {})).status, 409);
  });

  it('asks once for hosts that go together, in the middle of a run', async () => {
    const b = await make({ hosts: ['one', 'two'], order: 'together', steps: [{ do: 'updates.check' }, { approval: 'Install them?' }, { do: 'updates.install' }] });
    const { id } = (await api('POST', `/runbooks/${b.id}/run`, {})).json;
    const engine = new runs.RunEngine(provider);
    await until('asked', async () => {
      await engine.tick();
      return runs.getRun(id)!.status === 'approval';
    });
    assert.ok(runs.getRun(id)!.state.stages[0].every((l) => l.steps[1].status === 'approval'));
    assert.equal(fake.asked.filter((a) => a.action === 'updates.install').length, 0);
    await api('POST', `/runs/${id}/approve`, {});
    assert.equal((await run(id, engine)).status, 'ok');
  });

  it('can be cancelled, and stands still while Nexora is locked', async () => {
    const b = await make({ steps: [{ wait: 30 }, { do: 'container.restart', with: { name: 'web' } }] });
    const { id } = (await api('POST', `/runbooks/${b.id}/run`, {})).json;
    const engine = new runs.RunEngine(provider);
    await engine.tick();
    settings.setSetting('security.emergencyLock', 'true');
    await engine.tick(Date.now() + 31 * MIN);
    assert.equal(runs.getRun(id)!.state.stages[0][0].steps[0].status, 'running');
    settings.setSetting('security.emergencyLock', 'false');
    assert.equal((await api('POST', `/runs/${id}/cancel`, {}, operator)).status, 200);
    await engine.tick(Date.now() + 31 * MIN);
    assert.deepEqual([runs.getRun(id)!.status, fake.asked.length], ['cancelled', 0]);
  });

  it('shows what it would do without doing it', async () => {
    fake.allow = { containers: ['web'] };
    await introduce('one');
    await until('new list', () => !hosts().get('one')!.description!.allow.updates);
    const steps = [{ check: 'metric', with: { metric: 'cpu', op: 'below', value: 50 } }, { do: 'container.restart', with: { name: '{{c}}' } }, { do: 'updates.install' }, { wait: 5 }];
    const plan = await api('POST', '/runbooks/plan', { book: book({ inputs: [{ name: 'c', kind: 'container' }], steps }), inputs: { c: 'web' } });
    const [check, act, install, wait] = plan.json.stages[0][0].steps;
    assert.deepEqual([check.now.is, act.problem, act.label], ['yes', undefined, 'Restart container web']);
    assert.match(install.problem, /doesn't allow this/);
    assert.equal(wait.label, 'Wait 5 minutes');
    assert.equal(fake.asked.length, 0);
    assert.match((await api('POST', '/runbooks/plan', { book: book({ inputs: [{ name: 'c' }], steps }) })).json.message, /Fill in: c/);
  });

  it('starts on an alert, with what the alert is about, and not over and over', async () => {
    const b = await make({ hosts: [], inputs: [{ name: 'container', kind: 'container' }], alert: { rules: ['rule-1'], cooldown: 30 }, steps: [{ do: 'container.restart', with: { name: '{{container}}' } }] });
    const now = Date.now();
    const fire = (at: number, resource: string, muted = 0) =>
      Number(db.getDb().prepare(`INSERT INTO alerts (rule_id, rule_name, host, host_name, resource, severity, summary, started_at, fired_at, muted) VALUES ('rule-1', 'Down', 'one', 'one', ?, 'warning', '', ?, ?, ?)`).run(resource, at, at, muted).lastInsertRowid);
    const old = fire(now - MIN, 'web');
    assert.equal((await api('PUT', `/runbooks/${b.id}/enabled`, { enabled: true })).status, 200);
    let clock = Date.now() + MIN;
    const tick = () => new runs.RunEngine(provider).tick((clock += 10_000));
    const mine = () => runs.listRuns({ runbook: b.id, limit: 50 });
    await tick();
    assert.equal(mine().length, 0, 'what was firing before it was switched on is not its business');

    const quiet = fire(clock, 'db', 1);
    await tick();
    assert.equal(mine().length, 0, 'a silenced alert starts nothing');
    db.getDb().prepare('UPDATE alerts SET resolved_at = ? WHERE id IN (?, ?)').run(clock, old, quiet);

    const alert = fire(clock, 'web');
    await tick();
    assert.deepEqual([mine().length, mine()[0].state.inputs, mine()[0].cause, mine()[0].alert_id], [1, { container: 'web' }, 'alert', alert]);
    db.getDb().prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(clock, alert);
    fire(clock, 'web');
    await tick();
    assert.equal(mine().length, 1, 'the same trouble again soon is left to people');
    fire(clock, 'db');
    await tick();
    assert.equal(mine().length, 2);
    await until('asked for both', async () => {
      await tick();
      return fake.asked.length === 2;
    });
    assert.deepEqual(fake.asked.map((a) => [a.args.name, a.by]), [['web', 'Test (runbook)'], ['db', 'Test (runbook)']]);
    await api('DELETE', `/runbooks/${b.id}`);
  });

  it('runs on its schedule, but not hours late', async () => {
    const b = await make({ schedule: { days: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], at: '03:00', timeZone: 'Asia/Manila' } });
    await api('PUT', `/runbooks/${b.id}/enabled`, { enabled: true });
    const next = (await api('GET', '/runbooks')).json.runbooks.find((x: any) => x.id === b.id).nextRunAt;
    assert.equal(new Date(next).toISOString().slice(11, 16), '19:00');
    const mine = () => runs.listRuns({ runbook: b.id, limit: 50 }).length;
    await new runs.RunEngine(provider).tick(next - 1_000);
    assert.equal(mine(), 0);
    await new runs.RunEngine(provider).tick(next + 1_000);
    assert.equal(mine(), 1);
    await new runs.RunEngine(provider).tick(next + 7_000);
    assert.equal(mine(), 1);
    await new runs.RunEngine(provider).tick(next + 27 * 60 * MIN);
    assert.equal(mine(), 1, 'three hours late is too late');
    await api('DELETE', `/runbooks/${b.id}`);
  });

  it('only starts by itself when it has everything it needs', async () => {
    const b = await make({ hosts: [], schedule: { days: ['mon'], at: '03:00', timeZone: 'UTC' } });
    const r = await api('PUT', `/runbooks/${b.id}/enabled`, { enabled: true });
    assert.equal(r.status, 400);
    assert.match(r.json.message, /on which hosts/);
    assert.equal((await api('POST', '/runbooks', book(), operator)).status, 403);
  });

  it('finds the next time across a clock change', () => {
    const at = (s: string) => Date.parse(s);
    const daily = { days: [0, 1, 2, 3, 4, 5, 6], at: '02:30', timeZone: 'Europe/Berlin' };
    assert.equal(new Date(mutes.nextTime(daily, at('2026-10-24T12:00:00Z'))).toISOString(), '2026-10-25T01:30:00.000Z', 'once, though clocks show it twice');
    assert.equal(new Date(mutes.nextTime(daily, at('2026-10-25T12:00:00Z'))).toISOString(), '2026-10-26T01:30:00.000Z');
    assert.equal(new Date(mutes.nextTime({ days: [0], at: '04:00', timeZone: 'UTC', monthly: true }, at('2026-11-02T00:00:00Z'))).toISOString(), '2026-12-06T04:00:00.000Z');
    assert.equal(mutes.nextTime({ days: [], at: '04:00', timeZone: 'UTC' }, 0), Infinity);
  });
});

describe('step-up', () => {
  it('asks for the password again, or for a code that works once', async () => {
    const step = (body: object, who = admin) => api('POST', '/api/auth/step-up', body, who);
    const who = await loginAs('admin');
    assert.deepEqual((await api('GET', '/api/auth/step-up', undefined, who)).json, { method: 'password', until: null });
    assert.equal((await step({ password: 'wrong' }, who)).status, 400);
    assert.equal((await step({ password: PASSWORD }, who)).status, 200);
    assert.ok((await api('GET', '/api/auth/step-up', undefined, who)).json.until > Date.now());
    assert.equal((await api('GET', '/api/auth/step-up', undefined, await loginAs('admin'))).json.until, null, 'only for this session');

    const id = (db.getDb().prepare(`SELECT id FROM users WHERE username = 'operator'`).get() as { id: string }).id;
    const { secret } = users.setupTwoFactor(id);
    assert.ok(users.enableTwoFactor(id, cryptoLib.totpFor(secret)));
    const code = cryptoLib.totpFor(secret);
    assert.equal((await step({ password: PASSWORD }, operator)).status, 400);
    assert.equal((await step({ code }, operator)).status, 200);
    assert.equal((await step({ code }, operator)).status, 400, 'not twice');
    users.disableTwoFactor(id);
  });

  it('gives up on somebody who keeps guessing', async () => {
    const who = await loginAs('viewer');
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push((await api('POST', '/api/auth/step-up', { password: `guess ${i}` }, who)).status);
    assert.deepEqual(tries, [400, 400, 400, 400, 400, 429]);
  });
});

describe('terminal', () => {
  const connect = (ticket: string, who = admin, origin = ORIGIN) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/terminal`, { headers: { cookie: who.cookie, origin } });
    const seen = { text: '', messages: [] as any[], code: 0, error: '' };
    ws.on('open', () => ws.send(JSON.stringify({ ticket })));
    ws.on('message', (d, binary) => (binary ? (seen.text += d.toString()) : seen.messages.push(JSON.parse(d.toString()))));
    ws.on('close', (code) => (seen.code = code));
    ws.on('error', (e) => (seen.error = e.message));
    return { ws, seen };
  };
  /** A shell that repeats what is typed. */
  const echo: FakeOperator['handle'] = async (_req, send, next) => {
    send('n', { opened: true, user: 'alex' });
    send('o', Buffer.from('$ '));
    for (;;) {
      const f = await next();
      if (f.kind === 'i') send('o', Buffer.from(`<${f.data.toString()}>`));
      if (f.kind === 'w') send('o', Buffer.from(`size ${f.data.toString()}`));
      if (f.kind === 'x') return send('r', { ok: true, message: 'The shell ended.' });
    }
  };
  const openOne = async (body: object = {}) => {
    const r = await api('POST', '/terminals', { host: 'one', cols: 80, rows: 24, ...body });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.ticket as string;
  };

  before(async () => {
    await api('POST', '/api/auth/step-up', { password: PASSWORD });
  });

  it('is for administrators who have just proven who they are', async () => {
    assert.equal((await api('POST', '/terminals', { host: 'one', cols: 80, rows: 24 }, operator)).status, 403);
    const r = await api('POST', '/terminals', { host: 'one', cols: 80, rows: 24 }, await loginAs('admin'));
    assert.deepEqual([r.status, r.json.error], [403, 'step_up_required']);
  });

  it('types, shows and records', async () => {
    fake.handle = echo;
    const { ws, seen } = connect(await openOne());
    await until('opened', () => seen.messages.find((m) => m.type === 'opened'));
    ws.send(Buffer.from('ls'));
    ws.send(JSON.stringify({ type: 'resize', cols: 100, rows: 30 }));
    ws.send(JSON.stringify({ type: 'taken', bytes: 10 }));
    await until('echoed', () => seen.text.includes('<ls>') && seen.text.includes('"cols":100'));
    assert.deepEqual(fake.asked[0].args, { cols: 80, rows: 24 });
    ws.close();
    const row = await until('written down', async () => (await api('GET', '/terminals')).json.terminals.find((t: any) => t.endedAt));
    assert.deepEqual([row.login, row.by, row.recording], ['alex', 'admin', true]);
    const cast = (await api('GET', `/terminals/${row.id}/recording`)).json as string;
    const [head, ...lines] = cast.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual([head.version, head.width], [2, 80]);
    assert.equal(lines.filter((l) => l[1] === 'o').map((l) => l[2]).join('').startsWith('$ <ls>'), true);
    assert.ok(lines.some((l) => l[1] === 'r' && l[2] === '100x30'));
    assert.equal((await api('GET', `/terminals/${row.id}/recording`, undefined, operator)).status, 403);
    assert.equal(fs.statSync(terminal.recordingFile(row.id)).mode & 0o777, 0o600);
    const log = db.getDb().prepare(`SELECT action FROM audit_logs WHERE action LIKE 'terminal.%' ORDER BY id`).all().map((r: any) => r.action);
    assert.deepEqual(log.slice(0, 3), ['terminal.opened', 'terminal.closed', 'terminal.watched']);
  });

  it('wants a ticket that is fresh, unused and from the same session', async () => {
    fake.handle = echo;
    const ticket = await openOne();
    const other = await loginAs('admin');
    const stolen = connect(ticket, other);
    await until('refused', () => stolen.seen.code);
    assert.equal(stolen.seen.code, 4401);
    const late = connect(ticket);
    await until('refused', () => late.seen.code);
    assert.equal(late.seen.code, 4401);
    const foreign = connect(await openOne(), admin, 'https://evil.example');
    await until('refused', () => foreign.seen.error);
    assert.match(foreign.seen.error, /403/);
    const nobody = connect('x', { cookie: '', csrf: '' });
    await until('refused', () => nobody.seen.error);
    assert.match(nobody.seen.error, /401/);
    assert.equal(fake.asked.length, 0);
  });

  it('ends when the host drops off', async () => {
    fake.handle = echo;
    const { seen } = connect(await openOne({ container: 'web' }));
    await until('opened', () => seen.messages.find((m) => m.type === 'opened'));
    assert.equal(fake.asked[0].action, 'container.terminal');
    assert.equal(fake.asked[0].args.name, 'web');
    fake.cut();
    const closed = await until('told', () => seen.messages.find((m) => m.type === 'closed'));
    assert.match(closed.message, /connection to the agent was lost/);
  });

  it('ends within seconds when the session is revoked', { timeout: 15_000 }, async () => {
    fake.handle = echo;
    const who = await loginAs('admin');
    await api('POST', '/api/auth/step-up', { password: PASSWORD }, who);
    const { ticket } = (await api('POST', '/terminals', { host: 'one', cols: 80, rows: 24 }, who)).json;
    const { seen } = connect(ticket, who);
    await until('opened', () => seen.messages.find((m) => m.type === 'opened'));
    await api('POST', '/api/auth/logout', {}, who);
    const closed = await until('told', () => seen.messages.find((m) => m.type === 'closed'), 8_000);
    assert.match(closed.message, /not signed in/);
  });

  it('deletes recordings when their time is up', async () => {
    fake.handle = echo;
    const { ws, seen } = connect(await openOne());
    await until('opened', () => seen.messages.length > 0);
    ws.close();
    const row = await until('over', async () => (await api('GET', '/terminals')).json.terminals.find((t: any) => t.endedAt));
    terminal.pruneRecordings(Date.now() + 31 * 24 * 60 * MIN);
    assert.equal(fs.existsSync(terminal.recordingFile(row.id)), false);
    assert.equal((await api('GET', `/terminals/${row.id}/recording`)).status, 404);
    assert.equal((await api('GET', '/terminals')).json.terminals[0].recording, false);
  });
});
