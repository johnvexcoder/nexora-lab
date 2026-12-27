import { hostsOf } from '../alerts/model';
import type { Board } from '../boards/model';
import { boardsOn, scopesOf, wallByCookie } from '../boards/walls';
import type { MetricKey } from '../metrics/catalog';
import type { MetricsProvider } from '../providers/types';
import type { MetricSnapshot, NetworkNode, ServerRuntime } from '../types';
import { guestScopeIncludes } from './middleware';

/**
 * How much of a host somebody gets to see who isn't signed in. Guests get what
 * is ticked on the Access page, screens get the hosts and columns on their
 * boards. Every place that hands out hosts asks here, so that they agree.
 */

export type Figure = 'containers' | 'vms' | 'cpu' | 'ram' | 'storage' | 'temp' | 'uptime' | 'ipAddresses' | 'notifications' | 'serviceStatus';

export interface View {
  may(figure: Figure): boolean;
  sees(server: ServerRuntime): boolean;
}

const EVERYTHING: View = { may: () => true, sees: () => true };
// By what it runs on, too: a VM that Proxmox lists or that does a job of its own has another role
const isVirtual = (s: ServerRuntime) => s.spec.role === 'vm' || s.spec.role === 'lxc' || Boolean(s.spec.parentId);

const guest = (): View => {
  const status = guestScopeIncludes('serverStatus');
  const vms = guestScopeIncludes('vms');
  return { may: guestScopeIncludes, sees: (s) => status && (vms || !isVirtual(s)) };
};

/** The hosts on some boards by their keys; null for all of them. */
function hostsOn(boards: Board[]): Set<string> | null {
  const keys = new Set<string>();
  for (const w of boards.flatMap((b) => b.widgets)) {
    switch (w.type) {
      case 'stat':
      case 'gauge':
      case 'chart':
      case 'table':
      case 'top':
      case 'uptime':
        if (w.type === 'stat' && w.options.show === 'incidents') break;
        if (w.options.hosts.length === 0) return null;
        for (const h of w.options.hosts) keys.add(h);
        break;
      case 'topology':
        return null;
      case 'host':
      case 'alerts':
        if (w.options.host) keys.add(w.options.host);
        break;
      case 'container':
        keys.add(w.options.container.split('/')[0]);
        break;
      case 'links':
        for (const l of w.options.links) if (l.watch) keys.add(l.watch.slice(l.watch.indexOf(':') + 1).split('/')[0]);
        break;
    }
  }
  return keys;
}

function screen(boards: Board[], provider: MetricsProvider): View {
  const scopes = scopesOf(boards);
  const wanted = hostsOn(boards);
  // Boards may name a host by either of its ids
  const ids = wanted && new Set(hostsOf(provider).filter((h) => wanted.has(h.key) || wanted.has(h.id)).map((h) => h.id));
  const addresses = scopes.has('network') || boards.some((b) => b.widgets.some((w) => w.type === 'table' && w.options.columns.includes('ip')));
  return {
    may: (f) => (f === 'containers' ? scopes.has('containers') : f === 'ipAddresses' ? addresses : f !== 'notifications' && f !== 'serviceStatus'),
    sees: (s) => ids === null || ids.has(s.spec.id),
  };
}

export function viewOf(who: { signedIn: boolean; cookie: string | undefined }, provider: MetricsProvider): View {
  if (who.signedIn) return EVERYTHING;
  const wall = wallByCookie(who.cookie);
  return wall ? screen(boardsOn(wall, provider), provider) : guest();
}

const FIGURE_OF: Partial<Record<MetricKey, Figure>> = { cpu: 'cpu', load: 'cpu', ram: 'ram', disk: 'storage', temp: 'temp' };
export const mayMeasure = (view: View, metric: MetricKey): boolean => FIGURE_OF[metric] === undefined || view.may(FIGURE_OF[metric]);

/** A host with what is not shown taken out. */
export function show(s: ServerRuntime, view: View): ServerRuntime {
  if (view === EVERYTHING) return s;
  const only = <T>(figure: Figure, value: T, otherwise: T): T => (view.may(figure) ? value : otherwise);
  const p = s.spec.profile;
  return {
    ...s,
    spec: {
      ...s.spec,
      ip: only('ipAddresses', s.spec.ip, ''),
      sensors: only('temp', s.spec.sensors, []),
      profile: {
        ...p,
        baseCpu: only('cpu', p.baseCpu, 0), baseRamGb: only('ram', p.baseRamGb, 0), baseTemp: only('temp', p.baseTemp, 0),
        containers: only('containers', p.containers, 0), vms: only('vms', p.vms, 0),
      },
    },
    cpu: only('cpu', s.cpu, 0),
    load: only('cpu', s.load, 0),
    ramUsedGb: only('ram', s.ramUsedGb, 0),
    diskUsedGb: only('storage', s.diskUsedGb, 0),
    tempC: only('temp', s.tempC, 0),
    uptimeSeconds: only('uptime', s.uptimeSeconds, 0),
    sensors: only('temp', s.sensors, []),
    history: { ...s.history, cpu: only('cpu', s.history.cpu, []), load: only('cpu', s.history.load, []), ram: only('ram', s.history.ram, []), disk: only('storage', s.history.disk, []), temp: only('temp', s.history.temp, []) },
    containers: only('containers', s.containers, undefined),
    tags: only('serviceStatus', s.tags, undefined),
  };
}

const CONTAINER = new Set<NetworkNode['type']>(['container', 'docker', 'podman', 'kubernetes']);
const GUEST = new Set<NetworkNode['type']>(['vm', 'lxc']);

type Network = ReturnType<MetricsProvider['getNetwork']>;

/** The same for the map. */
export function showNetwork(graph: Network, view: View, servers: ServerRuntime[]): Network {
  if (view === EVERYTHING) return graph;
  // With a host goes all that is drawn under it
  const hidden = new Set(servers.filter((s) => !view.sees(s)).map((s) => s.spec.id));
  for (let before = -1; before !== hidden.size; ) {
    before = hidden.size;
    for (const n of graph.nodes) if (n.parentId && hidden.has(n.parentId)) hidden.add(n.id);
  }
  const nodes = graph.nodes
    .filter((n) => !hidden.has(n.id) && (view.may('containers') || !CONTAINER.has(n.type)) && (view.may('vms') || !GUEST.has(n.type)))
    .map((n) => ({
      ...n, ip: view.may('ipAddresses') ? n.ip : undefined, tempC: view.may('temp') ? n.tempC : undefined, cpuPercent: view.may('cpu') ? n.cpuPercent : undefined,
      childCount: view.may('containers') && view.may('vms') ? n.childCount : undefined,
    }));
  const left = new Set(nodes.map((n) => n.id));
  return { nodes, links: graph.links.filter((l) => left.has(l.source) && left.has(l.target)) };
}

/** The same for one moment of the live feed. */
export function showSnapshot(m: MetricSnapshot, view: View): MetricSnapshot {
  if (view === EVERYTHING) return m;
  const only = <T>(figure: Figure, value: T, otherwise: T): T => (view.may(figure) ? value : otherwise);
  return {
    ...m, cpu: only('cpu', m.cpu, 0), load: only('cpu', m.load, 0), ramUsedGb: only('ram', m.ramUsedGb, 0), diskUsedGb: only('storage', m.diskUsedGb, 0),
    tempC: only('temp', m.tempC, 0), uptimeSeconds: only('uptime', m.uptimeSeconds, 0), sensors: only('temp', m.sensors, []),
  };
}
