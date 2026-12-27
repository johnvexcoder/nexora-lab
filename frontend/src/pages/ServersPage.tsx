import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Columns3, LayoutGrid, ListTree, MapPin, Rows3, Search, X } from 'lucide-react';
import type { VisibilityState } from '@tanstack/react-table';
import { useTelemetry } from '@/hooks/useTelemetry';
import { useClusters } from '@/hooks/useQueries';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { ApiError } from '@/api/client';
import { ServerCard } from '@/components/server/ServerCard';
import { ProviderDiagnosticsBanner } from '@/components/provider/ProviderDiagnosticsBanner';
import { HostTable, HOST_COLUMNS } from '@/components/fleet/HostTable';
import { HostList } from '@/components/fleet/HostList';
import { SiteCards } from '@/components/fleet/SiteCards';
import { SitesDialog } from '@/components/fleet/SitesDialog';
import { useSites } from '@/hooks/useSites';
import { hostsAt } from '@/lib/sites';
import { useAuthStore } from '@/store/auth';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { StatusBar } from '@/components/mission/Meter';
import { Button } from '@/components/ui/Button';
import { Skeleton, StatusDot } from '@/components/ui/Status';
import { ErrorState, ForbiddenState } from '@/components/ui/StateViews';
import { NoHosts } from '@/components/fleet/NoHosts';
import { Menu, MenuCheckboxItem, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger, Segmented, Tooltip } from '@/components/ui/primitives';
import { distroLabel } from '@/lib/distro';
import { attentionFor, toHostRows, type HostRow } from '@/lib/fleetModel';
import type { EntityCategory } from '@/lib/infrastructure/entity';
import { cn } from '@/lib/utils';

type TypeFilter = 'all' | 'hypervisor' | 'vm' | 'lxc' | 'containerHost' | 'storage' | 'network' | 'physical';
type StatusFilter = 'all' | 'attention' | 'online' | 'degraded' | 'offline';

const TYPE_FILTERS: Array<{ id: TypeFilter; label: string; match: (c: EntityCategory) => boolean }> = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'hypervisor', label: 'Hypervisors', match: (c) => c === 'hypervisor' },
  { id: 'vm', label: 'VMs', match: (c) => c === 'vm' },
  { id: 'lxc', label: 'LXC', match: (c) => c === 'lxc' },
  { id: 'containerHost', label: 'Container hosts', match: (c) => c === 'containerHost' },
  { id: 'storage', label: 'Storage', match: (c) => c === 'storage' },
  { id: 'network', label: 'Network', match: (c) => c === 'gateway' || c === 'switch' },
  { id: 'physical', label: 'Bare metal', match: (c) => c === 'physical' },
];

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'Any status' },
  { id: 'attention', label: 'Needs attention' },
  { id: 'online', label: 'Online' },
  { id: 'degraded', label: 'Degraded' },
  { id: 'offline', label: 'Offline' },
];

const COLUMNS_KEY = 'nexora-fleet-columns';
const DEFAULT_COLUMNS: VisibilityState = { ip: false, trend: false };

function loadColumns(): VisibilityState {
  try {
    const raw = localStorage.getItem(COLUMNS_KEY);
    return raw ? { ...DEFAULT_COLUMNS, ...JSON.parse(raw) } : DEFAULT_COLUMNS;
  } catch {
    return DEFAULT_COLUMNS;
  }
}

function matchesQuery(r: HostRow, q: string): boolean {
  if (!q) return true;
  const hay = `${r.name} ${r.hostname} ${r.ip} ${r.os} ${distroLabel(r.distro)} ${r.categoryLabel} ${r.platform} ${r.parentName ?? ''}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

function matchesStatus(r: HostRow, s: StatusFilter): boolean {
  if (s === 'all') return true;
  if (s === 'attention') return attentionFor(r) !== null;
  return r.status === s;
}

export default function ServersPage() {
  const { servers, loading, error, refetch, isRefetching } = useTelemetry();
  const { clusters } = useClusters();
  const { data: sites } = useSites();
  const mayManage = useAuthStore((s) => s.has('servers.manage'));
  const maySetUp = useAuthStore((s) => s.has('settings.view'));
  const [managing, setManaging] = useState(false);
  const desktop = useMediaQuery('(min-width: 768px)');
  const [params, setParams] = useSearchParams();
  const [columns, setColumns] = useState<VisibilityState>(loadColumns);
  const searchRef = useRef<HTMLInputElement>(null);

  const q = params.get('q') ?? '';
  const type = (TYPE_FILTERS.some((f) => f.id === params.get('type')) ? params.get('type') : 'all') as TypeFilter;
  const status = (STATUS_FILTERS.some((f) => f.id === params.get('status')) ? params.get('status') : 'all') as StatusFilter;
  const site = params.get('site');
  const view = params.get('view') === 'cards' ? 'cards' : 'table';
  const tree = params.get('group') !== 'flat';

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

  useEffect(() => {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(columns));
  }, [columns]);

  const here = useMemo(() => hostsAt(sites, site), [sites, site]);
  const rows = useMemo(() => toHostRows(servers).filter((r) => !here || here.has(r.id)), [servers, here]);
  const serverById = useMemo(() => new Map(servers.map((s) => [s.spec.id, s])), [servers]);
  const typeCounts = useMemo(() => {
    const counts = new Map<TypeFilter, number>();
    for (const f of TYPE_FILTERS) counts.set(f.id, rows.filter((r) => f.match(r.category)).length);
    return counts;
  }, [rows]);

  const typeMatch = TYPE_FILTERS.find((f) => f.id === type)!.match;
  const matched = useMemo(
    () => rows.filter((r) => typeMatch(r.category) && matchesStatus(r, status) && matchesQuery(r, q)),
    [rows, typeMatch, status, q],
  );
  const filtering = matched.length !== rows.length;

  // In tree view keep each match's ancestors so it stays in context (dimmed).
  const { tableRows, contextIds } = useMemo(() => {
    if (!tree || !filtering) return { tableRows: matched, contextIds: undefined };
    const byId = new Map(rows.map((r) => [r.id, r]));
    const keep = new Set(matched.map((r) => r.id));
    const context = new Set<string>();
    for (const r of matched) {
      let parent = r.parentId ? byId.get(r.parentId) : undefined;
      while (parent && !keep.has(parent.id) && !context.has(parent.id)) {
        context.add(parent.id);
        parent = parent.parentId ? byId.get(parent.parentId) : undefined;
      }
    }
    return { tableRows: rows.filter((r) => keep.has(r.id) || context.has(r.id)), contextIds: context };
  }, [tree, filtering, matched, rows]);

  const online = rows.filter((r) => r.status === 'online').length;
  const degraded = rows.filter((r) => r.status === 'degraded').length;
  const offline = rows.filter((r) => r.status === 'offline').length;
  const forbidden = error instanceof ApiError && error.status === 403;
  const backendDown = !!error && !forbidden;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Fleet"
        actions={
          <>
          {mayManage && (
            <Button variant="outline" icon={<MapPin />} onClick={() => setManaging(true)}>Sites</Button>
          )}
          {maySetUp && (
            <Link
              to="/settings?tab=agents"
              className="inline-flex h-8 items-center rounded-lg bg-accent px-3 text-xs font-medium text-on-accent transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-base"
            >
              Add host
            </Link>
          )}
          </>
        }
      >
        {loading && rows.length === 0 ? (
          'Loading fleet telemetry…'
        ) : (
          <span className="tabular">
            {rows.length} hosts · <span className="text-success">{online} online</span>
            {degraded > 0 && (
              <>
                {' '}
                · <span className="text-warn">{degraded} degraded</span>
              </>
            )}
            {offline > 0 && (
              <>
                {' '}
                · <span className="text-crit">{offline} offline</span>
              </>
            )}
          </span>
        )}
      </PageHeader>

      <ProviderDiagnosticsBanner />

      <SiteCards
        selected={here && site ? site : undefined}
        linkTo={(to) => {
          const next = new URLSearchParams(params);
          if (to) next.set('site', to);
          else next.delete('site');
          return `?${next}`;
        }}
      />
      {managing && <SitesDialog onClose={() => setManaging(false)} />}

      {clusters.length > 0 && !here && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {clusters.map((c) => (
            <div key={c.id} className="card flex items-center gap-3 px-4 py-3">
              <StatusDot status={c.status} className="size-2 [&>span]:size-2" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-text-primary">{c.name}</div>
                <div className="mt-0.5 text-xs text-text-muted tabular">
                  {c.online}/{c.serverIds.length} nodes online · health {Math.round(c.health)}%
                </div>
              </div>
              <StatusBar online={c.online} degraded={c.degraded} offline={c.offline} className="w-20! shrink-0" />
            </div>
          ))}
        </div>
      )}

      {rows.length > 0 && (
        <Panel
          id="fleet"
          flush
          title={
            <span className="flex items-center gap-2">
              Hosts
              <span className="font-normal text-text-muted tabular">{filtering ? `${matched.length} of ${rows.length}` : rows.length}</span>
            </span>
          }
          actions={
            <div className="flex items-center gap-1.5">
              {view === 'table' && desktop && (
                <Tooltip content={tree ? 'Show as flat list' : 'Group guests under their host'}>
                  <button
                    type="button"
                    onClick={() => setParam('group', tree ? 'flat' : 'tree', 'tree')}
                    aria-pressed={tree}
                    aria-label="Group guests under their host"
                    className={cn(
                      'flex size-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary',
                      tree && 'bg-surface-active text-text-primary',
                    )}
                  >
                    <ListTree className="size-3.5" />
                  </button>
                </Tooltip>
              )}
              {view === 'table' && desktop && (
                <Menu>
                  <Tooltip content="Columns">
                    <MenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="Choose columns"
                        className="flex size-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary data-[state=open]:bg-surface-active"
                      >
                        <Columns3 className="size-3.5" />
                      </button>
                    </MenuTrigger>
                  </Tooltip>
                  <MenuContent align="end" className="w-52">
                    <MenuLabel>Columns</MenuLabel>
                    {HOST_COLUMNS.map((c) => (
                      <MenuCheckboxItem
                        key={c.id}
                        checked={columns[c.id] !== false}
                        onCheckedChange={(v) => setColumns((prev) => ({ ...prev, [c.id]: Boolean(v) }))}
                        onSelect={(e) => e.preventDefault()}
                      >
                        {c.label}
                      </MenuCheckboxItem>
                    ))}
                  </MenuContent>
                </Menu>
              )}
              <Segmented<'table' | 'cards'>
                size="sm"
                label="View"
                value={view}
                onValueChange={(v) => setParam('view', v, 'table')}
                options={[
                  { value: 'table', title: 'Table', label: <><Rows3 className="size-3.5" aria-hidden="true" /><span className="sr-only">Table</span></> },
                  { value: 'cards', title: 'Cards', label: <><LayoutGrid className="size-3.5" aria-hidden="true" /><span className="sr-only">Cards</span></> },
                ]}
              />
            </div>
          }
        >
          {/* Toolbar */}
          <div className="flex flex-col gap-2 border-b border-surface-border px-4 py-2.5 lg:flex-row lg:items-center">
            <label className="relative flex h-8 min-w-0 items-center lg:w-72">
              <Search className="pointer-events-none absolute left-2.5 size-3.5 text-text-muted" aria-hidden="true" />
              <span className="sr-only">Filter hosts</span>
              <input
                ref={searchRef}
                type="search"
                value={q}
                onChange={(e) => setParam('q', e.target.value, '')}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && q) {
                    e.stopPropagation();
                    setParam('q', '', '');
                  }
                }}
                placeholder="Filter by name, IP, OS…"
                className="input-focus h-8 w-full rounded-lg border border-surface-border bg-surface-input pr-8 pl-8 text-[13px] text-text-primary placeholder:text-text-faint [&::-webkit-search-cancel-button]:hidden"
              />
              {q && (
                <button
                  type="button"
                  onClick={() => {
                    setParam('q', '', '');
                    searchRef.current?.focus();
                  }}
                  aria-label="Clear filter"
                  className="absolute right-1.5 flex size-5 items-center justify-center rounded-sm text-text-muted hover:text-text-primary"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </label>

            <div className="no-scrollbar -mx-4 flex items-center gap-1 overflow-x-auto px-4 lg:mx-0 lg:px-0" role="group" aria-label="Host type">
              {TYPE_FILTERS.filter((f) => f.id === 'all' || (typeCounts.get(f.id) ?? 0) > 0).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={type === f.id}
                  onClick={() => setParam('type', f.id, 'all')}
                  className={cn(
                    'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                    type === f.id ? 'bg-surface-active text-text-primary' : 'text-text-muted hover:bg-surface-hover hover:text-text-primary',
                  )}
                >
                  {f.label}
                  <span className={cn('tabular', type === f.id ? 'text-text-secondary' : 'text-text-faint')}>{typeCounts.get(f.id)}</span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 lg:ml-auto">
              <Menu>
                <MenuTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      'flex h-7 items-center gap-1.5 rounded-md border border-surface-border px-2.5 text-xs font-medium transition-colors hover:bg-surface-hover',
                      status === 'all' ? 'text-text-muted' : 'text-text-primary',
                    )}
                  >
                    {status !== 'all' && <span className={cn('size-1.5 rounded-full', status === 'online' ? 'bg-success' : status === 'offline' ? 'bg-crit' : 'bg-warn')} aria-hidden="true" />}
                    {STATUS_FILTERS.find((s) => s.id === status)!.label}
                  </button>
                </MenuTrigger>
                <MenuContent align="end" className="w-48">
                  <MenuRadioGroup value={status} onValueChange={(v) => setParam('status', v, 'all')}>
                    {STATUS_FILTERS.map((s) => (
                      <MenuRadioItem key={s.id} value={s.id}>
                        {s.label}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                  {(q || type !== 'all' || status !== 'all' || site) && (
                    <>
                      <MenuSeparator />
                      <MenuItem onSelect={() => setParams({}, { replace: true })}>Clear all filters</MenuItem>
                    </>
                  )}
                </MenuContent>
              </Menu>
            </div>
          </div>

          {view === 'cards' ? (
            matched.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-text-muted">No hosts match these filters.</p>
            ) : (
              <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {matched.map((r, i) => {
                  const server = serverById.get(r.id);
                  return server ? <ServerCard key={r.id} server={server} index={i} /> : null;
                })}
              </div>
            )
          ) : desktop ? (
            <HostTable rows={tableRows} tree={tree} contextIds={contextIds} columnVisibility={columns} initialSort={[{ id: 'host', desc: false }]} />
          ) : (
            <HostList rows={matched} />
          )}
        </Panel>
      )}

      {loading && rows.length === 0 && (
        <div className="card space-y-2 p-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      )}

      {rows.length === 0 && !loading && forbidden && (
        <ForbiddenState
          title="Fleet access denied"
          copy="Your account does not have permission to view the server fleet. This can happen when the Core is in configured mode and your role or guest scope excludes server data. Contact a super admin to request access."
        />
      )}

      {rows.length === 0 && !loading && backendDown && (
        <ErrorState
          title="Backend unreachable"
          copy="Nexora Lab did not return the server fleet. The service may be starting, restarting, or temporarily unavailable."
          onRetry={() => void refetch()}
          retrying={isRefetching}
        />
      )}

      {rows.length === 0 && !loading && !forbidden && !backendDown && (
        <NoHosts />
      )}
    </div>
  );
}
