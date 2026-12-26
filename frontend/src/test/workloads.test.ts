import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkloads, countWorkloads } from '@/lib/workloads';
import { toHostRows } from '@/lib/fleetModel';
import type { ServerRuntime, ServerSpec } from '@/types';

function server(id: string, spec: Partial<ServerSpec> = {}, status: ServerRuntime['status'] = 'online'): ServerRuntime {
  return {
    spec: {
      id, serverId: id, hostname: `${id}.lab`, name: id, logo: '', os: 'Debian 12', description: '', role: 'server',
      capabilities: [], clusterId: null, ip: '', location: '', cpuModel: '', cpuCores: 2, ramTotalGb: 8, diskTotalGb: 50, sensors: [],
      profile: { baseCpu: 0, cpuAmplitude: 0, cpuNoise: 0, baseRamGb: 0, ramDriftGb: 0, baseTemp: 0, tempVariance: 0, baseNetUpMbps: 0, baseNetDownMbps: 0, netBurstRate: 0, processes: 0, containers: 0, vms: 0, reliability: 1 },
      ...spec,
    } as ServerSpec,
    status, reachability: 'accessible', health: 100, load: 0, uptimeSeconds: 100, cpu: 10, ramUsedGb: 2, diskUsedGb: 10, tempC: 0,
    netUpMbps: 0, netDownMbps: 0, processes: 0, lastSeen: 0, sensors: [],
    history: { cpu: [], ram: [], disk: [], temp: [], netUp: [], netDown: [], load: [] },
  };
}

describe('workloads', () => {
  const rows = toHostRows([
    server('pve0', { role: 'hypervisor' }),
    server('vm1', { parentId: 'pve0', os: 'Ubuntu 24.04 LTS', ip: '10.0.0.5' }),
    server('ct1', { parentId: 'pve0', role: 'lxc', os: 'Alpine Linux 3.20' }, 'offline'),
    server('docker01', { parentId: 'pve0', role: 'docker', ip: '10.0.0.30' }),
  ]);
  const profiles = [
    { hostName: 'docker01', hostIp: '10.0.0.30', containers: [{ id: 'a', name: 'web', running: true, image: 'nginx:1.27', ports: ['80:80/tcp'] }, { id: 'b', name: 'job', running: false, image: 'busybox' }] },
    { hostName: 'elsewhere', hostIp: '10.9.9.9', containers: [{ id: 'c', name: 'orphan', running: true, image: 'redis' }] },
  ];
  const list = buildWorkloads(rows, profiles);

  it('lists guests as VMs and LXC with their host and OS', () => {
    const vm = list.find((w) => w.name === 'vm1')!;
    assert.equal(vm.kind, 'vm');
    assert.equal(vm.hostName, 'pve0');
    assert.equal(vm.detail, 'Ubuntu 24.04 LTS');
    assert.equal(vm.href, '/servers/vm1');
    const ct = list.find((w) => w.name === 'ct1')!;
    assert.equal(ct.kind, 'lxc');
    assert.equal(ct.running, false);
    assert.equal(ct.cpu, null);
  });

  it('attaches containers to the matching host, falling back to the provider name', () => {
    const web = list.find((w) => w.name === 'web')!;
    assert.equal(web.hostId, 'docker01');
    assert.equal(web.address, '80:80/tcp');
    const orphan = list.find((w) => w.name === 'orphan')!;
    assert.equal(orphan.hostId, null);
    assert.equal(orphan.hostName, 'elsewhere');
  });

  it('does not list bare-metal hosts as workloads', () => {
    assert.equal(list.some((w) => w.name === 'pve0'), false);
  });

  it('counts running and total per kind', () => {
    const c = countWorkloads(list);
    assert.deepEqual(c.vm, { running: 2, total: 2 });
    assert.deepEqual(c.lxc, { running: 0, total: 1 });
    assert.deepEqual(c.container, { running: 2, total: 3 });
  });
});
