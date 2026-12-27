import { useState } from 'react';
import { Ellipsis, FileCog, Play, RotateCw, Search, Square } from 'lucide-react';
import { Problem, QuietNote, ROW_BUTTON } from '@/components/alerts/parts';
import { Panel } from '@/components/mission/Panel';
import { Skeleton } from '@/components/ui/Status';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/primitives';
import { useServices } from '@/hooks/useOperate';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useOperateStore } from '@/store/operate';
import type { ActionId, HostService, OperateHost } from '@/types/operate';
import { Obstacle } from './parts';

const FEW = 8;
/** What needs a look comes first. */
const RANK: Record<string, number> = { failed: 0, stopped: 1 };
const rank = (s: HostService) => RANK[s.state] ?? 2;

export function ServicesPanel({ host }: { host: OperateHost }) {
  const { data, error } = useServices(host.key, host.state !== 'agentless' && host.online);
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  if (host.state === 'agentless' || !host.online) return null;

  const services = [...(data?.services ?? [])].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const words = query.trim().toLowerCase();
  const found = words ? services.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(words)) : services;
  const shown = all || words ? found : found.slice(0, FEW);
  const failed = services.filter((s) => s.state === 'failed').length;

  return (
    <Panel
      id="services"
      title="Services"
      meta={data && !data.problem ? (failed > 0 ? `${failed} failed, ${services.length} in all` : String(services.length)) : undefined}
      flush
      actions={
        services.length > FEW && (
          <label className="flex h-7 items-center gap-1.5 rounded-lg border border-surface-border bg-surface-input px-2 text-text-muted">
            <Search className="size-3.5" aria-hidden="true" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find" aria-label="Find a service" className="w-28 bg-transparent text-xs text-text-primary outline-hidden placeholder:text-text-faint" />
          </label>
        )
      }
    >
      {error && !data ? (
        <div className="p-4">
          <Problem error={error} />
        </div>
      ) : !data ? (
        <div className="p-4">
          <Skeleton className="h-28" />
        </div>
      ) : data.problem ? (
        <div className="p-4">
          <Obstacle text={data.problem} />
        </div>
      ) : shown.length === 0 ? (
        <QuietNote>{words ? 'Nothing by that name.' : 'This host reports no services.'}</QuietNote>
      ) : (
        <>
          <ul className="max-h-[420px] divide-y divide-surface-border/70 overflow-y-auto">
            {shown.map((s) => (
              <Row key={s.name} service={s} host={host} />
            ))}
          </ul>
          {!words && !all && found.length > FEW && (
            <button type="button" onClick={() => setAll(true)} className="w-full border-t border-surface-border/70 py-2 text-xs font-medium text-text-muted hover:bg-surface-hover/60 hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
              Show all {found.length}
            </button>
          )}
        </>
      )}
    </Panel>
  );
}

function Row({ service: s, host }: { service: HostService; host: OperateHost }) {
  const manage = useAuthStore((a) => a.has)('services.manage');
  const ask = useOperateStore((o) => o.ask);
  const act = (action: ActionId) => ask({ host: host.key, action, args: { name: s.name } });
  const up = s.state === 'running' || s.state === 'exited';
  return (
    <li className="flex min-w-0 items-center gap-3 px-4 py-2">
      <span className={cn('size-1.5 shrink-0 rounded-full', s.state === 'running' ? 'bg-success' : s.state === 'failed' ? 'bg-crit' : 'bg-text-faint')} aria-hidden="true" />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] font-medium text-text-primary">{s.name}</p>
        {s.description && <p className="truncate text-[11px] text-text-muted">{s.description}</p>}
      </div>
      <span className={cn('text-xs', s.state === 'failed' ? 'text-crit' : 'text-text-secondary')}>{WORDS[s.state] ?? s.state}</span>
      {manage && s.manage && (
        <Menu>
          <MenuTrigger asChild>
            <button type="button" aria-label={`Actions for ${s.name}`} className={ROW_BUTTON}>
              <Ellipsis className="size-4" />
            </button>
          </MenuTrigger>
          <MenuContent className="min-w-40">
            {up ? (
              <>
                <MenuItem icon={<RotateCw />} onSelect={() => act('service.restart')}>
                  Restart
                </MenuItem>
                <MenuItem icon={<FileCog />} onSelect={() => act('service.reload')}>
                  Reload
                </MenuItem>
                <MenuItem icon={<Square />} onSelect={() => act('service.stop')}>
                  Stop
                </MenuItem>
              </>
            ) : (
              <MenuItem icon={<Play />} onSelect={() => act('service.start')}>
                Start
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      )}
    </li>
  );
}

const WORDS: Record<string, string> = { running: 'Running', exited: 'Done', failed: 'Failed', stopped: 'Stopped' };
