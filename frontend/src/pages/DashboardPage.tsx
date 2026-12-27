import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useShallow } from 'zustand/react/shallow';
import { endpoints } from '@/api/endpoints';
import { useVisitorScopes } from '@/hooks/useNavigation';
import { useNetwork, useDockerHosts, useClusters } from '@/hooks/useQueries';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useTelemetryStore, selectServers } from '@/store/telemetry';
import { useOpenIncidents } from '@/hooks/useAlerts';
import { fleetTotals, needsAttention, severityScore, toHostRows } from '@/lib/fleetModel';
import { ActiveIncidents } from '@/components/alerts/ActiveIncidents';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { OverviewKpis } from '@/components/overview/OverviewKpis';
import { AttentionPanel } from '@/components/overview/AttentionPanel';
import { TopConsumers } from '@/components/overview/TopConsumers';
import { HostTable } from '@/components/fleet/HostTable';
import { NoHosts } from '@/components/fleet/NoHosts';
import { SiteCards } from '@/components/fleet/SiteCards';
import { HostList } from '@/components/fleet/HostList';
import { InfrastructureTopology } from '@/components/dashboard/InfrastructureTopology';
import { RecentEventsPanel } from '@/components/dashboard/RecentEventsPanel';
import { Skeleton } from '@/components/ui/Status';
import { cn } from '@/lib/utils';

const HEALTH_COLUMNS = { type: false, os: false, ip: false, temp: false, uptime: false, trend: true };
const HEALTH_ROWS = 8;

export default function DashboardPage() {
  const { topology, isLoading: topologyLoading, error: topologyError } = useNetwork();
  const servers = useTelemetryStore(useShallow(selectServers));
  const { profiles } = useDockerHosts();
  const { clusters } = useClusters();
  const incidents = useOpenIncidents();
  const desktop = useMediaQuery('(min-width: 768px)');
  const visiting = useVisitorScopes();
  const map = !visiting || visiting.includes('ipAddresses');

  const rows = useMemo(() => toHostRows(servers), [servers]);
  const totals = useMemo(() => fleetTotals(rows), [rows]);
  const attention = useMemo(() => needsAttention(rows), [rows]);
  const worstFirst = useMemo(() => [...rows].sort((a, b) => severityScore(b) - severityScore(a)).slice(0, HEALTH_ROWS), [rows]);
  const containers = useMemo(
    () => ({
      total: profiles.reduce((a, p) => a + p.containers.length, 0),
      running: profiles.reduce((a, p) => a + p.containers.filter((c) => c.running).length, 0),
    }),
    [profiles],
  );
  const nodes = useMemo(() => topology?.nodes ?? [], [topology]);
  const hypervisors = rows.filter((r) => r.category === 'hypervisor').length;
  const { data: listed } = useQuery({ queryKey: ['servers'], queryFn: endpoints.servers.list, staleTime: 15_000 });
  const none = servers.length === 0 && listed?.length === 0;
  const loading = servers.length === 0 && !none;

  return (
    <div className="h-full overflow-x-hidden overflow-y-auto bg-base">
      <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 px-4 py-5 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-6 lg:py-6 lg:pb-8">
        <PageHeader
          title="Overview"
          actions={
            <Link
              to="/servers"
              className="inline-flex h-8 items-center rounded-lg border border-surface-border bg-surface px-3 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
            >
              Open fleet
            </Link>
          }
        >
          {loading ? (
            'Waiting for fleet telemetry…'
          ) : none ? (
            'Your homelab at a glance, once the first host is here'
          ) : (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <StatusSentence hosts={totals.hosts} attention={attention.length} critical={attention.filter((a) => a.severity === 'crit').length} />
              <Sep />
              <span>
                {hypervisors} hypervisor{hypervisors === 1 ? '' : 's'}
                {clusters.length > 0 && ` in ${clusters.length} cluster${clusters.length === 1 ? '' : 's'}`}
              </span>
              <Sep />
              <span>{containers.running} containers running</span>
              {incidents > 0 && (
                <>
                  <Sep />
                  <Link to="/alerts" className="hover:text-text-primary">
                    {incidents} open incident{incidents === 1 ? '' : 's'}
                  </Link>
                </>
              )}
            </span>
          )}
        </PageHeader>

        {loading ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-[116px]" />
            ))}
          </div>
        ) : none ? (
          <NoHosts />
        ) : (
          <OverviewKpis rows={rows} totals={totals} containers={containers} />
        )}

        <SiteCards linkTo={(site) => `/servers${site ? `?site=${site}` : ''}`} />

        <ActiveIncidents />

        {!none && (
          <>
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
              <Panel
                id="fleet-health"
                title="Fleet health"
                meta="worst first"
                flush
                actions={
                  <Link to="/servers" className="rounded-sm px-1 text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                    All {rows.length} hosts
                  </Link>
                }
              >
                {loading ? (
                  <div className="space-y-2 p-4">
                    {Array.from({ length: 6 }, (_, i) => (
                      <Skeleton key={i} className="h-7" />
                    ))}
                  </div>
                ) : desktop ? (
                  <HostTable rows={worstFirst} compact columnVisibility={HEALTH_COLUMNS} initialSort={[{ id: 'status', desc: true }]} />
                ) : (
                  <HostList rows={worstFirst} />
                )}
              </Panel>
              <AttentionPanel items={attention} />
            </div>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
              <Panel
                id="infrastructure"
                title="Infrastructure"
                meta={nodes.length ? `${nodes.length} nodes` : undefined}
                flush
                className={cn('hidden', map && 'lg:flex')}
                actions={
                  <Link to="/network" className="rounded-sm px-1 text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                    Open topology
                  </Link>
                }
              >
                <InfrastructureTopology nodes={nodes} servers={servers} loading={topologyLoading} error={topologyError} />
              </Panel>
              <div className="flex min-w-0 flex-col gap-4">
                <TopConsumers rows={rows} />
                <RecentEventsPanel />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Sep() {
  return (
    <span className="text-text-faint" aria-hidden="true">
      ·
    </span>
  );
}

function StatusSentence({ hosts, attention, critical }: { hosts: number; attention: number; critical: number }) {
  if (attention === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-text-secondary">
        <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
        All {hosts} hosts healthy
      </span>
    );
  }
  return (
    <span className={cn('inline-flex items-center gap-1.5', critical ? 'text-crit' : 'text-warn')}>
      <span className={cn('size-1.5 rounded-full', critical ? 'bg-crit' : 'bg-warn')} aria-hidden="true" />
      {attention} of {hosts} hosts need attention
    </span>
  );
}
