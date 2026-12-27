import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Box, Boxes, Search, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useOperateHosts } from '@/hooks/useOperate';
import { useDockerHosts } from '@/hooks/useQueries';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useTelemetryStore, selectServers } from '@/store/telemetry';
import { KpiTile } from '@/components/mission/KpiTile';
import { Meter, StatusBar } from '@/components/mission/Meter';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { ContainerMenu, GuestMenu } from '@/components/operate/menus';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { EmptyState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/components/ui/primitives';
import { formatUptimeShort, toHostRows } from '@/lib/fleetModel';
import { buildWorkloads, countWorkloads, KIND_LABEL, type WorkloadKind, type WorkloadRow } from '@/lib/workloads';
import { cn } from '@/lib/utils';
import type { OperateHost } from '@/types/operate';

type KindFilter = 'all' | WorkloadKind;
type StateFilter = 'all' | 'running' | 'stopped';
type SortKey = 'name' | 'kind' | 'state' | 'host' | 'detail' | 'cpu' | 'ram' | 'uptime';

const KINDS: Array<{ id: KindFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'vm', label: 'VMs' },
  { id: 'lxc', label: 'LXC' },
  { id: 'container', label: 'Containers' },
];
const STATES: Array<{ id: StateFilter; label: string }> = [
  { id: 'all', label: 'Any state' },
  { id: 'running', label: 'Running' },
  { id: 'stopped', label: 'Stopped' },
];

const COLUMNS: Array<{ key: SortKey; label: string; width?: number; align?: 'right'; desc?: boolean }> = [
  { key: 'name', label: 'Name' },
  { key: 'kind', label: 'Kind', width: 96 },
  { key: 'state', label: 'State', width: 96 },
  { key: 'host', label: 'Host', width: 180 },
  { key: 'detail', label: 'Image / OS', width: 206 },
  { key: 'cpu', label: 'CPU', width: 118, desc: true },
  { key: 'ram', label: 'Memory', width: 118, desc: true },
  { key: 'uptime', label: 'Uptime', width: 84, align: 'right', desc: true },
];

function sortValue(w: WorkloadRow, key: SortKey): string | number {
  switch (key) {
    case 'name':
      return w.name.toLowerCase();
    case 'kind':
      return w.kind;
    case 'state':
      return w.running ? 1 : 0;
    case 'host':
      return w.hostName.toLowerCase();
    case 'detail':
      return w.detail.toLowerCase();
    case 'cpu':
      return w.cpu ?? -1;
    case 'ram':
      return w.ramPct ?? -1;
    case 'uptime':
      return w.uptimeSeconds ?? -1;
  }
}

export default function WorkloadsPage() {
  const servers = useTelemetryStore(useShallow(selectServers));
  const { profiles, isLoading } = useDockerHosts();
  const { byId } = useOperateHosts();
  const desktop = useMediaQuery('(min-width: 768px)');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });

  const kind = (KINDS.some((k) => k.id === params.get('kind')) ? params.get('kind') : 'all') as KindFilter;
  const state = (STATES.some((s) => s.id === params.get('state')) ? params.get('state') : 'all') as StateFilter;
  const q = params.get('q') ?? '';

  function setParam(key: string, value: string, fallback: string) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === fallback || value === '') next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  }

  const hostRows = useMemo(() => toHostRows(servers), [servers]);
  const all = useMemo(() => buildWorkloads(hostRows, profiles), [hostRows, profiles]);
  const counts = useMemo(() => countWorkloads(all), [all]);

  const visible = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = all.filter((w) => {
      if (kind !== 'all' && w.kind !== kind) return false;
      if (state === 'running' && !w.running) return false;
      if (state === 'stopped' && w.running) return false;
      if (!words.length) return true;
      const hay = `${w.name} ${w.hostName} ${w.detail} ${w.address ?? ''} ${KIND_LABEL[w.kind]}`.toLowerCase();
      return words.every((word) => hay.includes(word));
    });
    const dir = sort.desc ? -1 : 1;
    return list.sort((a, b) => {
      const av = sortValue(a, sort.key);
      const bv = sortValue(b, sort.key);
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return a.name.localeCompare(b.name);
    });
  }, [all, kind, state, q, sort]);

  const loading = servers.length === 0 && isLoading;
  const stopped = all.filter((w) => !w.running).length;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Workloads">
        {loading ? (
          'Loading workloads…'
        ) : (
          <span className="tabular">
            {all.length} workloads · {all.length - stopped} running
            {stopped > 0 && <span className="text-text-secondary"> · {stopped} stopped</span>} · on {new Set(all.map((w) => w.hostName)).size} hosts
          </span>
        )}
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <KindTile label="Virtual machines" {...counts.vm} onClick={() => setParam('kind', 'vm', 'all')} />
        <KindTile label="LXC containers" {...counts.lxc} onClick={() => setParam('kind', 'lxc', 'all')} />
        <KindTile label="Containers" {...counts.container} onClick={() => setParam('kind', 'container', 'all')} />
        <KpiTile
          label="Container hosts"
          value={profiles.length}
          sub={profiles.length ? `${(counts.container.total / profiles.length).toFixed(1)} containers per host on average` : 'No Docker provider connected'}
        />
      </div>

      <Panel
        id="workloads"
        flush
        title={
          <span className="flex items-center gap-2">
            Workloads
            <span className="font-normal text-text-muted tabular">{visible.length === all.length ? all.length : `${visible.length} of ${all.length}`}</span>
          </span>
        }
      >
        <div className="flex flex-col gap-2 border-b border-surface-border px-4 py-2.5 lg:flex-row lg:items-center">
          <label className="relative flex h-8 min-w-0 items-center lg:w-72">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-text-muted" aria-hidden="true" />
            <span className="sr-only">Filter workloads</span>
            <input
              type="search"
              value={q}
              onChange={(e) => setParam('q', e.target.value, '')}
              placeholder="Filter by name, image, host…"
              className="input-focus h-8 w-full rounded-lg border border-surface-border bg-surface-input pr-8 pl-8 text-[13px] text-text-primary placeholder:text-text-faint [&::-webkit-search-cancel-button]:hidden"
            />
            {q && (
              <button
                type="button"
                onClick={() => setParam('q', '', '')}
                aria-label="Clear filter"
                className="absolute right-1.5 flex size-5 items-center justify-center rounded-sm text-text-muted hover:text-text-primary"
              >
                <X className="size-3.5" />
              </button>
            )}
          </label>
          <div className="no-scrollbar -mx-4 flex items-center gap-1 overflow-x-auto px-4 lg:mx-0 lg:px-0" role="group" aria-label="Workload kind">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                aria-pressed={kind === k.id}
                onClick={() => setParam('kind', k.id, 'all')}
                className={cn(
                  'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                  kind === k.id ? 'bg-surface-active text-text-primary' : 'text-text-muted hover:bg-surface-hover hover:text-text-primary',
                )}
              >
                {k.label}
                <span className={cn('tabular', kind === k.id ? 'text-text-secondary' : 'text-text-faint')}>{k.id === 'all' ? all.length : counts[k.id].total}</span>
              </button>
            ))}
          </div>
          <div className="lg:ml-auto">
            <Menu>
              <MenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-md border border-surface-border px-2.5 text-xs font-medium transition-colors hover:bg-surface-hover',
                    state === 'all' ? 'text-text-muted' : 'text-text-primary',
                  )}
                >
                  {STATES.find((s) => s.id === state)!.label}
                </button>
              </MenuTrigger>
              <MenuContent align="end" className="w-40">
                <MenuRadioGroup value={state} onValueChange={(v) => setParam('state', v, 'all')}>
                  {STATES.map((s) => (
                    <MenuRadioItem key={s.id} value={s.id}>
                      {s.label}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuContent>
            </Menu>
          </div>
        </div>

        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-9" />
            ))}
          </div>
        ) : all.length === 0 ? (
          <EmptyState
            title="No workloads yet"
            copy="VMs and LXC guests appear when a hypervisor reports them; containers appear when a Docker host is connected."
            icon={<Boxes className="h-6 w-6" aria-hidden="true" />}
            className="border-0"
          />
        ) : desktop ? (
          <div className="overflow-x-auto">
            <table className="w-full table-fixed border-collapse text-left" style={{ minWidth: 1100 }}>
              <colgroup>
                {COLUMNS.map((c) => (
                  <col key={c.key} style={{ width: c.width }} />
                ))}
                {byId.size > 0 && <col style={{ width: 52 }} />}
              </colgroup>
              <thead>
                <tr className="border-b border-surface-border">
                  {COLUMNS.map((c) => {
                    const active = sort.key === c.key;
                    return (
                      <th
                        key={c.key}
                        scope="col"
                        aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                        className={cn('h-8 px-3 text-2xs font-medium tracking-[0.04em] text-text-muted uppercase first:pl-4 last:pr-4', c.align === 'right' && 'text-right')}
                      >
                        <button
                          type="button"
                          onClick={() => setSort((s) => (s.key === c.key ? { key: c.key, desc: !s.desc } : { key: c.key, desc: Boolean(c.desc) }))}
                          className={cn(
                            'group inline-flex items-center gap-1 rounded-xs uppercase hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
                            c.align === 'right' && 'flex-row-reverse',
                            active && 'text-text-primary',
                          )}
                        >
                          {c.label}
                          {active ? sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" /> : <ArrowDown className="size-3 opacity-0 group-hover:opacity-40" />}
                        </button>
                      </th>
                    );
                  })}
                  {byId.size > 0 && (
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {visible.map((w) => (
                  <tr
                    key={w.key}
                    onClick={(e) => {
                      // A click in a menu bubbles here from its portal, too
                      if (!e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('a,button')) return;
                      navigate(w.href);
                    }}
                    title={w.kind === 'container' ? `Logs of ${w.name}` : undefined}
                    className="h-11 cursor-pointer border-b border-surface-border/70 transition-colors last:border-b-0 hover:bg-surface-hover/60"
                  >
                    <td className="truncate px-3 pl-4">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <WorkloadIcon w={w} />
                        <Link to={w.href} className="truncate text-[13px] font-medium text-text-primary decoration-text-faint underline-offset-2 hover:underline">
                          {w.name}
                        </Link>
                      </span>
                    </td>
                    <td className="px-3 text-xs text-text-secondary">{KIND_LABEL[w.kind]}</td>
                    <td className="px-3">
                      <State running={w.running} />
                    </td>
                    <td className="truncate px-3 text-xs">
                      {w.hostId ? (
                        <Link to={`/servers/${encodeURIComponent(w.hostId)}`} className="text-text-secondary hover:text-text-primary hover:underline">
                          {w.hostName}
                        </Link>
                      ) : (
                        <span className="text-text-muted">{w.hostName}</span>
                      )}
                    </td>
                    <td className={cn('truncate px-3 text-xs text-text-secondary', w.kind === 'container' && 'font-mono text-[11px]')} title={w.address ? `${w.detail} · ${w.address}` : w.detail}>
                      {w.detail}
                    </td>
                    <td className="px-3">{w.cpu == null ? <Dash /> : <Meter value={w.cpu} kind="cpu" label={`${w.name} CPU`} />}</td>
                    <td className="px-3">{w.ramPct == null ? <Dash /> : <Meter value={w.ramPct} kind="ram" label={`${w.name} memory`} />}</td>
                    <td className="px-3 pr-4 text-right text-xs text-text-secondary tabular">{w.uptimeSeconds == null ? <Dash right /> : formatUptimeShort(w.uptimeSeconds)}</td>
                    {byId.size > 0 && (
                      <td className="pr-3">
                        <WorkloadMenu w={w} hosts={byId} />
                      </td>
                    )}
                  </tr>
                ))}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={COLUMNS.length + 1} className="px-4 py-10 text-center text-sm text-text-muted">
                      No workloads match these filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {visible.map((w) => {
              const body = (
                <div className="flex min-w-0 items-center gap-2.5 py-3 pl-4">
                  <WorkloadIcon w={w} />
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="truncate text-[13px] font-medium text-text-primary">{w.name}</div>
                    <div className="truncate text-[11px] text-text-faint">
                      {KIND_LABEL[w.kind]} on {w.hostName} · {w.detail}
                    </div>
                  </div>
                  <State running={w.running} />
                </div>
              );
              return (
                <li key={w.key} className="flex items-center gap-1 pr-3">
                  <Link to={w.href} className="min-w-0 flex-1">
                    {body}
                  </Link>
                  <WorkloadMenu w={w} hosts={byId} />
                </li>
              );
            })}
            {visible.length === 0 && <li className="px-4 py-10 text-center text-sm text-text-muted">No workloads match these filters.</li>}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function KindTile({ label, running, total, onClick }: { label: string; running: number; total: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="text-left focus-visible:outline-hidden" aria-label={`Show ${label.toLowerCase()}`}>
      <KpiTile
        label={label}
        value={running}
        unit={`/ ${total} running`}
        sub={total - running > 0 ? `${total - running} stopped` : total ? 'All running' : 'None reported'}
        visual={<StatusBar online={running} degraded={0} offline={total - running} />}
        className="card-hover h-full"
      />
    </button>
  );
}

function WorkloadMenu({ w, hosts }: { w: WorkloadRow; hosts: ReadonlyMap<string, OperateHost> }) {
  const host = hosts.get(w.guestId ?? w.hostId ?? '');
  if (!host) return null;
  if (w.guestId) return <GuestMenu host={host} />;
  const container = host.containers.find((c) => c.name === w.name);
  return container ? <ContainerMenu host={host} container={container} /> : null;
}

function WorkloadIcon({ w }: { w: WorkloadRow }) {
  if (w.distro) return <DistroIcon distro={w.distro} size="sm" />;
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-surface-border bg-surface-input text-text-muted">
      <Box className="size-3" aria-hidden="true" />
    </span>
  );
}

function State({ running }: { running: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs', running ? 'text-text-secondary' : 'text-text-faint')}>
      <span className={cn('size-1.5 rounded-full', running ? 'bg-success' : 'bg-text-faint')} aria-hidden="true" />
      {running ? 'Running' : 'Stopped'}
    </span>
  );
}

function Dash({ right }: { right?: boolean }) {
  return <span className={cn('block text-xs text-text-faint', right && 'text-right')}>—</span>;
}
