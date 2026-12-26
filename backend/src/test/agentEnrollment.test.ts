/**
 * Phase 2b: token enrollment, the agent CA, the mTLS listener, the stream
 * channel, certificate renewal/rotation, "require mTLS" and revocation.
 *
 * Runs the real Core app and the real agent mTLS listener on ephemeral ports
 * and plays the agent's side with node:crypto, following the wire contract
 * the Go agent implements.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import WebSocket from 'ws';

const ADMIN_PASSWORD = 'Zq7!mN4pRt9W';
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-enroll-'));

let server: http.Server;
let tlsServer: https.Server;
let base = '';
let tlsPort = 0;
let jar: Record<string, string> = {};
let getDb: () => any;
let enrollment: typeof import('../services/agentEnrollment');
let pki: typeof import('../security/agentPki');

function parseJar(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(',')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).split(';')[0].trim();
  }
  return out;
}
const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

async function admin(method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(base + '/api/admin' + p, {
    method,
    headers: { 'content-type': 'application/json', cookie: cookie(), 'x-csrf-token': jar.csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function post(p: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

interface AgentKeys {
  privateKey: crypto.KeyObject;
  keyPem: string;
  spkiB64: string;
}
function agentKeys(): AgentKeys {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
  return {
    privateKey,
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    spkiB64: (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'),
  };
}

function enrollBody(token: string, hostId: string, keys: AgentKeys, over: Partial<{ timestamp: number; nonce: string }> = {}) {
  const [id, secret] = token.slice(4).split('.');
  const fields = {
    tokenId: id,
    timestamp: over.timestamp ?? Date.now(),
    nonce: over.nonce ?? crypto.randomBytes(16).toString('base64url'),
    hostId,
    hostName: hostId,
    publicKey: keys.spkiB64,
  };
  const { authKey } = enrollment.deriveKeys(secret);
  const signature = crypto.createHmac('sha256', authKey).update(enrollment.requestCanonical(fields)).digest('base64url');
  return { body: { ...fields, signature, agentVersion: '3.0.0-test', os: 'Debian 13' }, secret };
}

/** Request over the mTLS listener with a client certificate. */
function mtls(method: string, p: string, cert: string | null, keyPem: string | null, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: tlsPort,
        path: p,
        method,
        servername: 'nexora-core',
        ca: [pki.getAgentCa().certPem],
        ...(cert && keyPem ? { cert, key: keyPem } : {}),
        headers: { 'content-type': 'application/json' },
        agent: false,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: data ? JSON.parse(data) : null }));
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const reportPayload = (hostId: string) => ({
  hostInfo: { hostId, hostName: hostId, ip: '10.0.0.7', os: 'Debian 13', hostType: 'vm' },
  capabilities: ['cpu'],
  plugins: [{ plugin: 'linux', collectedAt: Date.now(), data: { cpu: { usagePercent: 12.5, cores: 2 }, memory: { totalGb: 4, usedGb: 1 } } }],
  events: [],
  reportedAt: Date.now(),
  agentVersion: '3.0.0-test',
});

function openStream(url: string, opts: WebSocket.ClientOptions): Promise<{ ws: WebSocket; next: () => Promise<any>; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, 'nexora.agent.v1', opts);
    const queue: any[] = [];
    const waiters: Array<(m: any) => void> = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      const w = waiters.shift();
      if (w) w(m);
      else queue.push(m);
    });
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    ws.on('open', () =>
      resolve({
        ws,
        closed,
        next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r))),
      }),
    );
    ws.on('unexpected-response', (_req, res) => reject(new Error(`upgrade refused: ${res.statusCode}`)));
    ws.on('error', reject);
  });
}

before(async () => {
  process.env.MOCK_MODE = 'false';
  process.env.DATA_DIR = DATA_DIR;
  process.env.ADMIN_INITIAL_PASSWORD = ADMIN_PASSWORD;
  process.env.SECRET_ENCRYPTION_KEY = 'test-encryption-key-1234567890-abcdef';

  const { createApp } = await import('../app');
  const { TelemetryEngine } = await import('../telemetry/engine');
  const { MockMetricsProvider } = await import('../providers/mockMetricsProvider');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  const { attachWebSocket } = await import('../ws');
  const { createAgentTlsServer } = await import('../services/agentTls');
  const db = await import('../db/database');
  const { bootstrapSecurity } = await import('../security/boot');
  enrollment = await import('../services/agentEnrollment');
  pki = await import('../security/agentPki');
  getDb = db.getDb;
  getDb();
  bootstrapSecurity();

  server = http.createServer(createApp({ metrics: new MockMetricsProvider(new TelemetryEngine()), notifications: new MockNotificationsProvider() }));
  attachWebSocket(server, { onTick() {}, onNotifications() {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  tlsServer = createAgentTlsServer();
  await new Promise<void>((r) => tlsServer.listen(0, '127.0.0.1', r));
  tlsPort = (tlsServer.address() as { port: number }).port;

  const login = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  jar = parseJar(login.headers.get('set-cookie') || '');
});

after(async () => {
  const { agentStreams } = await import('../services/agentStream');
  agentStreams.closeAll();
  server.close();
  tlsServer.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe('agent CA', () => {
  it('issues P-384 certificates that chain to a persistent CA', () => {
    const ca = pki.getAgentCa();
    const caCert = new crypto.X509Certificate(ca.certPem);
    assert.equal(caCert.ca, true);
    assert.equal(caCert.publicKey.asymmetricKeyDetails?.namedCurve, 'secp384r1');
    const { certPem } = pki.getServerCredentials();
    const srv = new crypto.X509Certificate(certPem);
    assert.ok(srv.checkIssued(caCert) && srv.verify(caCert.publicKey));
    assert.equal(srv.checkHost('nexora-core'), 'nexora-core');
    pki.resetPkiCache();
    assert.equal(pki.getAgentCa().fingerprint, ca.fingerprint, 'the CA survives a restart');
    const row = getDb().prepare("SELECT key_enc FROM agent_pki WHERE name = 'ca'").get();
    assert.ok(row.key_enc.startsWith('v1:') && !row.key_enc.includes('PRIVATE KEY'), 'the CA key is encrypted at rest');
  });

  it('rejects public keys other than ECDSA P-384', () => {
    const p256 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const ed = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    assert.equal(pki.parseAgentPublicKey(p256), null);
    assert.equal(pki.parseAgentPublicKey(ed), null);
    assert.equal(pki.parseAgentPublicKey('not base64!'), null);
    assert.ok(pki.parseAgentPublicKey(agentKeys().spkiB64));
  });
});

describe('enrollment', () => {
  let token = '';
  const keys = agentKeys();
  let enrolled: any;
  let secret = '';

  it('admin creates a token; the list never shows the secret', async () => {
    const r = await admin('POST', '/agents/enrollment-tokens', { label: 'lab rollout', ttlMinutes: 60, maxUses: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    token = r.json.token;
    assert.match(token, /^nxe_[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/);
    const list = await admin('GET', '/agents/enrollment-tokens');
    assert.equal(list.json.tokens[0].status, 'active');
    assert.ok(!JSON.stringify(list.json).includes(token.split('.')[1]));
    const bad = await admin('POST', '/agents/enrollment-tokens', { ttlMinutes: 1 });
    assert.equal(bad.status, 400);
  });

  it('rejects a wrong signature with 401 without consuming the token', async () => {
    const { body } = enrollBody(token, 'enr-host-1', keys);
    const r = await post('/api/agent/enroll', { ...body, signature: crypto.randomBytes(32).toString('base64url') });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'enrollment_token_invalid');
  });

  it('rejects a stale timestamp', async () => {
    const { body } = enrollBody(token, 'enr-host-1', keys, { timestamp: Date.now() - 10 * 60_000 });
    const r = await post('/api/agent/enroll', body);
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'enrollment_clock_skew');
  });

  it('enrolls: proof verifies, the sealed key opens, the agent row holds the certificate', async () => {
    const built = enrollBody(token, 'enr-host-1', keys);
    secret = built.secret;
    const r = await post('/api/agent/enroll', built.body);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    enrolled = r.json;
    const { authKey, sealKey } = enrollment.deriveKeys(secret);
    const proof = crypto.createHmac('sha256', authKey).update(enrollment.responseCanonical({ ...enrolled, nonce: built.body.nonce })).digest('base64url');
    assert.equal(enrolled.proof, proof, 'response proof matches');
    const apiKey = enrollment.unseal(sealKey, enrolled.sealedApiKey, built.body.nonce);
    assert.ok(apiKey?.startsWith('hl_'), 'sealed API key opens with the token secret');
    assert.ok(!JSON.stringify(enrolled).includes(apiKey!), 'the API key never travels in clear');
    enrolled.apiKey = apiKey;
    assert.equal(enrolled.serverName, 'nexora-core');

    const cert = new crypto.X509Certificate(enrolled.certificate);
    assert.ok(cert.checkIssued(new crypto.X509Certificate(enrolled.caCertificate)));
    assert.equal(cert.subject.split('CN=')[1], enrolled.agentId);
    const row = getDb().prepare('SELECT * FROM agents WHERE id = ?').get(enrolled.agentId);
    assert.equal(row.host_id, 'enr-host-1');
    assert.equal(row.cert_fingerprint, cert.fingerprint256);
    assert.ok(row.enrolled_at > 0);

    // Replaying the same request: the nonce was already used.
    const replay = await post('/api/agent/enroll', built.body);
    assert.equal(replay.status, 401);
    assert.equal(replay.json.error, 'enrollment_replayed');
  });

  it('a used single-use token answers 410', async () => {
    const r = await post('/api/agent/enroll', enrollBody(token, 'enr-host-2', agentKeys()).body);
    assert.equal(r.status, 410);
    const list = await admin('GET', '/agents/enrollment-tokens');
    assert.equal(list.json.tokens[0].status, 'used');
  });

  it('refuses to enroll over an existing host, and honours revocation', async () => {
    const multi = (await admin('POST', '/agents/enrollment-tokens', { maxUses: 5 })).json;
    const dup = await post('/api/agent/enroll', enrollBody(multi.token, 'enr-host-1', agentKeys()).body);
    assert.equal(dup.status, 409);
    assert.equal((await admin('DELETE', `/agents/enrollment-tokens/${multi.id}`)).status, 200);
    const revoked = await post('/api/agent/enroll', enrollBody(multi.token, 'enr-host-9', agentKeys()).body);
    assert.equal(revoked.status, 410);
  });

  describe('mTLS listener', () => {
    it('serves register and report to the enrolled certificate', async () => {
      const reg = await mtls('POST', '/api/agent/register', enrolled.certificate, keys.keyPem, { hostId: 'enr-host-1', hostName: 'enr-host-1', ip: '10.0.0.7' });
      assert.equal(reg.status, 200, JSON.stringify(reg.json));
      assert.equal(reg.json.hostId, 'enr-host-1');
      const rep = await mtls('POST', '/api/agent/report', enrolled.certificate, keys.keyPem, reportPayload('enr-host-1'));
      assert.equal(rep.status, 200);
      const row = getDb().prepare('SELECT * FROM agents WHERE id = ?').get(enrolled.agentId);
      assert.equal(row.status, 'online');
      assert.equal(row.last_auth, 'mtls');
      assert.equal(row.last_transport, 'http');
      assert.equal(row.cpu_usage, 12.5);
      const me = await mtls('GET', '/api/agent/whoami', enrolled.certificate, keys.keyPem);
      assert.equal(me.status, 200);
      assert.deepEqual([me.json.agentId, me.json.hostId, me.json.auth, me.json.requireMtls], [enrolled.agentId, 'enr-host-1', 'mtls', false]);
    });

    it('refuses clients without a certificate, or with one from another CA', async () => {
      await assert.rejects(mtls('POST', '/api/agent/report', null, null, {}));
      const rogue = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
      const { issueCertificate } = await import('../security/x509');
      const rogueCert = issueCertificate({
        profile: 'client', subject: enrolled.agentId, subjectKey: rogue.publicKey, issuer: 'Nexora Agent CA',
        issuerKey: rogue.privateKey, issuerPublicKey: rogue.publicKey, notBefore: new Date(Date.now() - 60_000), notAfter: new Date(Date.now() + 86_400_000),
      });
      await assert.rejects(mtls('POST', '/api/agent/report', rogueCert, rogue.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, {}));
    });

    it('negotiates TLS 1.3', async () => {
      const sock = tls.connect({ host: '127.0.0.1', port: tlsPort, servername: 'nexora-core', ca: [enrolled.caCertificate], cert: enrolled.certificate, key: keys.keyPem });
      await new Promise<void>((r, j) => { sock.once('secureConnect', () => r()); sock.once('error', j); });
      assert.equal(sock.getProtocol(), 'TLSv1.3');
      assert.equal(sock.authorized, true);
      sock.destroy();
    });
  });

  describe('stream channel', () => {
    it('welcomes the agent over mTLS and acknowledges reports and events', async () => {
      const s = await openStream(`wss://127.0.0.1:${tlsPort}/api/agent/stream`, {
        ca: [enrolled.caCertificate], cert: enrolled.certificate, key: keys.keyPem, servername: 'nexora-core',
      } as WebSocket.ClientOptions);
      const welcome = await s.next();
      assert.equal(welcome.type, 'welcome');
      assert.equal(welcome.agentId, enrolled.agentId);
      assert.equal(welcome.auth, 'mtls');
      s.ws.send(JSON.stringify({ type: 'report', id: 'r1', payload: reportPayload('enr-host-1') }));
      const ack = await s.next();
      assert.deepEqual([ack.type, ack.id, ack.status], ['ack', 'r1', 200]);
      assert.equal(getDb().prepare('SELECT last_transport FROM agents WHERE id = ?').get(enrolled.agentId).last_transport, 'stream');
      s.ws.send(JSON.stringify({ type: 'events', id: 'e1', payload: { hostId: 'enr-host-1', events: [{ id: 'x', timestamp: Date.now(), severity: 'info', plugin: 'linux', resource: 'cpu', message: 'm', previousState: 'a', currentState: 'b' }] } }));
      const evAck = await s.next();
      assert.equal(evAck.status, 200);
      assert.equal(evAck.body.accepted, 1);
      s.ws.send(JSON.stringify({ type: 'nonsense', id: 'n1' }));
      assert.equal((await s.next()).status, 400, 'unknown types are acknowledged, not fatal');

      const list = await admin('GET', '/agents');
      const mine = list.json.agents.find((a: any) => a.id === enrolled.agentId);
      assert.deepEqual([mine.stream.connected, mine.stream.auth], [true, 'mtls']);

      // An admin rotation request reaches the open stream immediately.
      const rot = await admin('POST', `/agents/${enrolled.agentId}/rotate-certificate`);
      assert.deepEqual(rot.json, { ok: true, delivered: true });
      assert.equal((await s.next()).type, 'rotate');
      s.ws.close();
      await s.closed;
    });

    it('accepts API-key agents on the main port, and refuses a missing subprotocol', async () => {
      const url = base.replace('http', 'ws') + '/api/agent/stream';
      const s = await openStream(url, { headers: { 'x-agent-key': enrolled.apiKey } });
      assert.equal((await s.next()).auth, 'key');
      s.ws.close();
      await s.closed;
      await assert.rejects(
        new Promise((resolve, reject) => {
          const ws = new WebSocket(url, { headers: { 'x-agent-key': enrolled.apiKey } });
          ws.on('open', resolve);
          ws.on('unexpected-response', (_q, res) => reject(new Error(String(res.statusCode))));
          ws.on('error', reject);
        }),
        /400/,
      );
      await assert.rejects(openStream(url, { headers: { 'x-agent-key': 'hl_nope' } }), /401/);
    });
  });

  describe('renewal and rotation', () => {
    it('renews; the old certificate keeps working until the new one is used', async () => {
      const next = agentKeys();
      const r = await mtls('POST', '/api/agent/cert/renew', enrolled.certificate, keys.keyPem, { publicKey: next.spkiB64 });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const newFp = new crypto.X509Certificate(r.json.certificate).fingerprint256;
      let row = getDb().prepare('SELECT * FROM agents WHERE id = ?').get(enrolled.agentId);
      assert.equal(row.cert_fingerprint, newFp);
      assert.equal(row.rotate_requested_at, null, 'a renewal clears the rotation request');
      assert.ok(row.cert_fingerprint_prev);

      // Response lost? The old certificate still authenticates.
      assert.equal((await mtls('POST', '/api/agent/report', enrolled.certificate, keys.keyPem, reportPayload('enr-host-1'))).status, 200);
      // First use of the new certificate retires the old one.
      assert.equal((await mtls('POST', '/api/agent/report', r.json.certificate, next.keyPem, reportPayload('enr-host-1'))).status, 200);
      row = getDb().prepare('SELECT * FROM agents WHERE id = ?').get(enrolled.agentId);
      assert.equal(row.cert_fingerprint_prev, '');
      const old = await mtls('POST', '/api/agent/report', enrolled.certificate, keys.keyPem, reportPayload('enr-host-1'));
      assert.equal(old.status, 401);
      assert.equal(old.json.error, 'unknown_agent_certificate');
      enrolled.certificate = r.json.certificate;
      keys.keyPem = next.keyPem;
    });

    it('lets a key-only agent obtain its first certificate', async () => {
      const created = await admin('POST', '/agents', { hostId: 'legacy-host', hostName: 'legacy-host' });
      assert.equal(created.status, 200);
      const rot = await admin('POST', `/agents/${created.json.agentId}/rotate-certificate`);
      assert.equal(rot.status, 409, 'nothing to rotate before a certificate exists');
      const first = agentKeys();
      const r = await post('/api/agent/cert/renew', { publicKey: first.spkiB64 }, { 'x-agent-key': created.json.apiKey });
      assert.equal(r.status, 200);
      assert.ok(r.json.mtlsPort > 0);
      assert.equal((await mtls('POST', '/api/agent/report', r.json.certificate, first.keyPem, reportPayload('legacy-host'))).status, 200);
    });

    it('lets the API key alone renew a valid certificate only when an admin asked for it', async () => {
      const agent = (await admin('POST', '/agents', { hostId: 'leaky-host', hostName: 'leaky-host' })).json;
      const first = agentKeys();
      const issued = await post('/api/agent/cert/renew', { publicKey: first.spkiB64 }, { 'x-agent-key': agent.apiKey });
      assert.equal(issued.status, 200);

      const minted = await post('/api/agent/cert/renew', { publicKey: agentKeys().spkiB64 }, { 'x-agent-key': agent.apiKey });
      assert.equal(minted.status, 403, 'a leaked key cannot mint a second certificate');
      assert.equal(minted.json.error, 'mtls_required_for_renewal');

      assert.equal((await admin('POST', `/agents/${agent.agentId}/rotate-certificate`)).status, 200);
      const asked = await post('/api/agent/cert/renew', { publicKey: agentKeys().spkiB64 }, { 'x-agent-key': agent.apiKey });
      assert.equal(asked.status, 200, 'an admin-requested rotation may complete over the key');

      getDb().prepare('UPDATE agents SET cert_expires_at = ? WHERE id = ?').run(Date.now() - 1000, agent.agentId);
      const expired = await post('/api/agent/cert/renew', { publicKey: agentKeys().spkiB64 }, { 'x-agent-key': agent.apiKey });
      assert.equal(expired.status, 200, 'an agent whose certificate expired recovers with its key');
    });

    it('revokes certificates obtained with the API key when the key is rotated, but not enrolled ones', async () => {
      const agent = (await admin('POST', '/agents', { hostId: 'rot-host', hostName: 'rot-host' })).json;
      const k = agentKeys();
      const issued = await post('/api/agent/cert/renew', { publicKey: k.spkiB64 }, { 'x-agent-key': agent.apiKey });
      // Renewing over mTLS keeps the lineage: it still rests on the key.
      const k2 = agentKeys();
      const renewed = await mtls('POST', '/api/agent/cert/renew', issued.json.certificate, k.keyPem, { publicKey: k2.spkiB64 });
      assert.equal(renewed.status, 200);
      assert.equal(getDb().prepare('SELECT cert_origin FROM agents WHERE id = ?').get(agent.agentId).cert_origin, 'key');

      const rotated = await admin('POST', `/agents/${agent.agentId}/rotate-key`);
      assert.equal(rotated.json.certificateRevoked, true);
      assert.equal((await mtls('POST', '/api/agent/report', renewed.json.certificate, k2.keyPem, reportPayload('rot-host'))).status, 401);
      const fresh = await post('/api/agent/cert/renew', { publicKey: agentKeys().spkiB64 }, { 'x-agent-key': rotated.json.apiKey });
      assert.equal(fresh.status, 200, 'the agent gets a new certificate with its new key');

      assert.equal(getDb().prepare('SELECT cert_origin FROM agents WHERE id = ?').get(enrolled.agentId).cert_origin, 'enroll');
      const enrolledRotation = await admin('POST', `/agents/${enrolled.agentId}/rotate-key`);
      assert.equal(enrolledRotation.json.certificateRevoked, false);
      assert.equal((await mtls('POST', '/api/agent/report', enrolled.certificate, keys.keyPem, reportPayload('enr-host-1'))).status, 200);
      enrolled.apiKey = enrolledRotation.json.apiKey;
    });
  });

  describe('require mTLS and revocation', () => {
    it('refuses the API key once mTLS is required', async () => {
      const keyOnly = (await admin('POST', '/agents', { hostId: 'keyonly', hostName: 'keyonly' })).json;
      assert.equal((await admin('PUT', `/agents/${keyOnly.agentId}/require-mtls`, { required: true })).status, 409, 'no certificate yet');

      assert.equal((await admin('PUT', `/agents/${enrolled.agentId}/require-mtls`, { required: true })).status, 200);
      const viaKey = await post('/api/agent/report', reportPayload('enr-host-1'), { 'x-agent-key': enrolled.apiKey });
      assert.equal(viaKey.status, 403);
      assert.equal(viaKey.json.error, 'mtls_required');
      await assert.rejects(openStream(base.replace('http', 'ws') + '/api/agent/stream', { headers: { 'x-agent-key': enrolled.apiKey } }), /403/);
      assert.equal((await mtls('POST', '/api/agent/report', enrolled.certificate, keys.keyPem, reportPayload('enr-host-1'))).status, 200);
      assert.equal((await admin('PUT', `/agents/${enrolled.agentId}/require-mtls`, { required: false })).status, 200);
    });

    it('closes an open stream when the agent is deleted', async () => {
      const s = await openStream(`wss://127.0.0.1:${tlsPort}/api/agent/stream`, {
        ca: [enrolled.caCertificate], cert: enrolled.certificate, key: keys.keyPem, servername: 'nexora-core',
      } as WebSocket.ClientOptions);
      assert.equal((await s.next()).type, 'welcome');
      assert.equal((await admin('DELETE', `/agents/${enrolled.agentId}`)).status, 200);
      assert.equal(await s.closed, 4001);
      const after = await mtls('POST', '/api/agent/report', enrolled.certificate, keys.keyPem, reportPayload('enr-host-1'));
      assert.equal(after.status, 401, 'a deleted agent certificate is revoked');
      assert.equal((await mtls('GET', '/api/agent/whoami', enrolled.certificate, keys.keyPem)).status, 401, 'whoami tells diagnose the certificate is no longer accepted');
    });
  });
});
