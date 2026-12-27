import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-push-'));
const PASSWORD = 'Correct#Horse9Battery';
process.env.DATA_DIR = DATA_DIR;
process.env.ADMIN_INITIAL_PASSWORD = PASSWORD;
process.env.MOCK_MODE = 'false';
process.env.AGENT_TLS_ENABLED = 'false';

/** The browser's half of RFC 8291, to read what was sent. */
function decrypt(body: Buffer, browser: Browser): string {
  const hkdf = (secret: Buffer, salt: Buffer, info: Buffer | string, length: number) => Buffer.from(crypto.hkdfSync('sha256', secret, salt, info, length));
  const salt = body.subarray(0, 16);
  const sender = body.subarray(21, 21 + body[20]);
  const sealed = body.subarray(21 + body[20]);
  const shared = hkdf(browser.pair.computeSecret(sender), browser.auth, Buffer.concat([Buffer.from('WebPush: info\0'), browser.pair.getPublicKey(), sender]), 32);
  const open = crypto.createDecipheriv('aes-128-gcm', hkdf(shared, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(shared, salt, 'Content-Encoding: nonce\0', 12));
  open.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]);
  assert.equal(plain.at(-1), 2);
  return plain.subarray(0, -1).toString('utf8');
}

interface Browser {
  endpoint: string;
  pair: crypto.ECDH;
  auth: Buffer;
}
let count = 0;
function newBrowser(): Browser {
  const pair = crypto.createECDH('prime256v1');
  pair.generateKeys();
  return { endpoint: `https://push.example.com/send/${++count}`, pair, auth: crypto.randomBytes(16) };
}
const subscription = (b: Browser) => ({ endpoint: b.endpoint, keys: { p256dh: b.pair.getPublicKey().toString('base64url'), auth: b.auth.toString('base64url') } });

let base = '';
let server: http.Server;
let db: typeof import('../db/database');
let users: typeof import('../security/users');
let push: typeof import('../push/devices');
let web: typeof import('../push/webpush');
let outbound: typeof import('../security/outbound');

/** What the push service got, and what it answers. */
let sent: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = [];
let answer = 201;

type Jar = { cookie: string; csrf: string };
async function call(method: string, url: string, o: { jar?: Jar; body?: unknown } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/140', ...(o.jar && { cookie: o.jar.cookie, 'x-csrf-token': o.jar.csrf }) }, ...(o.body !== undefined && { body: JSON.stringify(o.body) }) });
  return { status: res.status, json: (await res.json().catch(() => null)) as any, cookies: res.headers.getSetCookie() };
}
async function signIn(username: string): Promise<Jar> {
  const { cookies, status } = await call('POST', '/api/auth/login', { body: { username, password: PASSWORD } });
  assert.equal(status, 200);
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
  return { cookie, csrf: /csrf[^=]*=([^;]+)/i.exec(cookie)?.[1] ?? '' };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

let admin: Jar;
let viewer: Jar;

before(async () => {
  db = await import('../db/database');
  users = await import('../security/users');
  push = await import('../push/devices');
  web = await import('../push/webpush');
  outbound = await import('../security/outbound');
  const { bootstrapSecurity } = await import('../security/boot');
  bootstrapSecurity();
  const { createApp } = await import('../app');
  const { TelemetryEngine } = await import('../telemetry/engine');
  const { MockMetricsProvider } = await import('../providers/mockMetricsProvider');
  const { MockNotificationsProvider } = await import('../providers/mockNotificationsProvider');
  db.getDb().prepare('UPDATE users SET must_change_password = 0').run();
  users.createUser({ username: 'vera', password: PASSWORD, role: 'VIEWER' });
  server = http.createServer(createApp({ metrics: new MockMetricsProvider(new TelemetryEngine()), notifications: new MockNotificationsProvider() })).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  push.sendWith(async (url, o = {}) => {
    sent.push({ url: url.href, headers: o.headers ?? {}, body: o.body! });
    return { status: answer, body: Buffer.from(answer >= 400 ? '<h1>No</h1> thanks' : '') };
  });
  admin = await signIn('admin');
  viewer = await signIn('vera');
});
beforeEach(() => {
  sent = [];
  answer = 201;
  db.getDb().prepare('DELETE FROM push_devices').run();
});
after(() => {
  server?.close();
  db.closeDb();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe('web push', () => {
  it('encrypts as in the example of RFC 8291', () => {
    const sender = crypto.createECDH('prime256v1');
    sender.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
    const target = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
    const body = web.encrypt(Buffer.from('When I grow up, I want to be a watermelon'), target, Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), sender);
    assert.equal(body.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  });

  it('signs each message for the service it goes to', () => {
    const pem = web.createSigningKey();
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(web.authorization('https://push.example.com/send/1', pem))!;
    const [head, claims, signature] = token.split('.');
    const { aud, exp, sub } = JSON.parse(Buffer.from(claims, 'base64url').toString());
    assert.equal(aud, 'https://push.example.com');
    assert.ok(exp > Date.now() / 1000 && exp < Date.now() / 1000 + 24 * 3600);
    assert.match(sub, /^https:/);
    const raw = Buffer.from(key, 'base64url');
    const publicKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
    assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  });

  it('knows real keys from made-up ones', () => {
    assert.ok(web.validKeys(subscription(newBrowser()).keys));
    assert.ok(!web.validKeys({ p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }));
    assert.ok(!web.validKeys({ p256dh: subscription(newBrowser()).keys.p256dh, auth: 'c2hvcnQ' }));
  });

  it('only goes to the internet', async () => {
    for (const host of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.20.0.1', '100.100.0.1', '169.254.169.254', '[::1]', '[fd00::1]', '[::ffff:192.168.1.1]', 'localhost']) {
      const outcome = await web.sendPush({ ...subscription(newBrowser()).keys, endpoint: `https://${host}/x` }, Buffer.from('x'), web.createSigningKey(), { ttlSeconds: 1, urgency: 'normal' });
      assert.equal(outcome.state, 'retry', host);
      assert.match((outcome as { why: string }).why, /not on the internet|does not send anything/, host);
    }
    assert.equal(outbound.refusal('192.168.1.1'), null);
  });
});

describe('devices', () => {
  const add = async (jar: Jar, browser = newBrowser(), wishes?: object) => {
    const { status, json } = await call('PUT', '/api/push', { jar, body: { ...subscription(browser), ...(wishes && { wishes }) } });
    assert.equal(status, 200, JSON.stringify(json));
    return { browser, device: json.device };
  };

  it('belong to who is signed in', async () => {
    assert.equal((await call('GET', '/api/push')).status, 401);
    const { device } = await add(viewer);
    assert.equal(device.label, 'Chrome on Android');
    assert.equal((await call('GET', '/api/push', { jar: viewer })).json.devices.length, 1);
    assert.deepEqual((await call('GET', '/api/push', { jar: admin })).json.devices, []);
    assert.equal((await call('DELETE', `/api/push/${device.id}`, { jar: admin })).status, 404);
    assert.equal((await call('POST', `/api/push/${device.id}/test`, { jar: admin })).status, 502);
    assert.equal((await call('DELETE', `/api/push/${device.id}`, { jar: viewer })).status, 200);
  });

  it('never tells the addresses or the key it signs with', async () => {
    const { browser } = await add(viewer);
    const text = JSON.stringify((await call('GET', '/api/push', { jar: viewer })).json);
    assert.ok(!text.includes(browser.endpoint) && !text.includes('PRIVATE'));
    const stored = db.getDb().prepare(`SELECT value FROM settings WHERE key = 'push.privateKey'`).get() as { value: string };
    assert.match(stored.value, /^sealed:/);
  });

  it('are refused when something is odd about them', async () => {
    const good = subscription(newBrowser());
    for (const body of [{}, { ...good, endpoint: 'http://push.example.com/x' }, { ...good, endpoint: 'https://user:pw@push.example.com/x' }, { ...good, keys: { ...good.keys, auth: 'x' } }, { ...good, more: 1 }]) {
      assert.equal((await call('PUT', '/api/push', { jar: viewer, body })).status, 400, JSON.stringify(body));
    }
  });

  it('go over to who uses the browser now, without the wishes of the one before', async () => {
    const { browser } = await add(viewer, newBrowser(), { minSeverity: 'info', approvals: false });
    const { device } = await add(admin, browser);
    assert.deepEqual(device.wishes, { minSeverity: 'warning', approvals: true });
    assert.deepEqual((await call('GET', '/api/push', { jar: viewer })).json.devices, []);
  });

  it('are ten at most', async () => {
    for (let i = 0; i < 12; i++) await add(viewer);
    assert.equal((await call('GET', '/api/push', { jar: viewer })).json.devices.length, 10);
  });

  it('get what they asked for, readable only by them', async () => {
    const all = await add(viewer, newBrowser(), { minSeverity: 'info', approvals: true });
    const few = await add(admin, newBrowser(), { minSeverity: 'critical', approvals: true });
    push.pushIncident({ id: 7, severity: 'warning' }, { title: 'Disk filling up', body: 'nas01: 91 %', severity: 'warning' });
    await settle();
    assert.deepEqual(sent.map((s) => s.url), [all.browser.endpoint]);
    const note = JSON.parse(decrypt(sent[0].body, all.browser));
    assert.deepEqual(note, { title: 'Disk filling up', body: 'nas01: 91 %', severity: 'warning', path: '/alerts/incidents/7', tag: 'incident-7', quiet: false });
    assert.equal(sent[0].headers.urgency, 'normal');
    assert.ok(sent[0].headers.topic.length <= 32);
    assert.throws(() => decrypt(sent[0].body, few.browser));

    sent = [];
    push.pushIncident({ id: 8, severity: 'critical' }, { title: 'x', body: 'y', severity: 'critical' });
    await settle();
    assert.equal(sent.length, 2);
    assert.equal(sent[0].headers.urgency, 'high');

    // Only who may approve hears of it
    sent = [];
    push.pushApproval({ title: 'Nightly waits for approval', body: '', path: '/runbooks/runs/1', tag: 'run-1' });
    await settle();
    assert.deepEqual(sent.map((s) => s.url), [few.browser.endpoint]);
  });

  it('fit into one message, whatever the language', () => {
    for (const letter of ['a', 'é', '日', '😀', '"']) {
      const json = push.payloadOf({ title: letter.repeat(500), body: letter.repeat(5_000), path: '/', tag: 't', severity: 'info' });
      assert.ok(json.length <= web.MAX_PAYLOAD, `${letter}: ${json.length}`);
      JSON.parse(json.toString());
    }
  });

  it('are forgotten when the browser unsubscribed, and say what went wrong otherwise', async () => {
    const { device } = await add(viewer);
    answer = 403;
    const refused = await call('POST', `/api/push/${device.id}/test`, { jar: viewer });
    assert.equal(refused.json.message, 'push.example.com answered 403: No thanks');
    assert.equal((await call('GET', '/api/push', { jar: viewer })).json.devices[0].error, 'push.example.com answered 403: No thanks');
    answer = 410;
    assert.equal((await call('POST', `/api/push/${device.id}/test`, { jar: viewer })).status, 502);
    assert.deepEqual((await call('GET', '/api/push', { jar: viewer })).json.devices, []);
  });

  it('get nothing any more once signed out or switched off', async () => {
    const phone = await signIn('vera');
    await add(phone);
    await add(viewer);
    assert.equal((await call('POST', '/api/auth/logout', { jar: phone })).status, 200);
    assert.equal(push.listDevices(users.getUserByUsername('vera')!.id).length, 1);

    const vera = users.getUserByUsername('vera')!.id;
    users.updateUser(vera, { disabled: true });
    push.pushIncident({ id: 9, severity: 'critical' }, { title: 'x', body: 'y', severity: 'critical' });
    await settle();
    assert.equal(sent.length, 0);
    users.updateUser(vera, { disabled: false });

    const { revokeAllSessionsForUser } = await import('../security/session');
    revokeAllSessionsForUser(vera);
    assert.deepEqual(push.listDevices(vera), []);
    viewer = await signIn('vera');
  });
});
