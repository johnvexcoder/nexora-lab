import type { ReactNode } from 'react';
import { ChevronDown, Ellipsis, Eraser, FileCode, HardDrive, Layers, Lock, PackageCheck, PackageSearch, Play, Power, RotateCw, ScrollText, Square, SquareTerminal, Unplug } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { ROW_BUTTON } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/primitives';
import { useAuthStore } from '@/store/auth';
import { useOperateStore } from '@/store/operate';
import { useTerminalStore, type TerminalTarget } from '@/store/terminals';
import type { ActionId, Capability, OperateContainer, OperateHost } from '@/types/operate';

/** What can be done to a host, a container or a guest, from wherever it is shown. */

function useAsk(host: OperateHost) {
  const ask = useOperateStore((s) => s.ask);
  return (action: ActionId, args: Record<string, string | number | boolean> = {}) => ask({ host: host.key, action, args });
}

export function useOpenTerminal() {
  const want = useTerminalStore((s) => s.want);
  const navigate = useNavigate();
  return (target: TerminalTarget) => {
    want(target);
    navigate('/terminal');
  };
}

/** Not allowed on the host yet: still offered, because the question then says how to allow it. */
function Action({ allowed = true, icon, children, tone, onSelect }: { allowed?: boolean; icon: ReactNode; children: ReactNode; tone?: 'danger'; onSelect: () => void }) {
  return (
    <MenuItem icon={allowed ? icon : <Lock />} tone={allowed ? tone : undefined} className={allowed ? undefined : 'text-text-muted'} title={allowed ? undefined : 'This host does not allow it yet'} onSelect={onSelect}>
      {children}
    </MenuItem>
  );
}

export function ContainerMenu({ host, container: c }: { host: OperateHost; container: OperateContainer }) {
  const has = useAuthStore((s) => s.has);
  const ask = useAsk(host);
  const openTerminal = useOpenTerminal();
  const manage = has('containers.manage');
  const shell = has('terminal.open') && c.running;
  if (host.state === 'agentless' || (!manage && !shell)) return null;
  const stack = c.stack && host.containers.filter((x) => x.stack === c.stack).length > 1 ? c.stack : '';
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label={`Actions for ${c.name}`} className={ROW_BUTTON}>
          <Ellipsis className="size-4" />
        </button>
      </MenuTrigger>
      <MenuContent className="min-w-48">
        {manage &&
          (c.running ? (
            <>
              <Action allowed={c.manage} icon={<RotateCw />} onSelect={() => ask('container.restart', { name: c.name })}>
                Restart
              </Action>
              <Action allowed={c.manage} icon={<Square />} onSelect={() => ask('container.stop', { name: c.name })}>
                Stop
              </Action>
            </>
          ) : (
            <Action allowed={c.manage} icon={<Play />} onSelect={() => ask('container.start', { name: c.name })}>
              Start
            </Action>
          ))}
        {shell && (
          <Action allowed={c.shell} icon={<SquareTerminal />} onSelect={() => openTerminal({ host: host.key, hostName: host.name, container: c.name })}>
            Terminal
          </Action>
        )}
        {manage && stack && (
          <>
            <MenuSeparator />
            <MenuLabel>Stack {stack}</MenuLabel>
            <Action allowed={host.allow.includes('containers')} icon={<Layers />} onSelect={() => ask('stack.restart', { stack })}>
              Restart all of it
            </Action>
            {host.containers.some((x) => x.stack === stack && !x.running) && (
              <Action allowed={host.allow.includes('containers')} icon={<Play />} onSelect={() => ask('stack.start', { stack })}>
                Start all of it
              </Action>
            )}
            <Action allowed={host.allow.includes('containers')} icon={<Square />} onSelect={() => ask('stack.stop', { stack })}>
              Stop all of it
            </Action>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

/** Switching a host on, off and over: from its hypervisor for a guest, else from within. */
function PowerItems({ host }: { host: OperateHost }) {
  const has = useAuthStore((s) => s.has);
  const ask = useAsk(host);
  const viaNode = host.guest !== null && has('vms.manage') && (host.guest.problem === null || !host.allow.includes('power'));
  if (viaNode) {
    const allowed = host.guest!.problem === null;
    return host.online ? (
      <>
        <Action allowed={allowed} icon={<RotateCw />} tone="danger" onSelect={() => ask('guest.restart')}>
          Restart
        </Action>
        <Action allowed={allowed} icon={<Power />} tone="danger" onSelect={() => ask('guest.shutdown')}>
          Shut down
        </Action>
        <Action allowed={allowed} icon={<Unplug />} tone="danger" onSelect={() => ask('guest.stop')}>
          Cut the power
        </Action>
      </>
    ) : (
      <Action allowed={allowed} icon={<Play />} onSelect={() => ask('guest.start')}>
        Start
      </Action>
    );
  }
  if (!has('servers.manage') || !host.online || host.state === 'agentless') return null;
  const allowed = host.allow.includes('power');
  return (
    <>
      <Action allowed={allowed} icon={<RotateCw />} tone="danger" onSelect={() => ask('host.restart')}>
        Restart
      </Action>
      <Action allowed={allowed} icon={<Power />} tone="danger" onSelect={() => ask('host.shutdown')}>
        Shut down
      </Action>
    </>
  );
}

/** Whether there is anything at all to offer for switching a host. */
function hasPower(host: OperateHost, has: (p: string) => boolean): boolean {
  return (host.guest !== null && has('vms.manage')) || (has('servers.manage') && host.online && host.state !== 'agentless');
}

/** Everything about a host as a whole, for the top of its page. */
export function HostMenu({ host }: { host: OperateHost }) {
  const has = useAuthStore((s) => s.has);
  const ask = useAsk(host);
  const openTerminal = useOpenTerminal();
  const navigate = useNavigate();
  const within = host.state !== 'agentless' && host.online && has('servers.manage');
  const shell = host.state !== 'agentless' && host.online && has('terminal.open');
  const power = hasPower(host, has);
  if (!within && !shell && !power) return null;
  const allowed = (c: Capability) => host.allow.includes(c);

  return (
    <div className="flex shrink-0 items-center gap-2">
      {shell && allowed('terminal') && (
        <Button variant="outline" icon={<SquareTerminal />} onClick={() => openTerminal({ host: host.key, hostName: host.name, container: '' })}>
          Terminal
        </Button>
      )}
      <Menu>
        <MenuTrigger asChild>
          <Button variant="outline">
            Actions
            <ChevronDown className="text-text-muted" />
          </Button>
        </MenuTrigger>
        <MenuContent className="max-h-[70dvh] min-w-56 overflow-y-auto">
          {shell && !allowed('terminal') && (
            <Action allowed={false} icon={<SquareTerminal />} onSelect={() => openTerminal({ host: host.key, hostName: host.name, container: '' })}>
              Terminal
            </Action>
          )}
          {within && (
            <>
              <MenuLabel>Updates</MenuLabel>
              <Action allowed={allowed('updates')} icon={<PackageSearch />} onSelect={() => ask('updates.check')}>
                Look for updates
              </Action>
              {allowed('updates') && (
                <MenuItem icon={<PackageCheck />} onSelect={() => navigate(`/updates?host=${encodeURIComponent(host.key)}`)}>
                  Pending updates
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuLabel>Maintenance</MenuLabel>
              {host.docker && (
                <Action allowed={allowed('maintenance')} icon={<Eraser />} onSelect={() => ask('docker.prune')}>
                  Clean up Docker
                </Action>
              )}
              <Action allowed={allowed('maintenance')} icon={<ScrollText />} onSelect={() => ask('logs.rotate', { days: 30 })}>
                Trim logs to 30 days
              </Action>
              {host.pools.map((p) => (
                <Action key={p.name} allowed={allowed('maintenance')} icon={<HardDrive />} onSelect={() => ask('zfs.scrub', { name: p.name })}>
                  Scrub pool {p.name}
                </Action>
              ))}
              {host.scripts.map((name) => (
                <Action key={name} icon={<FileCode />} onSelect={() => ask('script.run', { name })}>
                  Run {name}
                </Action>
              ))}
              {power && <MenuSeparator />}
            </>
          )}
          {power && <MenuLabel>Power</MenuLabel>}
          {power && <PowerItems host={host} />}
        </MenuContent>
      </Menu>
    </div>
  );
}

/** For a guest in a list. */
export function GuestMenu({ host }: { host: OperateHost }) {
  const has = useAuthStore((s) => s.has);
  const openTerminal = useOpenTerminal();
  const shell = has('terminal.open') && host.online && host.allow.includes('terminal');
  const power = hasPower(host, has);
  if (!shell && !power) return null;
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label={`Actions for ${host.name}`} className={ROW_BUTTON}>
          <Ellipsis className="size-4" />
        </button>
      </MenuTrigger>
      <MenuContent className="min-w-44">
        {shell && (
          <MenuItem icon={<SquareTerminal />} onSelect={() => openTerminal({ host: host.key, hostName: host.name, container: '' })}>
            Terminal
          </MenuItem>
        )}
        {shell && power && <MenuSeparator />}
        <PowerItems host={host} />
      </MenuContent>
    </Menu>
  );
}
