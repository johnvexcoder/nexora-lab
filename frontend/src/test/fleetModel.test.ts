import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  attentionFor,
  fleetSeries,
  fleetTotals,
  formatCapacity,
  formatRate,
  formatUptimeShort,
  needsAttention,
  toHostRows,
  toneFor,
  topBy,
} from '@/lib/fleetModel';
import type { ServerRuntime, ServerSpec } from '@/types';

function server(id: string, over: Partial<ServerRuntime> = {}, spec: Partial<ServerSpec> = {}): ServerRuntime {
  const s: ServerSpec = {
    id,
    serverId: `uuid-${id}`,
    hostname: `${id}.lab`,
    name: id,
    logo: '',
    os: 'Debian 12 (Bookworm)',
    description: '',
    role: 'server',
    capabilities: [],
    clusterId: null,
    ip: '10.0.0.1',
    location: '',
    cpuModel: '',
    cpuCores: 4,
    ramTotalGb: 16,
    diskTotalGb: 100,
    sensors: [],
    profile: {
      baseCpu: 0, cpuAmplitude: 0, cpuNoise: 0, baseRamGb: 0, ramDriftGb: 0, baseTemp: 0, tempVariance: 0,
      baseNetUpMbps: 0, baseNetDownMbps: 0, netBurstRate: 0, processes: 0, containers: 0, vms: 0, reliability: 1,
    },
    ...spec,
  } as ServerSpec;
  return {
    spec: s,
    status: 'online',
    reachability: 'accessible',
    health: 100,
    load: 0.5,
    uptimeSeconds: 3600,
    cpu: 20,
    ramUsedGb: 4,
    diskUsedGb: 40,
    tempC: 0,
    netUpMbps: 10,
    netDownMbps: 20,
    processes: 10,
    lastSeen: Date.now(),
    sensors: [],
    history: { cpu: [10, 20, 30], ram: [25, 25, 25], disk: [40, 40, 40], temp: [], netUp: [1, 2, 3], netDown: [4, 5, 6], load: [] },
    ...over,
  };
}

describe('fleetModel', () => {
  it('builds rows with distro, category and parent names', () => {
    const rows = toHostRows([
      server('pve0', {}, { role: 'hypervisor', os: 'Proxmox VE 8.2' }),
      server('vm1', {}, { parentId: 'pve0', name: 'Web VM', os: 'Ubuntu 24.04 LTS' }),
    ]);
    const vm = rows.find((r) => r.id === 'vm1')!;
    assert.equal(vm.distro.id, 'ubuntu');
    assert.equal(vm.category, 'vm');
    assert.equal(vm.parentName, 'pve0');
    assert.equal(vm.ramPct, 25);
    assert.equal(rows.find((r) => r.id === 'pve0')!.categoryLabel, 'Hypervisor');
  });

  it('applies warn/crit thresholds', () => {
    assert.equal(toneFor('cpu', 50), 'ok');
    assert.equal(toneFor('cpu', 85), 'warn');
    assert.equal(toneFor('cpu', 95), 'crit');
    assert.equal(toneFor('temp', null), 'ok');
  });

  it('flags hosts that need attention with readable reasons', () => {
    const [hot] = toHostRows([server('hot', { cpu: 96, diskUsedGb: 90 })]);
    const item = attentionFor(hot)!;
    assert.equal(item.severity, 'crit');
    assert.deepEqual(item.reasons, ['CPU 96%', 'Disk 90%']);
    const [calm] = toHostRows([server('calm')]);
    assert.equal(attentionFor(calm), null);
  });

  it('does not report stale metrics for offline hosts', () => {
    const [down] = toHostRows([server('down', { status: 'offline', cpu: 99 })]);
    assert.deepEqual(attentionFor(down)!.reasons, ['Offline']);
  });

  it('sorts attention critical first', () => {
    const rows = toHostRows([
      server('a', { status: 'degraded' }),
      server('b', { status: 'offline' }),
      server('c', { cpu: 85 }),
    ]);
    assert.deepEqual(needsAttention(rows).map((i) => i.row.id), ['b', 'a', 'c']);
  });

  it('aggregates totals without double counting guest traffic', () => {
    const rows = toHostRows([
      server('pve0', { netDownMbps: 100 }, { role: 'hypervisor' }),
      server('vm1', { netDownMbps: 60 }, { parentId: 'pve0' }),
      server('ct1', { status: 'offline' }, { parentId: 'pve0', role: 'lxc' }),
    ]);
    const t = fleetTotals(rows);
    assert.equal(t.hosts, 3);
    assert.equal(t.offline, 1);
    assert.equal(t.netDown, 100);
    assert.equal(t.vms, 1);
    assert.equal(t.lxc, 1);
    assert.equal(t.avgCpu, 20);
  });

  it('averages and sums history aligned on the latest sample', () => {
    const rows = toHostRows([
      server('a', { history: { cpu: [10, 20], ram: [], disk: [], temp: [], netUp: [], netDown: [1, 2], load: [] } }),
      server('b', { history: { cpu: [0, 30, 40], ram: [], disk: [], temp: [], netUp: [], netDown: [3, 4, 5], load: [] } }),
    ]);
    assert.deepEqual(fleetSeries(rows, 'cpu'), [0, 20, 30]);
    assert.deepEqual(fleetSeries(rows, 'netDown', 'sum'), [3, 5, 7]);
  });

  it('ranks top hosts and skips offline ones', () => {
    const rows = toHostRows([server('a', { cpu: 10 }), server('b', { cpu: 70 }), server('c', { cpu: 99, status: 'offline' })]);
    assert.deepEqual(topBy(rows, (r) => r.cpu, 2).map((r) => r.id), ['b', 'a']);
  });

  it('formats rates, capacity and uptime compactly', () => {
    assert.equal(formatRate(950), '950 Mb/s');
    assert.equal(formatRate(4705), '4.7 Gb/s');
    assert.equal(formatCapacity(512), '512 GB');
    assert.equal(formatCapacity(2048), '2.0 TB');
    assert.equal(formatUptimeShort(90061), '1d 1h');
    assert.equal(formatUptimeShort(3700), '1h 1m');
  });
});
