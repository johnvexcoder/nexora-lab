import { z } from 'zod';
import type { Permission } from '../security/permissions';
import { containersOf, covers, obstacle, type Capability, type Container, type Hosts, type OperateHost } from './hosts';
import { updatesOf } from './updates';

/** Everything that can be done to a host, who may do it, and what it does to everybody else. */

export type Danger = 'low' | 'medium' | 'high';

const containerName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, 'is not the name of a container');
const serviceName = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9:_.\\@-]{0,200}$/, 'is not the name of a service').transform((s) => s.replace(/\.service$/, ''));
const poolName = z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/, 'is not the name of a pool');
const scriptName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, 'is not the name of a script');

interface Def<A extends z.ZodType = z.ZodType> {
  needs: Capability;
  permission: Permission;
  danger: Danger;
  args: A;
  /** What the host's list of allowed names is held against. */
  name?(args: z.output<A>): string;
  label(args: z.output<A>): string;
  effect(host: OperateHost, args: z.output<A>, hosts: Hosts): string[];
  /** After this long without a word from the host, nobody knows how it went. */
  hours?: number;
  /** Changes nothing on the host. */
  harmless?: boolean;
}
const def = <A extends z.ZodType>(d: Def<A>): Def => d as unknown as Def;

const named = (name: z.ZodType<string>) => z.object({ name }).strict();
const list = (names: string[], max = 6) => (names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const past = { start: 'Start', stop: 'Stop', restart: 'Restart', reload: 'Reload', shutdown: 'Shut down' } as const;

/* ── What hangs on what ─────────────────────────────────────────────── */

const portsOf = (c: Container) => [...new Set((c.ports ?? []).map((p) => p.split('/')[0].split(':').at(-2) ?? '').filter(Boolean))];
const isNexora = (c: Container) => /nexora.*(backend|frontend|core)/i.test(`${c.name} ${c.image}`);
const runsNexora = (host: OperateHost) => containersOf(host).some((c) => c.running && isNexora(c));

function containerEffect(verb: 'start' | 'stop' | 'restart', host: OperateHost, name: string): string[] {
  const c = containersOf(host).find((x) => x.name === name);
  const out: string[] = [];
  if (!c) return [`${name} is not among the containers ${host.name} reports.`];
  const ports = portsOf(c);
  const where = ports.length > 0 ? ` on port${ports.length === 1 ? '' : 's'} ${ports.join(', ')}` : '';
  if (verb === 'start') return [c.running ? `${name} is running already.` : `${name} comes up${where}.`];
  if (!c.running) out.push(verb === 'stop' ? `${name} is stopped already.` : `${name} is stopped now and will be started.`);
  else out.push(verb === 'stop' ? `Nothing answers${where || ` for ${name}`} until someone starts it again.` : `${name} is gone for as long as it takes to start${where && `; nothing answers${where} meanwhile`}.`);
  const others = c.composeProject ? containersOf(host).filter((x) => x.composeProject === c.composeProject && x.name !== name && x.running) : [];
  if (others.length > 0) out.push(`The rest of the stack ${c.composeProject} keeps running and may miss it: ${list(others.map((o) => o.name))}.`);
  if (isNexora(c)) out.push('This is Nexora itself. The dashboard will be gone too.');
  return out;
}

function stackEffect(verb: 'start' | 'stop' | 'restart', host: OperateHost, stack: string): string[] {
  const members = containersOf(host).filter((c) => c.composeProject === stack);
  if (members.length === 0) return [`There is no stack ${stack} among what ${host.name} reports.`];
  const running = members.filter((c) => c.running);
  const out = [
    verb === 'start'
      ? `${plural(members.length - running.length, 'container')} of ${members.length} will be started, in the order they depend on each other.`
      : `${plural(running.length, 'running container')} ${running.length === 1 ? 'goes' : 'go'} down${verb === 'restart' ? ' and all of them come back up' : ''}: ${list(running.map((c) => c.name))}.`,
  ];
  if (verb !== 'start' && members.some(isNexora)) out.push('Nexora itself is part of it. The dashboard will be gone too.');
  return out;
}

function serviceEffect(verb: 'start' | 'stop' | 'restart' | 'reload', host: OperateHost, name: string): string[] {
  if (verb === 'start') return [`${name} starts, unless it is running already.`];
  if (verb === 'reload') return [`${name} reads its configuration again without stopping.`];
  const gone = verb === 'stop' ? 'until someone starts it again' : 'for a moment';
  const running = containersOf(host).filter((c) => c.running);
  if (/^(docker|containerd|podman)$/.test(name)) return [`Containers on ${host.name} may go down with it: ${running.length > 0 ? list(running.map((c) => c.name)) : 'none are running'}.`];
  if (/^(ssh|sshd)$/.test(name)) return [`Nobody can log in to ${host.name} over SSH ${gone}. Sessions that are open stay open.`];
  if (/^(networking|network|NetworkManager|systemd-networkd|wpa_supplicant|firewalld|nftables)$/.test(name)) return [`${host.name} may drop off the network. If it doesn't come back by itself, someone has to go there.`];
  if (/^nexora-agent$/.test(name)) return [verb === 'stop' ? `Nexora loses sight of ${host.name}. It can't be started again from here, only on the host.` : `${host.name} goes quiet until the agent is back.`];
  return [`Whatever uses ${name} on ${host.name} does without it ${gone}.`];
}

function downEffect(host: OperateHost, hosts: Hosts, back: string): string[] {
  const out = [`${host.name} goes down. ${back}`];
  const guests = hosts.guestsOf(host).filter((g) => g.online);
  if (guests.length > 0) out.push(`${plural(guests.length, 'guest')} ${guests.length === 1 ? 'goes' : 'go'} down with it: ${list(guests.map((g) => g.name))}.`);
  const containers = [host, ...guests].flatMap((h) => containersOf(h).filter((c) => c.running));
  if (containers.length > 0) out.push(`${plural(containers.length, 'container')} ${containers.length === 1 ? 'goes' : 'go'} down with it: ${list(containers.map((c) => c.name))}.`);
  if ([host, ...guests].some(runsNexora)) out.push('Nexora itself runs there. The dashboard will be gone until it is back.');
  return out;
}

function guestEffect(verb: 'start' | 'shutdown' | 'stop' | 'restart', node: OperateHost, vmid: number, hosts: Hosts): string[] {
  const guest = hosts.guestsOf(node).find((g) => g.guest?.vmid === vmid);
  if (!guest) return [`Guest ${vmid} is not among those Nexora sees on ${node.name}.`];
  if (verb === 'start') return [guest.online ? `${guest.name} is running already.` : `${guest.name} starts.`];
  const back = { shutdown: 'It stays off until someone starts it.', stop: 'The power is cut: what it has not saved is lost. It stays off until someone starts it.', restart: 'It should be back in a minute or two.' }[verb];
  return downEffect(guest, hosts, back);
}

/* ── The catalog ────────────────────────────────────────────────────── */

const containerVerb = (verb: 'start' | 'stop' | 'restart', danger: Danger) =>
  def({
    needs: 'containers', permission: 'containers.manage', danger, args: named(containerName), name: (a) => a.name,
    label: (a) => `${past[verb]} container ${a.name}`, effect: (h, a) => containerEffect(verb, h, a.name),
  });
const stackVerb = (verb: 'start' | 'stop' | 'restart', danger: Danger) =>
  def({
    needs: 'containers', permission: 'containers.manage', danger, args: z.object({ stack: containerName }).strict(),
    label: (a) => `${past[verb]} stack ${a.stack}`, effect: (h, a) => stackEffect(verb, h, a.stack),
  });
const serviceVerb = (verb: 'start' | 'stop' | 'restart' | 'reload', danger: Danger) =>
  def({
    needs: 'services', permission: 'services.manage', danger, args: named(serviceName), name: (a) => a.name,
    label: (a) => `${past[verb]} service ${a.name}`, effect: (h, a) => serviceEffect(verb, h, a.name),
  });
const guestVerb = (verb: 'start' | 'shutdown' | 'stop' | 'restart', danger: Danger) =>
  def({
    needs: 'guests', permission: 'vms.manage', danger, args: z.object({ vmid: z.coerce.number().int().min(100).max(999_999_999) }).strict(), name: (a) => String(a.vmid),
    label: (a) => `${verb === 'stop' ? 'Cut the power of' : past[verb]} guest ${a.vmid}`, effect: (h, a, hosts) => guestEffect(verb, h, a.vmid, hosts),
  });

export const ACTIONS = {
  'container.start': containerVerb('start', 'low'),
  'container.stop': containerVerb('stop', 'medium'),
  'container.restart': containerVerb('restart', 'low'),
  'stack.start': stackVerb('start', 'low'),
  'stack.stop': stackVerb('stop', 'medium'),
  'stack.restart': stackVerb('restart', 'medium'),
  'service.start': serviceVerb('start', 'low'),
  'service.stop': serviceVerb('stop', 'medium'),
  'service.restart': serviceVerb('restart', 'medium'),
  'service.reload': serviceVerb('reload', 'low'),
  'updates.check': def({
    needs: 'updates', permission: 'servers.manage', danger: 'low', harmless: true, args: z.object({ refresh: z.boolean().default(true) }).strict(),
    label: () => 'Look for updates', effect: (h) => [`${h.name} downloads the current package lists. Nothing is installed.`],
  }),
  'updates.install': def({
    needs: 'updates', permission: 'servers.manage', danger: 'medium', hours: 4, args: z.object({ security: z.boolean().default(false) }).strict(),
    label: (a) => (a.security ? 'Install security updates' : 'Install all updates'),
    effect: (h, a) => {
      const known = updatesOf(h.key);
      const wanted = known?.packages.filter((p) => !a.security || p.security);
      const out = [
        wanted ? `${plural(wanted.length, 'package')} on ${h.name} ${wanted.length === 1 ? 'is' : 'are'} replaced${wanted.length > 0 ? `: ${list(wanted.map((p) => p.name))}` : ''}.` : `Packages on ${h.name} are replaced. Nexora hasn't looked yet which.`,
        'Services that belong to them restart. There is no undo from here.',
      ];
      if (wanted?.some((p) => /^(linux-image|linux-|kernel|proxmox-kernel|pve-kernel)/.test(p.name))) out.push('A new kernel is among them; it takes effect after a restart.');
      return out;
    },
  }),
  'host.restart': def({
    needs: 'power', permission: 'servers.manage', danger: 'high', args: z.object({}).strict(), label: () => 'Restart the host',
    effect: (h, _a, hosts) => downEffect(h, hosts, 'It should be back in a few minutes.'),
  }),
  'host.shutdown': def({
    needs: 'power', permission: 'servers.manage', danger: 'high', args: z.object({}).strict(), label: () => 'Shut down the host',
    effect: (h, _a, hosts) => downEffect(h, hosts, h.guest ? 'It stays off until someone starts it from its hypervisor.' : 'It stays off until someone switches it on by hand.'),
  }),
  'guest.start': guestVerb('start', 'low'),
  'guest.shutdown': guestVerb('shutdown', 'high'),
  'guest.stop': guestVerb('stop', 'high'),
  'guest.restart': guestVerb('restart', 'high'),
  'docker.prune': def({
    needs: 'maintenance', permission: 'servers.manage', danger: 'medium', hours: 1, args: z.object({ all: z.boolean().default(false) }).strict(),
    label: (a) => (a.all ? 'Remove all unused images' : 'Clean up Docker'),
    effect: (_h, a) => [
      a.all ? 'Every image that no container uses is deleted, and the build cache. Starting something from such an image downloads it again.' : 'Image layers without a name and the build cache are deleted.',
      'Containers, volumes and networks are left alone.',
    ],
  }),
  'logs.rotate': def({
    needs: 'maintenance', permission: 'servers.manage', danger: 'medium', hours: 1, args: z.object({ days: z.coerce.number().int().min(0).max(3_650).default(0) }).strict(),
    label: (a) => (a.days > 0 ? `Trim logs to ${plural(a.days, 'day')}` : 'Rotate logs'),
    effect: (h, a) => [
      `The log files on ${h.name} are rotated now.`,
      ...(a.days > 0 ? [`Journal entries older than ${plural(a.days, 'day')} are deleted there. What Nexora has collected stays.`] : []),
    ],
  }),
  'zfs.scrub': def({
    needs: 'maintenance', permission: 'servers.manage', danger: 'low', args: named(poolName), label: (a) => `Scrub pool ${a.name}`,
    effect: (_h, a) => [`All data on ${a.name} is read and checked. That takes hours and keeps the disks busy; nothing goes offline.`],
  }),
  'script.run': def({
    needs: 'scripts', permission: 'servers.manage', danger: 'high', hours: 3, args: named(scriptName), name: (a) => a.name, label: (a) => `Run script ${a.name}`,
    effect: (h, a) => [`${a.name} runs as root on ${h.name}. Only whoever wrote it knows what it does.`],
  }),
} satisfies Record<string, Def>;

export type ActionId = keyof typeof ACTIONS;
export const ACTION_IDS = Object.keys(ACTIONS) as ActionId[];
export const isAction = (id: string): id is ActionId => Object.hasOwn(ACTIONS, id);
export const actionOf = (id: ActionId): Def => ACTIONS[id];

/** An action on a host, understood and ready to be carried out. */
export interface Target {
  action: ActionId;
  /** Where it is carried out: for a guest, the host that runs it. */
  host: OperateHost;
  /** What it is about. */
  subject: OperateHost;
  args: Record<string, unknown>;
  label: string;
}

/** Returns a message people can act on when it makes no sense. */
export function aim(hosts: Hosts, action: ActionId, ref: string, args: Record<string, unknown> = {}): Target | string {
  const subject = hosts.get(ref);
  if (!subject) return 'That host is not there any more.';
  let host = subject;
  if (action.startsWith('guest.') && args.vmid === undefined) {
    if (!subject.guest) return `${subject.name} is not a guest of a Proxmox host that Nexora sees.`;
    const node = hosts.get(subject.guest.node);
    if (!node) return `The host that runs ${subject.name} is not there.`;
    host = node;
    args = { ...args, vmid: subject.guest.vmid };
  }
  const parsed = actionOf(action).args.safeParse(args);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ');
  const clean = parsed.data as Record<string, unknown>;
  const label = host === subject ? actionOf(action).label(clean) : `${past[action.split('.')[1] as 'start']} ${subject.name}`.replace(/^Stop /, 'Cut the power of ');
  return { action, host, subject, args: clean, label };
}

export function obstacleTo(t: Target): string | null {
  const d = actionOf(t.action);
  return obstacle(t.host, d.needs, d.name?.(t.args));
}

export const effectOf = (t: Target, hosts: Hosts): string[] => actionOf(t.action).effect(t.host, t.args, hosts);

/** Which of a host's containers, stacks or services its list covers. */
export const allows = (host: OperateHost, capability: Capability, name?: string): boolean => host.state === 'ready' && covers(host.description, capability, name);
