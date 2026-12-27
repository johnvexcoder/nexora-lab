import type { TelemetryEngine } from '../telemetry/engine';
import type { ServerRuntime } from '../types';
import type { OperatorResult } from './channel';
import type { Container, Description, OperatorState } from './hosts';

/**
 * Operators for the demo. They answer like real ones, and what they do shows:
 * a stopped container is stopped for the charts and the alerts too. Nothing
 * outside this process is touched.
 */

let engine: TelemetryEngine | null = null;

export function useEngine(e: TelemetryEngine): void {
  engine = e;
}

/* ── What each host allows ──────────────────────────────────────────── */

const ANY = ['*'];
const VERSION = 'demo';
const DOCKER = { containers: ANY, services: ['*', '!ssh'], updates: ANY, power: ANY, maintenance: ANY, terminal: ANY, 'container-terminal': ANY };
const HYPERVISOR = { guests: ANY, services: ANY, updates: ANY, power: ANY, maintenance: ANY };

const OPERATORS: Record<string, Partial<Description> & { allow: Description['allow'] }> = {
  pve0: { allow: HYPERVISOR, packages: 'apt', proxmox: true, pools: [{ name: 'rpool', health: 'ONLINE' }] },
  pve1: { allow: HYPERVISOR, packages: 'apt', proxmox: true, pools: [{ name: 'rpool', health: 'ONLINE' }] },
  pve2: { allow: HYPERVISOR, packages: 'apt', proxmox: true, pools: [{ name: 'rpool', health: 'ONLINE' }, { name: 'tank', health: 'ONLINE' }] },
  docker01: { allow: { ...DOCKER, scripts: ANY }, packages: 'apt', docker: true, scripts: ['dump-databases', 'renew-certificates'] },
  docker02: { allow: DOCKER, packages: 'apt', docker: true },
  docker03: { allow: { ...DOCKER, containers: ['*', '!vaultwarden'] }, packages: 'apt', docker: true },
  'dev-fedora01': { allow: { services: ANY, updates: ANY, power: ANY, terminal: ANY }, packages: 'dnf' },
  'util-debian01': { allow: { services: ANY, updates: ANY, power: ANY, maintenance: ANY, terminal: ANY }, packages: 'apt' },
  'rocky-db01': { allow: { services: ['postgresql', 'pgbouncer'], updates: ANY }, packages: 'dnf' },
  pihole: { allow: { services: ANY, updates: ANY }, packages: 'apk', init: 'openrc' },
  'arch-build': { allow: { updates: ANY, services: ANY }, packages: 'pacman' },
  nas01: { allow: { maintenance: ANY, services: ANY }, pools: [{ name: 'boot-pool', health: 'ONLINE' }, { name: 'media', health: 'ONLINE' }] },
};
/** An agent, but nothing is allowed: shows what the dashboard says then. */
const QUIET = new Set(['backup01']);

export function operatorOf(server: ServerRuntime): { state: OperatorState; description: Description | null } {
  const o = OPERATORS[server.spec.id];
  if (!o) return { state: QUIET.has(server.spec.id) ? 'off' : 'agentless', description: null };
  return {
    state: server.status === 'offline' ? 'offline' : 'ready',
    description: { version: VERSION, terminalUser: o.allow.terminal ? 'admin' : '', init: 'systemd', packages: '', docker: false, proxmox: false, pools: [], scripts: [], ...o },
  };
}

/* ── Services ───────────────────────────────────────────────────────── */

export interface Service {
  name: string;
  description: string;
  state: 'running' | 'exited' | 'failed' | 'stopped';
}

const BASE: Array<[string, string]> = [
  ['cron', 'Regular background program processing daemon'],
  ['nexora-agent', 'Nexora Agent'],
  ['rsyslog', 'System Logging Service'],
  ['ssh', 'OpenBSD Secure Shell server'],
  ['systemd-timesyncd', 'Network Time Synchronization'],
  ['unattended-upgrades', 'Unattended Upgrades Shutdown'],
];
const EXTRA: Record<string, Array<[string, string]>> = {
  pve0: [['pve-cluster', 'The Proxmox VE cluster filesystem'], ['pvedaemon', 'PVE API Daemon'], ['pveproxy', 'PVE API Proxy Server'], ['corosync', 'Corosync Cluster Engine']],
  docker01: [['docker', 'Docker Application Container Engine'], ['containerd', 'containerd container runtime']],
  'dev-fedora01': [['gitlab-runner', 'GitLab Runner'], ['firewalld', 'firewalld - dynamic firewall daemon']],
  'util-debian01': [['nginx', 'A high performance web server and a reverse proxy server'], ['fail2ban', 'Fail2Ban Service'], ['smartmontools', 'Self Monitoring and Reporting Technology (SMART) Daemon']],
  'rocky-db01': [['postgresql', 'PostgreSQL database server'], ['pgbouncer', 'A lightweight connection pooler for PostgreSQL']],
  pihole: [['pihole-FTL', 'Pi-hole FTL'], ['lighttpd', 'Lighttpd Web Server']],
  nas01: [['smbd', 'Samba SMB Daemon'], ['nfs-server', 'NFS server and services'], ['smartd', 'Self Monitoring and Reporting Technology (SMART) Daemon']],
};
Object.assign(EXTRA, { pve1: EXTRA.pve0, pve2: EXTRA.pve0, docker02: EXTRA.docker01, docker03: EXTRA.docker01 });
const states = new Map<string, Service['state']>([['util-debian01/smartmontools', 'failed']]);

export function services(host: string): Service[] {
  const own = host === 'rocky-db01' ? [] : BASE;
  return [...own, ...(EXTRA[host] ?? [])]
    .map(([name, description]) => ({ name, description, state: states.get(`${host}/${name}`) ?? 'running' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ── Updates ────────────────────────────────────────────────────────── */

type Pkg = { name: string; from: string; to: string; security?: boolean; severity?: 'critical' | 'important' | 'moderate' | 'low' };
const APT: Pkg[] = [
  { name: 'libssl3', from: '3.0.15-1~deb12u1', to: '3.0.17-1~deb12u2', security: true },
  { name: 'openssl', from: '3.0.15-1~deb12u1', to: '3.0.17-1~deb12u2', security: true },
  { name: 'libxml2', from: '2.9.14+dfsg-1.3', to: '2.9.14+dfsg-1.3~deb12u2', security: true },
  { name: 'linux-image-amd64', from: '6.1.128-1', to: '6.1.140-1', security: true },
  { name: 'sudo', from: '1.9.13p3-1+deb12u1', to: '1.9.13p3-1+deb12u2', security: true },
  { name: 'base-files', from: '12.4+deb12u9', to: '12.4+deb12u11' },
  { name: 'tzdata', from: '2024b-0', to: '2025b-0' },
  { name: 'curl', from: '7.88.1-10+deb12u8', to: '7.88.1-10+deb12u12' },
  { name: 'docker-ce', from: '27.5.1-1', to: '28.3.3-1' },
  { name: 'containerd.io', from: '1.7.25-1', to: '1.7.27-1' },
];
const PENDING: Record<string, { packages: Pkg[]; restart?: boolean }> = {
  docker01: { packages: APT },
  docker02: { packages: APT.slice(0, 3).concat(APT.slice(6)) },
  docker03: { packages: APT.slice(0, 9) },
  'util-debian01': { packages: APT.slice(0, 8), restart: true },
  pve0: { packages: [{ name: 'proxmox-kernel-6.8', from: '6.8.12-8', to: '6.8.12-11' }, { name: 'pve-manager', from: '8.3.3', to: '8.4.1' }, { name: 'qemu-server', from: '8.3.8', to: '8.3.12' }, ...APT.slice(0, 2)] },
  pve1: { packages: [{ name: 'proxmox-kernel-6.8', from: '6.8.12-8', to: '6.8.12-11' }, { name: 'pve-manager', from: '8.3.3', to: '8.4.1' }] },
  pve2: { packages: [] },
  'rocky-db01': {
    packages: [
      { name: 'kernel', from: '5.14.0-427.13.1.el9_4', to: '5.14.0-427.40.1.el9_4', security: true, severity: 'important' },
      { name: 'openssh-server', from: '8.7p1-38.el9', to: '8.7p1-38.el9_4.4', security: true, severity: 'critical' },
      { name: 'glibc', from: '2.34-100.el9', to: '2.34-100.el9_4.4', security: true, severity: 'moderate' },
      { name: 'postgresql-server', from: '13.14-1.el9_3', to: '13.20-1.el9_4' },
    ],
  },
  'dev-fedora01': {
    packages: [
      { name: 'git-core', from: '2.45.1-1.fc40', to: '2.49.1-1.fc40', security: true, severity: 'important' },
      { name: 'golang', from: '1.22.3-1.fc40', to: '1.22.12-3.fc40', security: true, severity: 'moderate' },
      { name: 'gitlab-runner', from: '17.0.0-1', to: '17.11.2-1' },
      { name: 'podman', from: '5.0.3-1.fc40', to: '5.4.2-1.fc40' },
    ],
  },
  pihole: { packages: [{ name: 'busybox', from: '1.36.1-r28', to: '1.36.1-r31' }, { name: 'musl', from: '1.2.5-r0', to: '1.2.5-r3' }] },
  'arch-build': { packages: ['linux 6.9.3.arch1-1 6.12.8.arch1-1', 'pacman 6.1.0-3 7.0.0-1', 'gcc 14.1.1-1 14.2.1-3', 'openssl 3.3.0-1 3.4.1-1'].map((l) => l.split(' ')).map(([name, from, to]) => ({ name, from, to })), restart: true },
};

export const updateHosts = Object.keys(PENDING);

export function updates(host: string) {
  const p = PENDING[host] ?? { packages: [] };
  const manager = OPERATORS[host]?.packages ?? '';
  return { manager, packages: p.packages, tellsSecurity: manager === 'apt' || manager === 'dnf', restart: p.restart ?? false };
}

/* ── Doing things ───────────────────────────────────────────────────── */

export interface Sink {
  output(text: string): void;
  done(result: OperatorResult): void;
}

type Script = Array<[seconds: number, line: string | (() => void)]>;

const container = (host: string, name: string) => (engine?.servers.get(host)?.containers as Container[] | undefined)?.find((c) => c.name === name);
const stack = (host: string, project: string) => ((engine?.servers.get(host)?.containers ?? []) as Container[]).filter((c) => c.composeProject === project);

function switchContainer(host: string, name: string, on: boolean): void {
  const c = container(host, name);
  if (!c) return;
  c.running = on;
  if (on && c.health) c.health = 'healthy';
}

/** Everything but the simulated look on the world: how long it takes and what it prints. */
function play(host: string, action: string, a: Record<string, unknown>): { script: Script; message: string; data?: unknown; failed?: boolean } {
  const [kind, verb] = action.split('.');
  const name = String(a.name ?? a.stack ?? '');
  const ed = verb === 'stop' ? 'stopped' : `${verb}ed`;
  switch (kind) {
    case 'container': {
      if (!container(host, name)) return { script: [], message: `There is no container "${name}" on this host.`, failed: true };
      const down: Script = verb === 'start' ? [] : [[1.2, `stop ${name}`], [0, () => switchContainer(host, name, false)]];
      const up: Script = verb === 'stop' ? [] : [[3, `start ${name}`], [0, () => switchContainer(host, name, true)]];
      return { script: [...down, ...up, [0.4, '']], message: `${name} ${ed}` };
    }
    case 'stack': {
      const members = stack(host, name);
      if (members.length === 0) return { script: [], message: `There is no stack "${name}" on this host.`, failed: true };
      const down: Script = verb === 'start' ? [] : members.filter((c) => c.running).reverse().flatMap((c): Script => [[0.8, `stop ${c.name}`], [0, () => switchContainer(host, c.name, false)]]);
      const up: Script = verb === 'stop' ? [] : members.flatMap((c): Script => [[1, `start ${c.name}`], [0, () => switchContainer(host, c.name, true)]]);
      return { script: [...down, ...up], message: `${name} ${ed} (${members.length} containers)` };
    }
    case 'service':
      if (!services(host).some((s) => s.name === name)) return { script: [[0.3, `Failed to ${verb} ${name}.service: Unit ${name}.service not found.`]], message: 'systemctl: exit status 5', failed: true };
      return {
        script: [[1.5, () => void (verb !== 'reload' && states.set(`${host}/${name}`, verb === 'stop' ? 'stopped' : 'running'))], [0.2, `● ${name}.service\n     Active: ${verb === 'stop' ? 'inactive (dead)' : 'active (running)'}`]],
        message: `${name} ${ed}`,
      };
    case 'updates': {
      const list = updates(host);
      if (verb === 'check') {
        const security = list.packages.filter((p) => p.security).length;
        return {
          script: a.refresh === false ? [[0.6, '']] : [[0.8, `Reading the package lists of ${list.manager}...`], [1.6, 'Done']],
          message: list.packages.length === 0 ? 'Everything is up to date' : `${list.packages.length} updates${security > 0 ? `, ${security} of them for security` : ''}`,
          data: list,
        };
      }
      const wanted = list.packages.filter((p) => a.security !== true || p.security);
      if (a.security === true && !list.tellsSecurity) return { script: [], message: `${list.manager} doesn't say which updates are for security; install all of them instead.`, failed: true };
      return {
        script: [
          [0.8, `${wanted.length} packages to upgrade`],
          ...wanted.map((p): Script[number] => [0.7, `Setting up ${p.name} (${p.to}) ...`]),
          [0.5, () => {
            const kernel = wanted.some((p) => /linux|kernel/.test(p.name));
            PENDING[host] = { packages: list.packages.filter((p) => !wanted.includes(p)), restart: list.restart || kernel };
          }],
        ],
        message: wanted.length === 0 ? 'There are no security updates to install' : 'Updates installed',
      };
    }
    case 'host':
      return {
        script: [[1, () => {
          setTimeout(() => goDown(host, verb === 'restart' ? 45_000 : Infinity), 2_000).unref();
          if (PENDING[host]) PENDING[host].restart = false;
        }]],
        message: verb === 'restart' ? 'The host is restarting' : 'The host is shutting down',
      };
    case 'guest': {
      const guest = [...(engine?.servers.values() ?? [])].find((s) => s.spec.parentId === host && s.spec.location.endsWith(` ${String(a.vmid)}`));
      if (!guest) return { script: [], message: `Guest ${String(a.vmid)} is not on this host.`, failed: true };
      const id = guest.spec.id;
      const act = verb === 'start' ? () => comeBack(id) : () => goDown(id, verb === 'restart' ? 30_000 : Infinity);
      return { script: [[verb === 'stop' ? 1 : 4, act]], message: `Guest ${String(a.vmid)} ${verb === 'shutdown' ? 'shut down' : ed}` };
    }
    case 'docker':
      return { script: [[1, `removing unused images (all: ${String(a.all === true)})`], [2.5, '  sha256:9f1c4b7a22d0\n  sha256:4e07b2c1a9ff\n  sha256:c1b87e0d63aa'], [1.2, 'emptying the build cache']], message: `3 image layers removed, ${a.all ? '6.8' : '1.4'} GB freed` };
    case 'logs':
      return { script: [[0.8, 'journalctl --rotate'], [1.2, Number(a.days) > 0 ? `Vacuuming done, freed 1.1G of archived journals older than ${String(a.days)} days.` : '']], message: 'Logs rotated' };
    case 'zfs':
      return { script: [[0.8, '']], message: `Scrub of ${name} started; it goes on in the background` };
    case 'script':
      return { script: [[0.6, `${name}: starting`], [2, `${name}: 3 of 3 done`]], message: `${name} finished` };
  }
  return { script: [], message: "This version of the agent doesn't know how to do that.", failed: true };
}

const goDown = (id: string, ms: number) => engine?.outages.set(id, ms === Infinity ? Infinity : Date.now() + ms);
const comeBack = (id: string) => engine?.outages.set(id, Date.now());

/** Time runs this much faster in tests. */
export const pace = { factor: 1 };

export function perform(host: string, action: string, args: Record<string, unknown>, sink: Sink): void {
  const { script, message, data, failed } = play(host, action, args);
  let i = 0;
  const next = (): void => {
    if (i === script.length) return sink.done({ ok: !failed, exit: failed ? 1 : 0, message, data, unknown: false, endedAt: Date.now() });
    const [seconds, what] = script[i++];
    setTimeout(() => {
      if (typeof what === 'string') {
        if (what) sink.output(`${what}\n`);
      } else what();
      next();
    }, seconds * 1_000 * pace.factor).unref();
  };
  next();
}
