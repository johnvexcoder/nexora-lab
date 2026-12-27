/**
 * Workloads: VMs and LXC guests (from the host inventory) plus containers
 * (from Docker providers), flattened into one list with their host.
 */
import { distroLabel, type Distro } from '@/lib/distro';
import type { HostRow } from '@/lib/fleetModel';
import { containerLogsPath } from '@/lib/logs';

export type WorkloadKind = 'vm' | 'lxc' | 'container';

export interface DockerProfileLike {
  hostName: string;
  hostIp: string;
  containers: Array<{ id: string; name: string; running: boolean; image: string; ports?: string[] }>;
}

export interface WorkloadRow {
  key: string;
  name: string;
  kind: WorkloadKind;
  running: boolean;
  /** Host this workload runs on, when known. */
  hostId: string | null;
  hostName: string;
  /** The guest's own id, as a host; null for containers. */
  guestId: string | null;
  /** OS label for guests, image for containers. */
  detail: string;
  distro: Distro | null;
  /** Where a click leads: a guest's page, a container's logs. */
  href: string;
  cpu: number | null;
  ramPct: number | null;
  address: string | null;
  uptimeSeconds: number | null;
}

export const KIND_LABEL: Record<WorkloadKind, string> = { vm: 'VM', lxc: 'LXC', container: 'Container' };

function hostFor(profile: DockerProfileLike, rows: HostRow[]): HostRow | undefined {
  const name = profile.hostName.toLowerCase();
  return (
    rows.find((r) => profile.hostIp && r.ip === profile.hostIp) ??
    rows.find((r) => r.hostname.toLowerCase() === name || r.name.toLowerCase() === name || r.hostname.toLowerCase().startsWith(`${name}.`))
  );
}

export function buildWorkloads(rows: HostRow[], profiles: DockerProfileLike[]): WorkloadRow[] {
  const guests: WorkloadRow[] = rows
    .filter((r) => r.isVirtual)
    .map((r) => {
      const up = r.status !== 'offline';
      return {
        key: `guest:${r.id}`,
        name: r.name,
        kind: r.category === 'lxc' ? 'lxc' : 'vm',
        running: up,
        hostId: r.parentId,
        hostName: r.parentName ?? '—',
        guestId: r.id,
        detail: distroLabel(r.distro),
        distro: r.distro,
        href: `/servers/${encodeURIComponent(r.id)}`,
        cpu: up ? r.cpu : null,
        ramPct: up ? r.ramPct : null,
        address: r.ip || null,
        uptimeSeconds: up ? r.uptimeSeconds : null,
      };
    });

  const containers: WorkloadRow[] = profiles.flatMap((p) => {
    const host = hostFor(p, rows);
    return p.containers.map((c) => ({
      key: `ctr:${host?.id ?? p.hostName}:${c.id}`,
      name: c.name,
      kind: 'container' as const,
      running: c.running,
      hostId: host?.id ?? null,
      hostName: host?.name ?? p.hostName,
      guestId: null,
      detail: c.image,
      distro: null,
      href: containerLogsPath(host?.hostname || p.hostName, c.name),
      cpu: null,
      ramPct: null,
      address: c.ports?.length ? c.ports.join(', ') : null,
      uptimeSeconds: null,
    }));
  });

  return [...guests, ...containers];
}

export interface WorkloadCounts {
  vm: { running: number; total: number };
  lxc: { running: number; total: number };
  container: { running: number; total: number };
}

export function countWorkloads(rows: WorkloadRow[]): WorkloadCounts {
  const out: WorkloadCounts = { vm: { running: 0, total: 0 }, lxc: { running: 0, total: 0 }, container: { running: 0, total: 0 } };
  for (const r of rows) {
    out[r.kind].total += 1;
    if (r.running) out[r.kind].running += 1;
  }
  return out;
}
