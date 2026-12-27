/** Which agent belongs to which node or guest, and what a host may do to the dashboard. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerRuntime } from '../types';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-places-'));
let db: typeof import('../db/database');
let identity: typeof import('../providers/identity');
let places: typeof import('../providers/places');
let hosts: typeof import('../operate/hosts');

before(async () => {
  Object.assign(process.env, { DATA_DIR, MOCK_MODE: 'false', PROXMOX_URL: '', NODE_ENV: 'test', SECRET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef' });
  db = await import('../db/database');
  identity = await import('../providers/identity');
  places = await import('../providers/places');
  hosts = await import('../operate/hosts');
  db.getDb();
});
after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const agent = (id: string, more: Record<string, unknown> = {}) => {
  const row = { id, host_id: `h-${id}`, host_name: id, api_key_prefix: 'hl_x', api_key_hash: id, status: 'online', ip: '', vm_id: '', host_type: 'vm', containers_json: '[]', last_report_at: Date.now(), created_at: 1, updated_at: 1, ...more };
  db.getDb().prepare(`INSERT INTO agents (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
};

const template = (): ServerRuntime => identity.buildAgentRuntime({ id: 'x', host_id: 'x', host_name: 'x', containers_json: '[]', tags_json: '{}', plugins_json: '[]' } as never, false);
const server = (id: string, role: 'hypervisor' | 'vm', ip: string): ServerRuntime => {
  const s = template();
  return { ...s, agentHostId: undefined, spec: { ...s.spec, id, name: id, hostname: id, role, ip } };
};
const guests = new Map([['100', { vmid: '100', name: 'vault', running: true, nodeId: 'pve' }], ['200', { vmid: '200', name: 'web', running: true, nodeId: 'pve' }]]);

/** Who stands behind the node and both guests, and who is shown on their own. */
const look = () => {
  const servers = [server('pve', 'hypervisor', '192.168.1.2'), server('pve-g100', 'vm', ''), server('pve-g200', 'vm', '')];
  const r = identity.reconcileServers(servers, guests);
  return { ...Object.fromEntries(servers.map((s) => [s.spec.id, s.agentHostId])), alone: r.servers.map((s) => s.agentHostId) };
};

describe('an agent and its host', () => {
  it('stay together, whatever another agent says', () => {
    agent('zoe', { vm_id: '100' });
    agent('web', { vm_id: '200' });
    agent('node', { ip: '192.168.1.2', host_type: 'bare-metal' });
    const right = { pve: 'h-node', 'pve-g100': 'h-zoe', 'pve-g200': 'h-web', alone: [] };
    assert.deepEqual(look(), right);

    // It comes first by name, and says it is the guest and then the node
    agent('aaa', { vm_id: '100' });
    assert.deepEqual(look(), { ...right, alone: ['h-aaa'] });
    assert.deepEqual([...places.refusedPlaces], [['aaa', { name: 'vault', heldBy: 'zoe' }]]);
    db.getDb().prepare("UPDATE agents SET vm_id = '', ip = '192.168.1.2', host_type = 'bare-metal' WHERE id = 'aaa'").run();
    assert.deepEqual(look(), { ...right, alone: ['h-aaa'] });
    assert.deepEqual([...places.refusedPlaces], [['aaa', { name: 'pve', heldBy: 'node' }]]);
  });

  it('part once the agent is removed', () => {
    db.getDb().prepare("DELETE FROM agents WHERE id = 'node'").run();
    assert.deepEqual([look(), places.refusedPlaces.size], [{ pve: 'h-aaa', 'pve-g100': 'h-zoe', 'pve-g200': 'h-web', alone: [] }, 0]);
  });

  it('both show when two hosts have the same name', () => {
    db.getDb().prepare('DELETE FROM agents').run();
    const containers_json = JSON.stringify([{ id: 'a', name: 'web', running: true, image: 'nginx' }]);
    agent('one', { host_name: 'docker', containers_json, created_at: 1 });
    agent('two', { host_name: 'docker', containers_json, created_at: 2 });
    const { servers } = identity.reconcileServers([], new Map());
    assert.deepEqual(servers.map((s) => [s.spec.id, s.agentHostId]), [['docker-docker', 'h-one'], ['docker-docker-h-two', 'h-two']]);
  });
});

describe('the patterns of a host', () => {
  it('mean what they mean to the agent', () => {
    const cases: Array<[pattern: string, name: string, match: boolean]> = [
      ['*', 'web', true], ['*', 'a/b', false], ['web*', 'web-1', true], ['web*', 'my-web', false], ['*web*', 'my-web-1', true], ['a*b*c', 'aXbYc', true], ['a*b*c', 'aXbY', false],
      ['w?b', 'web', true], ['w?b', 'w/b', false], ['?', '', false], ['', '', true], ['**', 'x', true],
      ['[a-c]1', 'b1', true], ['[a-c]1', 'd1', false], ['[^a-c]1', 'd1', true], ['[^a-c]1', 'a1', false], ['[abc', 'a', false], ['[]a]', 'a', false], ['[\\]]', ']', true],
      ['\\*', '*', true], ['\\*', 'x', false], ['x\\', 'x', false], ['a.c', 'abc', false], ['(a)+$', '(a)+$', true], ['*.service', 'nginx.service', true],
    ];
    for (const [pattern, name, match] of cases) assert.equal(hosts.matches(pattern, name), match, `${pattern} ~ ${name}`);
  });

  it('take no time, however many stars they have', () => {
    const started = Date.now();
    for (let i = 0; i < 100; i++) assert.equal(hosts.matches(`${'*a'.repeat(100)}b`, 'a'.repeat(255)), false);
    assert.ok(Date.now() - started < 1_000, `${Date.now() - started} ms`);
  });
});
