import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useSiteOf } from '@/hooks/useSites';
import { Activity, Box, ChartLine, Check, Copy, RefreshCw, ScrollText } from 'lucide-react';
import { ActiveIncidents } from '@/components/alerts/ActiveIncidents';
import { MetricChart, METRIC_DEFS } from '@/components/charts/MetricChart';
import { HardwareTelemetry } from '@/components/hardware/HardwareTelemetry';
import { HostTable } from '@/components/fleet/HostTable';
import { HostLogs } from '@/components/logs/HostLogs';
import { KpiTile } from '@/components/mission/KpiTile';
import { Meter } from '@/components/mission/Meter';
import { Panel } from '@/components/mission/Panel';
import { ContainerMenu, HostMenu } from '@/components/operate/menus';
import { OperationList } from '@/components/operate/OperationList';
import { ServicesPanel } from '@/components/operate/ServicesPanel';
import { Badge } from '@/components/ui/Badge';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { Skeleton, StatusDot } from '@/components/ui/Status';
import { Tooltip } from '@/components/ui/primitives';
import { useOperateHosts, useOperations } from '@/hooks/useOperate';
import { useClusters } from '@/hooks/useQueries';
import { useServerEvents, useServerServices } from '@/hooks/useServerDetail';
import { useTelemetry } from '@/hooks/useTelemetry';
import { CAPABILITY_META, REACH_META } from '@/lib/constants';
import { distroLabel } from '@/lib/distro';
import { formatCapacity, formatRate, formatUptimeShort, toHostRows, toneFor, TONE_TEXT } from '@/lib/fleetModel';
import { containerLogsPath } from '@/lib/logs';
import { relativeTime, cn } from '@/lib/utils';
import { SEVERITY_META } from '@/lib/constants';
import type { MetricKey, Notification } from '@/types';
import { TIME_RANGES, useTimeRange } from '@/store/timeRange';

const STALE_AFTER_MS = 30_000;
const STATUS_LABEL = { online: 'Online', degraded: 'Degraded', offline: 'Offline' } as const;
const GUEST_COLUMNS = { type: true, os: true, ip: true, temp: false, uptime: true, trend: false };

export default function ServerDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const site = useSiteOf(id);
  const { servers, loading, error, connected } = useTelemetry();
  const { clusters } = useClusters();
  const server = servers.find((item) => item.spec.id === id);
  const { services, isLoading: servicesLoading } = useServerServices(server);
  const { events, refetch: refetchEvents, isLoading: eventsLoading } = useServerEvents(id);
  const { byId } = useOperateHosts();
  const operate = byId.get(id);
  const range = useTimeRange((s) => s.range);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);

  const rows = useMemo(() => toHostRows(servers), [servers]);
  const row = rows.find((r) => r.id === id);
  const guests = useMemo(() => rows.filter((r) => r.parentId === id), [rows, id]);

  if (loading && !server) return <LoadingState />;
  if (error && !server) return <MessageState title="Host data unavailable" body="Nexora Lab could not load this host. Check the backend connection and try again." />;
  if (!server || !row) return <MessageState title="Host not found" body="This host is no longer in the fleet, or you do not have access to it." />;

  const spec = server.spec;
  const stale = now - server.lastSeen > STALE_AFTER_MS;
  const cluster = spec.clusterId ? clusters.find((c) => c.id === spec.clusterId) : undefined;
  const offline = row.status === 'offline';
  const charts: MetricKey[] = ['cpu', 'ram', 'netDown', 'netUp', 'disk', ...(row.temp != null ? (['temp'] as MetricKey[]) : [])];
  const runningContainers = services.containers.filter((c) => c.running).length;

  return (
    <main className="mx-auto flex w-full max-w-[1500px] flex-col gap-4" aria-labelledby="server-title">
      {/* Identity */}
      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 items-start gap-3.5">
          <DistroIcon distro={row.distro} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 id="server-title" className="truncate text-xl font-semibold tracking-tight text-text-primary">
                {row.name}
              </h1>
              <span
                className={cn(
                  'inline-flex h-5 items-center gap-1.5 rounded-md border px-1.5 text-[11px] font-medium',
                  row.status === 'online' ? 'border-success/25 text-success' : row.status === 'degraded' ? 'border-warn/30 text-warn' : 'border-crit/30 text-crit',
                )}
              >
                <StatusDot status={row.status} className="size-1.5 [&>span]:size-1.5" />
                {STATUS_LABEL[row.status]}
              </span>
              {!connected && <Badge tone="warn">Live stream disconnected</Badge>}
              {stale && <Badge tone="neutral">Telemetry stale</Badge>}
            </div>
            <p className="mt-1 text-sm text-text-muted">
              {row.categoryLabel}
              {row.parentName && (
                <>
                  {' '}
                  on{' '}
                  <Link to={`/servers/${encodeURIComponent(row.parentId!)}`} className="text-text-secondary underline decoration-surface-border underline-offset-2 hover:text-text-primary hover:decoration-current">
                    {row.parentName}
                  </Link>
                </>
              )}
              {cluster && <> · {cluster.name}</>}
              {spec.description && <> · {spec.description}</>}
            </p>
            <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
              <Fact label="OS">{distroLabel(row.distro)}</Fact>
              <Fact label="Host" mono copy={spec.hostname}>
                {spec.hostname || spec.id}
              </Fact>
              <Fact label="IP" mono copy={spec.ip}>
                {spec.ip || '—'}
              </Fact>
              {site && (
                <Fact label="Site">
                  <Link to={`/servers?site=${site.id}`} className="hover:underline">{site.name}</Link>
                </Fact>
              )}
              {spec.location && <Fact label="Location">{spec.location}</Fact>}
              <Fact label="Uptime">{offline ? '—' : formatUptimeShort(server.uptimeSeconds)}</Fact>
              <Fact label="Last seen">{server.lastSeen ? relativeTime(server.lastSeen) : 'never'}</Fact>
            </dl>
          </div>
        </div>
        {operate && <HostMenu host={operate} />}
      </header>

      <ActiveIncidents host={spec.id} />

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiTile
          label="CPU"
          value={offline ? '—' : Math.round(row.cpu)}
          unit={offline ? undefined : '%'}
          tone={tone(toneFor('cpu', offline ? null : row.cpu))}
          sub={`${row.cores} cores · load ${server.load.toFixed(2)}`}
          visual={<Meter value={offline ? null : row.cpu} kind="cpu" label="CPU" className="[&>span:last-child]:hidden" />}
        />
        <KpiTile
          label="Memory"
          value={offline ? '—' : Math.round(row.ramPct)}
          unit={offline ? undefined : '%'}
          tone={tone(toneFor('ram', offline ? null : row.ramPct))}
          sub={`${formatCapacity(row.ramUsedGb)} of ${formatCapacity(row.ramTotalGb)}`}
          visual={<Meter value={offline ? null : row.ramPct} kind="ram" label="Memory" className="[&>span:last-child]:hidden" />}
        />
        <KpiTile
          label="Disk"
          value={row.diskTotalGb > 0 ? Math.round(row.diskPct) : '—'}
          unit={row.diskTotalGb > 0 ? '%' : undefined}
          tone={tone(toneFor('disk', row.diskTotalGb > 0 ? row.diskPct : null))}
          sub={`${formatCapacity(row.diskUsedGb)} of ${formatCapacity(row.diskTotalGb)}`}
          visual={<Meter value={row.diskTotalGb > 0 ? row.diskPct : null} kind="disk" label="Disk" className="[&>span:last-child]:hidden" />}
        />
        <KpiTile label="Network in" value={offline ? '—' : formatRate(row.netDown).split(' ')[0]} unit={offline ? undefined : formatRate(row.netDown).split(' ')[1]} sub={`${formatRate(row.netUp)} out`} />
        <KpiTile
          label="Temperature"
          value={row.temp == null || offline ? '—' : Math.round(row.temp)}
          unit={row.temp == null || offline ? undefined : '°C'}
          tone={tone(toneFor('temp', offline ? null : row.temp))}
          sub={row.temp == null ? (row.isVirtual ? 'Guests report no sensors' : 'No sensor reported') : `${server.sensors?.filter((s) => s.available).length ?? 0} sensors live`}
        />
        <KpiTile
          label="Health"
          value={Math.round(server.health)}
          unit="/ 100"
          tone={server.health < 60 ? 'crit' : server.health < 80 ? 'warn' : 'default'}
          sub={`${REACH_META[server.reachability]?.label ?? server.reachability} · ${server.processes.toLocaleString()} processes`}
        />
      </div>

      {/* Metrics */}
      <section aria-labelledby="metrics-title" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 id="metrics-title" className="eyebrow">
            Metrics
          </h2>
          <span className="text-xs text-text-muted">{TIME_RANGES.find((r) => r.value === range)?.long} · change the window in the top bar</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {charts.map((key) => (
            <Panel
              key={key}
              title={METRIC_DEFS[key].label}
              meta={currentValue(key, row)}
              bodyClassName="px-2 pt-1 pb-2"
              actions={
                <Tooltip content="Compare in Metrics">
                  <Link
                    to={`/explore?metric=${key}&hosts=${encodeURIComponent(encodeURIComponent(spec.id))}&range=${range}`}
                    aria-label={`Compare ${METRIC_DEFS[key].label.toLowerCase()} in Metrics`}
                    className="flex size-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <ChartLine className="size-3.5" />
                  </Link>
                </Tooltip>
              }
            >
              <MetricChart server={server} metric={key} range={range} height={168} />
            </Panel>
          ))}
        </div>
      </section>

      {guests.length > 0 && (
        <Panel id="guests" title="Guests" meta={`${guests.length} on this host`} flush>
          <HostTable rows={guests} compact columnVisibility={GUEST_COLUMNS} initialSort={[{ id: 'host', desc: false }]} />
        </Panel>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          id="workloads"
          title="Containers"
          meta={servicesLoading ? 'loading' : services.containers.length ? `${runningContainers} of ${services.containers.length} running` : undefined}
          flush
        >
          {servicesLoading ? (
            <div className="p-4">
              <Skeleton className="h-28" />
            </div>
          ) : services.containers.length ? (
            <ul className="divide-y divide-surface-border/70">
              {services.containers.map((c) => {
                const known = operate?.containers.find((x) => x.name === c.name);
                return (
                <li key={c.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5">
                  <Box className="size-3.5 shrink-0 text-text-muted" aria-hidden="true" />
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate text-[13px] font-medium text-text-primary">{c.name}</p>
                    <p className="truncate font-mono text-[11px] text-text-faint">{c.image}</p>
                  </div>
                  {c.ports?.[0] && <span className="hidden font-mono text-[11px] text-text-muted sm:inline">{c.ports[0]}</span>}
                  <span className={cn('inline-flex items-center gap-1.5 text-xs', c.running ? 'text-text-secondary' : 'text-text-faint')}>
                    <span className={cn('size-1.5 rounded-full', c.running ? 'bg-success' : 'bg-text-faint')} aria-hidden="true" />
                    {c.running ? 'Running' : 'Stopped'}
                  </span>
                  <Tooltip content="Logs">
                    <Link
                      to={containerLogsPath(spec.hostname, c.name)}
                      aria-label={`Logs of ${c.name}`}
                      className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <ScrollText className="size-3.5" />
                    </Link>
                  </Tooltip>
                  {operate && known && <ContainerMenu host={operate} container={known} />}
                </li>
                );
              })}
            </ul>
          ) : (
            <Empty copy={spec.profile.containers > 0 ? 'A container count is reported, but the container inventory is not available yet.' : 'No containers run on this host.'} />
          )}
        </Panel>

        <Panel
          id="activity"
          title="Events"
          meta={events.length ? `${events.length} recent` : undefined}
          flush
          actions={
            <Tooltip content="Refresh events">
              <button
                type="button"
                onClick={() => void refetchEvents()}
                className="flex size-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                aria-label="Refresh events"
              >
                <RefreshCw className="size-3.5" />
              </button>
            </Tooltip>
          }
        >
          {eventsLoading ? (
            <div className="p-4">
              <Skeleton className="h-28" />
            </div>
          ) : events.length ? (
            <ul className="divide-y divide-surface-border/70">
              {events.slice(0, 8).map((event) => (
                <EventItem key={event.id} event={event} />
              ))}
            </ul>
          ) : (
            <Empty copy="No recent events for this host." />
          )}
        </Panel>
      </div>

      {operate && (
        <div className="grid gap-4 empty:hidden xl:grid-cols-2">
          <ServicesPanel host={operate} />
          <RecentActions host={operate.key} now={now} />
        </div>
      )}

      <HostLogs serverId={spec.id} hostname={spec.hostname} />

      <Panel id="system" title="System" flush>
        <dl className="grid sm:grid-cols-2 xl:grid-cols-4">
          <Spec label="Processor">{spec.cpuModel || '—'}</Spec>
          <Spec label="Cores">{spec.cpuCores || '—'}</Spec>
          <Spec label="Memory">{formatCapacity(spec.ramTotalGb)}</Spec>
          <Spec label="Storage">{formatCapacity(spec.diskTotalGb)}</Spec>
          <Spec label="Operating system">{spec.os || '—'}</Spec>
          <Spec label="Platform">{row.platform}</Spec>
          <Spec label="Capabilities">
            {spec.capabilities?.length ? spec.capabilities.map((c) => CAPABILITY_META[c]?.label ?? c).join(', ') : 'None reported'}
          </Spec>
          <Spec label="Node ID" mono>
            {spec.serverId}
          </Spec>
        </dl>
      </Panel>

      <HardwareTelemetry sensors={server.sensors ?? []} />
    </main>
  );
}

function RecentActions({ host, now }: { host: string; now: number }) {
  const { data } = useOperations({ host }, 8);
  const rows = data?.pages[0].rows ?? [];
  if (rows.length === 0) return null;
  return (
    <Panel id="actions" title="Actions" meta="most recent" flush actions={<Link to="/runbooks?tab=actions" className="text-xs text-text-muted hover:text-text-primary">All hosts</Link>}>
      <OperationList operations={rows} now={now} host={false} />
    </Panel>
  );
}

function tone(t: 'ok' | 'warn' | 'crit') {
  return t === 'ok' ? 'default' : t;
}

function currentValue(key: MetricKey, row: NonNullable<ReturnType<typeof toHostRows>[number]>): ReactNode {
  if (row.status === 'offline') return 'offline';
  const value = key === 'cpu' ? row.cpu : key === 'ram' ? row.ramPct : key === 'disk' ? row.diskPct : key === 'temp' ? row.temp : key === 'netDown' ? row.netDown : row.netUp;
  if (value == null) return undefined;
  const text = key === 'netDown' || key === 'netUp' ? formatRate(value) : key === 'temp' ? `${Math.round(value)}°C` : `${Math.round(value)}%`;
  const kind = key === 'temp' ? 'temp' : key === 'cpu' || key === 'ram' || key === 'disk' ? key : null;
  return <span className={kind ? TONE_TEXT[toneFor(kind, value)] : undefined}>now {text}</span>;
}

function Fact({ label, children, mono, copy }: { label: string; children: ReactNode; mono?: boolean; copy?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group flex min-w-0 items-center gap-1.5">
      <dt className="text-text-faint">{label}</dt>
      <dd className={cn('flex min-w-0 items-center gap-1.5 text-text-secondary', mono && 'font-mono')}>
      <span className="truncate">{children}</span>
      {copy && navigator.clipboard && (
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(copy).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
          aria-label={`Copy ${label}`}
          className="flex size-4 items-center justify-center rounded-xs text-text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:text-text-primary focus-visible:opacity-100"
        >
          {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
        </button>
      )}
      </dd>
    </div>
  );
}

function Spec({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0 border-b border-surface-border/70 px-4 py-2.5 sm:[&:nth-last-child(-n+2)]:border-b-0 xl:[&:nth-last-child(-n+4)]:border-b-0">
      <dt className="text-2xs font-medium tracking-[0.04em] text-text-faint uppercase">{label}</dt>
      <dd className={cn('mt-0.5 truncate text-[13px] text-text-primary', mono && 'font-mono text-xs')} title={typeof children === 'string' ? children : undefined}>
        {children}
      </dd>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="space-y-4" aria-busy="true">
      <Skeleton className="h-16 w-80" />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-[116px]" />
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-56" />
        ))}
      </div>
    </div>
  );
}

function MessageState({ title, body }: { title: string; body: string }) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-3 py-24 text-center">
      <Activity className="size-8 text-text-muted" />
      <h1 className="text-lg font-semibold text-text-primary">{title}</h1>
      <p className="text-sm text-text-muted">{body}</p>
      <Link to="/servers" className="mt-2 inline-flex h-8 items-center rounded-lg bg-accent px-3 text-xs font-medium text-on-accent">
        Back to fleet
      </Link>
    </div>
  );
}

function Empty({ copy }: { copy: string }) {
  return <p className="px-6 py-10 text-center text-sm text-text-muted">{copy}</p>;
}

function EventItem({ event }: { event: Notification }) {
  return (
    <li className="flex items-start gap-2.5 px-4 py-2.5">
      <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', SEVERITY_META[event.severity].dot)} role="img" aria-label={SEVERITY_META[event.severity].label} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] text-text-primary">{event.title}</p>
        <p className="mt-0.5 line-clamp-2 text-xs text-text-muted">{event.message}</p>
      </div>
      <time className="shrink-0 pt-0.5 text-[11px] text-text-faint tabular" dateTime={new Date(event.timestamp).toISOString()} title={new Date(event.timestamp).toLocaleString()}>
        {relativeTime(event.timestamp)}
      </time>
    </li>
  );
}
