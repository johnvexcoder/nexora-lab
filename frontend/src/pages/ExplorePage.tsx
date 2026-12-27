import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChartLine, Check, ScrollText, TriangleAlert, ZoomOut } from 'lucide-react';
import { ExplorerChart, type PlottedHost } from '@/components/charts/ExplorerChart';
import { CustomWindow, TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { ApiError } from '@/api/client';
import { EmptyState, ErrorState, ForbiddenState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useAvailableRanges, useMetricsCatalog, useMetricsQuery, useUsual } from '@/hooks/useMetrics';
import { canBeUnusual, formatSpan } from '@/lib/alerts';
import {
  alignBand,
  assignSlots,
  defaultHosts,
  EMPTY_SLOTS,
  formatDelta,
  formatMetric,
  formatSlots,
  formatStep,
  formatWindow,
  isComparable,
  MAX_PLOTTED,
  parseCustomWindow,
  parseSlots,
  toggleSlot,
  type Slots,
} from '@/lib/explorer';
import { fieldFilter } from '@/lib/logQuery';
import { logsPath } from '@/lib/logs';
import { cn } from '@/lib/utils';
import { TIME_RANGES, useTimeRange } from '@/store/timeRange';
import type { HistoryMetric, HistoryRange, MetricsCatalog, MetricSeries, UnusualPeriod, UsualResult } from '@/types';

/** Beyond this one point covers so much that a usual range says little. */
const USUAL_MAX_MS = 30 * 86_400_000;
const NO_PERIODS: UnusualPeriod[] = [];

type SortKey = 'name' | 'avg' | 'min' | 'max' | 'last' | 'delta';

const FALLBACK_METRICS: Array<{ key: HistoryMetric; label: string }> = [{ key: 'cpu', label: 'CPU' }];

export default function ExplorePage() {
  const [params, setParams] = useSearchParams();
  const range = useTimeRange((s) => s.range);
  const { data: catalog } = useMetricsCatalog();
  const ranges = useAvailableRanges();
  const wide = useMediaQuery('(min-width: 1024px)');
  // On touch screens a drag over the chart has to scroll the page
  const canDrag = useMediaQuery('(pointer: fine)');
  const [hovered, setHovered] = useState<string | null>(null);

  const metrics = catalog?.metrics ?? FALLBACK_METRICS;
  const metric = metrics.find((m) => m.key === params.get('metric'))?.key ?? (catalog ? metrics[0].key : ((params.get('metric') as HistoryMetric | null) ?? 'cpu'));
  const agg = params.get('agg') === 'max' ? 'max' : 'avg';
  const compare = params.get('compare') === '1';
  const custom = parseCustomWindow(params.get('from'), params.get('to'));

  const query = useMetricsQuery(metric, agg, { range, custom }, compare);
  const { data, isPlaceholderData } = query;

  function update(changes: Record<string, string | null>, replace = true) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace },
    );
  }

  // Default hosts are picked once per question, not on every refresh, so lines
  // don't swap places while someone is reading them.
  const question = `${metric}|${agg}|${custom ? `${custom.from}-${custom.to}` : range}`;
  const [auto, setAuto] = useState<{ question: string; slots: Slots }>({ question: '', slots: EMPTY_SLOTS });
  if (data && !isPlaceholderData && auto.question !== question) {
    setAuto({ question, slots: assignSlots(auto.slots, defaultHosts(metric, data.series)) });
  }

  const chosen = parseSlots(params.get('hosts'));
  const slots = chosen ?? auto.slots;

  const previousById = useMemo(() => {
    const current = new Map(data?.series.map((s) => [s.hostId, s]));
    return new Map(data?.previous?.series.filter((s) => current.has(s.hostId) && isComparable(current.get(s.hostId)!, s)).map((s) => [s.hostId, s]));
  }, [data]);
  const slotKey = formatSlots(slots);
  const plotted = useMemo<PlottedHost[]>(() => {
    const byId = new Map(data?.series.map((s) => [s.hostId, s]));
    return (parseSlots(slotKey) ?? EMPTY_SLOTS).flatMap((id, slot) => {
      const series = id === null ? undefined : byId.get(id);
      return series ? [{ hostId: series.hostId, name: series.name, slot, values: series.values, previous: previousById.get(series.hostId)?.values ?? null }] : [];
    });
  }, [data, previousById, slotKey]);

  // Peaks lie above the usual range by nature: it is made of averages
  const canBand = agg === 'avg' && canBeUnusual(metric) && data !== undefined && data.to - data.from <= USUAL_MAX_MS;
  const single = plotted.length === 1 ? plotted[0] : null;
  const usual = useUsual(data, plotted.map((h) => h.hostId), single?.hostId ?? null, canBand && !isPlaceholderData);
  const judged = canBand && usual.data?.metric === metric ? usual.data : undefined;
  const [singleId, singleSlot] = [single?.hostId, single?.slot];
  const band = useMemo(() => {
    // Two sets of context behind one line are too many
    const range = data && singleId !== undefined && !compare ? alignBand(judged, data, singleId) : null;
    return range && singleSlot !== undefined ? { slot: singleSlot, ...range } : null;
  }, [data, judged, singleId, singleSlot, compare]);
  const shade = (singleId !== undefined && judged?.hosts.find((h) => h.hostId === singleId)?.periods) || NO_PERIODS;

  // A host that left the fleet must not hold a colour slot hostage
  const seated = data ? slots.map((id) => (plotted.some((p) => p.hostId === id) ? id : null)) : slots;
  const toggle = (id: string) => update({ hosts: formatSlots(toggleSlot(seated, id)) });

  const label = metrics.find((m) => m.key === metric)?.label ?? 'Metric';
  const hasData = data?.series.some((s) => s.stats.avg !== null) ?? false;
  const windowText = custom ? formatWindow(custom.from, custom.to) : (TIME_RANGES.find((r) => r.value === range)?.long ?? '');

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Metrics"
        actions={
          <Link to={logsPath(plotted.length > 0 ? fieldFilter('host', ...plotted.map((h) => h.name)) : '', custom ?? { range })} className={TOOLBAR_BUTTON}>
            <ScrollText className="size-3.5" aria-hidden="true" />
            Logs of this window
          </Link>
        }
      >
        <StoreLine catalog={catalog} />
      </PageHeader>

      {data?.degraded && !isPlaceholderData && (
        <p role="status" className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-xs text-text-secondary">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-warn" aria-hidden="true" />
          VictoriaMetrics is not answering, so this window shows the 5-minute averages kept on this server. Older or finer detail returns when it does.
        </p>
      )}

      {/* Filters scope everything below them */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <Segmented<HistoryRange>
            label="Time range"
            value={custom ? ('' as HistoryRange) : range}
            // The URL is written, not the store: the store follows it, and the
            // fixed window has to go in the same step
            onValueChange={(r) => update({ range: r, from: null, to: null })}
            options={ranges.map((r) => ({ value: r.value, label: r.label, title: r.long }))}
            className="shrink-0"
          />
          <CustomWindow key={question} active={custom !== null} canDrag={canDrag} from={custom?.from ?? data?.from} to={custom?.to ?? data?.to} onApply={(from, to) => update({ from: String(from), to: String(to) }, false)} />
          {custom && (
            <button type="button" onClick={() => update({ from: null, to: null })} className={TOOLBAR_BUTTON}>
              <ZoomOut className="size-3.5" aria-hidden="true" />
              Back to {range}
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 lg:ml-auto">
          <Segmented<'avg' | 'max'>
            label="Value per point"
            value={agg}
            onValueChange={(v) => update({ agg: v === 'avg' ? null : v })}
            options={[
              { value: 'avg', label: 'Average', title: 'Average of the samples behind each point' },
              { value: 'max', label: 'Peak', title: 'Highest sample behind each point' },
            ]}
          />
          <button type="button" aria-pressed={compare} onClick={() => update({ compare: compare ? null : '1' })} className={cn(TOOLBAR_BUTTON, compare && 'bg-surface-active text-text-primary')}>
            {compare && <Check className="size-3.5" aria-hidden="true" />}
            Compare to before
          </button>
        </div>
      </div>
      <div className="no-scrollbar -mx-4 -mt-2 flex items-center gap-1 overflow-x-auto px-4 sm:mx-0 sm:px-0" role="group" aria-label="Metric">
        {metrics.map((m) => (
          <button
            key={m.key}
            type="button"
            aria-pressed={metric === m.key}
            onClick={() => update({ metric: m.key })}
            className={cn(
              'flex h-7 shrink-0 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
              metric === m.key ? 'bg-surface-active text-text-primary' : 'text-text-muted hover:bg-surface-hover hover:text-text-primary',
            )}
          >
            {m.label}
          </button>
        ))}
      </div>

      {query.isError && !data && query.error instanceof ApiError && query.error.status === 403 ? (
        <ForbiddenState title="Metrics need sign-in" copy="Sign in with an account that is allowed to view hosts." />
      ) : query.isError && !data ? (
        <ErrorState
          title={query.error.message === 'outside_retention' ? 'No history that far back' : 'Unable to load metrics'}
          copy={
            query.error.message === 'outside_retention'
              ? `This server keeps ${catalog?.store.retentionDays ?? 30} days of history. Pick a more recent window.`
              : 'Nexora could not read the metrics history. Try again, and check the Core service if this persists.'
          }
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : !data ? (
        <div className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-[400px]" />
          <Skeleton className="h-64" />
        </div>
      ) : data.series.length === 0 ? (
        <EmptyState title="No hosts yet" copy="Connect a hypervisor or install the agent on a machine, and its metrics show up here." icon={<ChartLine className="h-6 w-6" aria-hidden="true" />} />
      ) : (
        <>
          <Panel
            id="explorer"
            title={`${label}, ${agg === 'max' ? 'peak' : 'average'} per ${formatStep(data.stepMs)}`}
            meta={<span className="hidden sm:inline">{windowText}</span>}
            className={cn('transition-opacity', isPlaceholderData && 'opacity-60')}
            bodyClassName="px-2 pt-3 pb-2"
          >
            {plotted.length > 0 && (
              <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pb-1 text-xs text-text-secondary" aria-label="Legend">
                {plotted.map((h) => (
                  <li key={h.hostId} className="flex min-w-0 items-center gap-1.5" onMouseEnter={() => setHovered(h.hostId)} onMouseLeave={() => setHovered(null)}>
                    <LineKey slot={h.slot} />
                    <span className="truncate">{h.name}</span>
                  </li>
                ))}
                {band && (
                  <li className="flex items-center gap-1.5 text-text-muted">
                    <span className="h-2.5 w-4 rounded-[2px]" style={{ background: `rgb(var(--series-${band.slot + 1}) / 0.2)` }} aria-hidden="true" />
                    Usual range
                  </li>
                )}
                {compare && data.previous && (
                  <li className="flex items-center gap-1.5 text-text-muted">
                    {previousById.size > 0 ? (
                      <>
                        <span className="w-4 border-t-2 border-dashed border-text-muted" aria-hidden="true" />
                        {formatWindow(data.previous.from, data.previous.to)}
                      </>
                    ) : (
                      'Not enough history before this window to compare'
                    )}
                  </li>
                )}
              </ul>
            )}
            {plotted.length > 0 && hasData ? (
              <ExplorerChart
                result={data}
                hosts={plotted}
                directLabels={wide}
                height={wide ? 360 : 280}
                highlight={hovered}
                band={band}
                shade={shade}
                label={`${label} of ${plotted.map((h) => h.name).join(', ')}. ${windowText}. The table below has the same figures.`}
                onSelectRange={
                  canDrag
                    ? (from, to) => {
                        if (to - from >= 60_000) update({ from: String(from), to: String(to) }, false);
                      }
                    : undefined
                }
              />
            ) : (
              <p className="flex h-[280px] items-center justify-center px-6 text-center text-sm text-text-muted">
                {hasData ? 'Pick a host in the table to plot it.' : `No ${label.toLowerCase()} was recorded in this window.`}
              </p>
            )}
            {judged && plotted.length > 0 && hasData && <Unusual metric={metric} usual={judged} plotted={plotted} from={data.from} to={data.to} onOpen={(from, to) => update({ from: String(from), to: String(to) }, false)} />}
          </Panel>

          <HostStats
            metric={metric}
            series={data.series}
            previous={data.previous ? previousById : null}
            slots={seated}
            onToggle={toggle}
            onHover={setHovered}
            onReset={chosen ? () => update({ hosts: null }) : undefined}
          />
        </>
      )}
    </div>
  );
}

const SHOWN = 4;

/** When the plotted hosts were outside their usual range. */
function Unusual({ metric, usual, plotted, from, to, onOpen }: { metric: HistoryMetric; usual: UsualResult; plotted: PlottedHost[]; from: number; to: number; onOpen: (from: number, to: number) => void }) {
  const known = usual.hosts.filter((h) => h.known);
  const found = known
    .flatMap((h) => h.periods.map((p) => ({ ...p, host: plotted.find((x) => x.hostId === h.hostId) })))
    .filter((p) => p.host !== undefined && p.to > from)
    .sort((a, b) => b.from - a.from);
  return (
    <div className="mx-2 mt-2 border-t border-surface-border pt-2.5 pb-1 text-xs text-text-muted">
      {found.length > 0 && (
        <ul className="mb-1.5 flex flex-col gap-1">
          {found.slice(0, SHOWN).map((p) => {
            const lead = Math.max(30 * 60_000, p.to - p.from);
            return (
              <li key={`${p.host!.hostId}-${p.from}`} className="flex flex-wrap items-center gap-x-1.5">
                <LineKey slot={p.host!.slot} />
                <button
                  type="button"
                  onClick={() => onOpen(p.from - lead, Math.max(p.to, Math.min(p.to + lead, to)))}
                  className="rounded-xs text-left text-text-secondary decoration-text-faint underline-offset-4 hover:text-text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {p.host!.name} was {p.direction} its usual range for {formatSpan(p.to - p.from)}, {p.direction === 'above' ? 'up' : 'down'} to {formatMetric(metric, p.value)}
                </button>
                <span className="tabular">{formatWindow(p.from, p.to)}</span>
              </li>
            );
          })}
          {found.length > SHOWN && <li>and {found.length - SHOWN} more times</li>}
        </ul>
      )}
      <p>
        {known.length === 0
          ? 'Not enough history yet to know what is usual. It takes three days.'
          : `${found.length === 0 ? 'Nothing unusual. ' : ''}${plotted.length === 1 ? 'Usual' : 'Plot a single host to see its usual range. Usual'} is what a host did around the same time of day in the ${usual.days} days before.`}
      </p>
    </div>
  );
}

function LineKey({ slot }: { slot: number }) {
  return <span className="h-0.5 w-4 shrink-0 rounded-full" style={{ background: `rgb(var(--series-${slot + 1}))` }} aria-hidden="true" />;
}

/** Where the history lives and how far back it goes. */
function StoreLine({ catalog }: { catalog: MetricsCatalog | undefined }) {
  if (!catalog) return <>History of every host, side by side</>;
  const { store } = catalog;
  if (store.kind === 'local') {
    return (
      <>
        Kept on this server: {store.rawHours} hours in full, {store.rollupDays} days as 5-minute averages
      </>
    );
  }
  return (
    <>
      Kept in VictoriaMetrics for {store.retentionDays} days
      {!store.healthy && <span className="text-warn"> · not reachable right now, {store.pendingRows.toLocaleString()} samples waiting</span>}
    </>
  );
}

function HostStats({
  metric,
  series,
  previous,
  slots,
  onToggle,
  onHover,
  onReset,
}: {
  metric: HistoryMetric;
  series: MetricSeries[];
  previous: Map<string, MetricSeries> | null;
  slots: Slots;
  onToggle: (id: string) => void;
  onHover: (id: string | null) => void;
  onReset?: () => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean } | null>(null);
  // Low availability is what needs attention; for everything else it's the top
  const active = sort ?? { key: 'avg' as const, desc: metric !== 'up' };
  const full = !slots.includes(null);

  const columns: Array<{ key: SortKey; label: string; className?: string }> = [
    { key: 'name', label: 'Host' },
    { key: 'avg', label: 'Average' },
    { key: 'min', label: 'Lowest', className: 'hidden md:table-cell' },
    { key: 'max', label: 'Peak', className: previous ? 'hidden sm:table-cell' : undefined },
    { key: 'last', label: 'Latest', className: 'hidden sm:table-cell' },
    ...(previous ? [{ key: 'delta' as const, label: 'Vs. before' }] : []),
  ];

  const rows = useMemo(() => {
    const value = (s: MetricSeries): number | string | null => {
      if (active.key === 'name') return s.name.toLowerCase();
      if (active.key !== 'delta') return s.stats[active.key];
      const before = previous?.get(s.hostId)?.stats.avg ?? null;
      return s.stats.avg === null || before === null ? null : s.stats.avg - before;
    };
    return [...series].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      if (av === null || bv === null) return av === bv ? a.name.localeCompare(b.name) : av === null ? 1 : -1;
      const order = av < bv ? -1 : av > bv ? 1 : 0;
      return (active.desc ? -order : order) || a.name.localeCompare(b.name);
    });
  }, [series, previous, active.key, active.desc]);

  return (
    <Panel
      id="explorer-hosts"
      flush
      title="Hosts"
      meta={`${slots.filter(Boolean).length} of ${series.length} plotted${full ? `, ${MAX_PLOTTED} at most` : ''}`}
      actions={
        onReset && (
          <button type="button" onClick={onReset} className="rounded-md px-2 py-1 text-xs font-medium text-text-muted hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
            Reset selection
          </button>
        )
      }
    >
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-surface-border">
            <th scope="col" className="w-10 pl-4">
              <span className="sr-only">Plotted</span>
            </th>
            {columns.map((c) => {
              const on = active.key === c.key;
              const numeric = c.key !== 'name';
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={on ? (active.desc ? 'descending' : 'ascending') : undefined}
                  className={cn('h-8 px-2 text-2xs font-medium tracking-[0.04em] text-text-muted uppercase last:pr-4 sm:px-3', numeric && 'text-right', c.className)}
                >
                  <button
                    type="button"
                    onClick={() => setSort({ key: c.key, desc: on ? !active.desc : numeric })}
                    className={cn(
                      'group inline-flex items-center gap-1 rounded-xs whitespace-nowrap uppercase hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
                      numeric && 'flex-row-reverse',
                      on && 'text-text-primary',
                    )}
                  >
                    {c.label}
                    {on ? active.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" /> : <ArrowDown className="size-3 opacity-0 group-hover:opacity-40" />}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const slot = slots.indexOf(s.hostId);
            const on = slot !== -1;
            const blocked = !on && full;
            return (
              <tr
                key={s.hostId}
                onMouseEnter={on ? () => onHover(s.hostId) : undefined}
                onMouseLeave={on ? () => onHover(null) : undefined}
                className="h-10 border-b border-surface-border/70 transition-colors last:border-b-0 hover:bg-surface-hover/60"
              >
                <td className="pl-4">
                  <label className={cn('flex size-6 items-center', blocked ? 'cursor-not-allowed' : 'cursor-pointer')} title={blocked ? `Up to ${MAX_PLOTTED} hosts can be plotted. Clear one first.` : undefined}>
                    <input type="checkbox" checked={on} disabled={blocked} onChange={() => onToggle(s.hostId)} aria-label={`Plot ${s.name}`} className="peer sr-only" />
                    <span
                      aria-hidden="true"
                      className="flex size-4 items-center justify-center rounded-sm border border-surface-border bg-surface-input text-white peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-disabled:opacity-40"
                      style={on ? { background: `rgb(var(--series-${slot + 1}))`, borderColor: 'transparent' } : undefined}
                    >
                      {on && <Check className="size-3" strokeWidth={3} />}
                    </span>
                  </label>
                </td>
                <td className="max-w-0 truncate px-2 sm:px-3">
                  <Link to={`/servers/${encodeURIComponent(s.hostId)}`} className="text-[13px] font-medium text-text-primary decoration-text-faint underline-offset-2 hover:underline">
                    {s.name}
                  </Link>
                </td>
                <Stat strong>{formatMetric(metric, s.stats.avg)}</Stat>
                <Stat className="hidden md:table-cell">{formatMetric(metric, s.stats.min)}</Stat>
                <Stat className={previous ? 'hidden sm:table-cell' : undefined}>{formatMetric(metric, s.stats.max)}</Stat>
                <Stat className="hidden sm:table-cell">{formatMetric(metric, s.stats.last)}</Stat>
                {previous && <Stat>{formatDelta(metric, s.stats.avg, previous.get(s.hostId)?.stats.avg ?? null)}</Stat>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}

function Stat({ children, strong, className }: { children: string; strong?: boolean; className?: string }) {
  return (
    <td className={cn('w-24 px-2 text-right text-xs whitespace-nowrap tabular last:pr-4 sm:w-32 sm:px-3', strong ? 'text-text-primary' : 'text-text-secondary', children === '—' && 'text-text-faint', className)}>
      {children}
    </td>
  );
}
