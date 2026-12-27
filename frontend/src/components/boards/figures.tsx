import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { StatusBar, Meter } from '@/components/mission/Meter';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { Sparkline } from '@/components/ui/Sparkline';
import { useIncidents } from '@/hooks/useAlerts';
import { usePlaces } from '@/hooks/useBoards';
import { addable, CALC_LABEL, combine, isMetric, pickHosts, readMetric, recent, showValue, splitValue, SUBJECT_LABEL, titleOf } from '@/lib/boards';
import { THRESHOLDS, TONE_BAR, topBy, toneFor, type HostRow, type MetricKind, type Tone } from '@/lib/fleetModel';
import { cn } from '@/lib/utils';
import type { BoardMetric, WidgetOf } from '@/types/boards';
import { Frame, Hint, Loading } from './Frame';
import { useHosts, useScene } from './scene';

const kindOf = (metric: BoardMetric): MetricKind | null => (metric in THRESHOLDS ? (metric as MetricKind) : null);
const toneOf = (metric: BoardMetric, value: number | null): Tone => { const kind = kindOf(metric); return kind ? toneFor(kind, value) : 'ok'; };
const TONE_VALUE: Record<Tone, string> = { ok: 'text-text-primary', warn: 'text-warn', crit: 'text-crit' };

/** A figure as large as its box allows, with a word on where it comes from. */
function Big({ label, value, unit, sub, tone = 'ok', beside, below }: { label: string; value: ReactNode; unit?: string; sub?: ReactNode; tone?: Tone; beside?: ReactNode; below?: ReactNode }) {
  return (
    <Frame>
      <div className="flex h-full min-w-0 flex-col" style={{ containerType: 'size' }}>
        <h3 className="truncate text-xs font-medium text-text-secondary">{label}</h3>
        <div className="flex min-h-0 flex-1 items-center gap-4">
          <div className="flex min-w-0 shrink-0 items-baseline gap-1">
            <span className={cn('leading-none font-semibold tracking-tight tabular', TONE_VALUE[tone])} style={{ fontSize: 'clamp(1.375rem, min(16cqw, 36cqh), 6rem)' }}>
              {value}
            </span>
            {unit && <span className="text-text-muted" style={{ fontSize: 'clamp(0.75rem, min(6cqw, 13cqh), 1.75rem)' }}>{unit}</span>}
          </div>
          {beside && <div className="ml-auto hidden min-w-0 flex-1 @min-[13rem]:block">{beside}</div>}
        </div>
        {/* A low box keeps the figure and leaves out the rest */}
        {below && <div className="mb-1.5 hidden [@container(min-height:5rem)]:block">{below}</div>}
        {sub && <p className="hidden truncate text-xs text-text-muted [@container(min-height:3.6rem)]:block">{sub}</p>}
      </div>
    </Frame>
  );
}

export function StatWidget({ widget }: { widget: WidgetOf<'stat'> }) {
  const { show } = widget.options;
  if (isMetric(show)) return <MetricStat widget={widget} metric={show} />;
  if (show === 'incidents') return <IncidentStat widget={widget} />;
  if (show === 'containers') return <ContainerStat widget={widget} />;
  return <HostStat widget={widget} guests={show === 'guests'} />;
}

function MetricStat({ widget, metric }: { widget: WidgetOf<'stat'>; metric: BoardMetric }) {
  const { calc, hosts: refs, trend } = widget.options;
  const { ready } = useScene();
  const picked = useHosts(refs);
  const rows = calc === 'sum' && metric.startsWith('net') ? addable(picked, refs.length === 0) : picked;
  const figure = combine(rows, metric, calc);
  const line = trend ? recent(rows.filter((r) => r.status !== 'offline'), metric, calc, figure.from) : [];
  const { value, unit } = splitValue(metric, figure.value);
  const sub = !ready
    ? 'Waiting for data'
    : figure.count === 0
      ? picked.length === 0 ? 'No such host' : 'Nothing reports it'
      : figure.from
        ? figure.from.name
        : `${calc === 'sum' ? 'All together' : CALC_LABEL[calc]}, ${figure.count} hosts`;
  return <Big label={titleOf(widget)} value={value} unit={unit} tone={toneOf(metric, figure.value)} sub={sub} beside={line.length > 2 && <Sparkline data={line} height={34} color="rgb(var(--text-muted))" />} />;
}

function HostStat({ widget, guests }: { widget: WidgetOf<'stat'>; guests: boolean }) {
  const { ready } = useScene();
  const picked = useHosts(widget.options.hosts);
  const rows = guests ? picked.filter((r) => r.isVirtual) : picked;
  const count = (status: HostRow['status']) => rows.filter((r) => r.status === status).length;
  const [online, degraded, offline] = [count('online'), count('degraded'), count('offline')];
  const troubled = [offline > 0 && `${offline} offline`, degraded > 0 && `${degraded} degraded`].filter(Boolean).join(', ');
  return (
    <Big
      label={guests && !widget.title ? SUBJECT_LABEL.guests : titleOf(widget)}
      value={ready ? online + degraded : '—'}
      unit={ready ? `of ${rows.length}` : ''}
      tone={offline > 0 ? 'crit' : degraded > 0 ? 'warn' : 'ok'}
      sub={ready ? troubled || 'All there' : 'Waiting for data'}
      below={<StatusBar online={online} degraded={degraded} offline={offline} />}
    />
  );
}

function ContainerStat({ widget }: { widget: WidgetOf<'stat'> }) {
  const { values, hosts, ready } = useScene();
  const places = usePlaces().hosts;
  const keys = new Set(pickHosts(widget.options.hosts, values, hosts).map((h) => h.key));
  const all = ready ? places?.filter((h) => keys.has(h.key)).flatMap((h) => h.containers) : undefined;
  const running = all?.filter((c) => c.running) ?? [];
  const sick = running.filter((c) => c.health === 'unhealthy').length;
  const stopped = (all?.length ?? 0) - running.length;
  return (
    <Big
      label={titleOf(widget)}
      value={all ? running.length : '—'}
      unit={all ? `of ${all.length}` : ''}
      tone={sick > 0 ? 'warn' : 'ok'}
      sub={!all ? 'Waiting for data' : [sick > 0 && `${sick} unhealthy`, stopped > 0 && `${stopped} stopped`].filter(Boolean).join(', ') || 'All running'}
      below={<StatusBar online={running.length - sick} degraded={sick} offline={0} />}
    />
  );
}

function IncidentStat({ widget }: { widget: WidgetOf<'stat'> }) {
  const { data, isError } = useIncidents({ status: 'active' });
  const keys = new Set(useHosts(widget.options.hosts).map((h) => h.key));
  const list = data?.incidents.filter((i) => widget.options.hosts.length === 0 || i.hosts.some((h) => keys.has(h.key)));
  const critical = list?.filter((i) => i.severity === 'critical').length ?? 0;
  const taken = list?.filter((i) => i.status === 'acknowledged').length ?? 0;
  return (
    <Big
      label={titleOf(widget)}
      value={list?.length ?? '—'}
      tone={critical > 0 ? 'crit' : list && list.length > taken ? 'warn' : 'ok'}
      sub={!list ? (isError ? 'Not available' : 'Waiting for data') : list.length === 0 ? 'Nothing is wrong' : [critical > 0 && `${critical} critical`, taken > 0 && `${taken} acknowledged`].filter(Boolean).join(', ') || 'Nobody has taken them yet'}
    />
  );
}

/* ── Gauge ──────────────────────────────────────────────────────────── */

const RADIUS = 42;
const SWEEP = 270;
const LENGTH = 2 * Math.PI * RADIUS * (SWEEP / 360);

export function GaugeWidget({ widget }: { widget: WidgetOf<'gauge'> }) {
  const { metric, calc, hosts: refs } = widget.options;
  const rows = useHosts(refs);
  const { ready } = useScene();
  const figure = combine(rows, metric, calc);
  const { value, unit } = splitValue(metric, figure.value);
  const tone = toneOf(metric, figure.value);
  const share = Math.min(1, Math.max(0, (figure.value ?? 0) / 100));
  const label = titleOf(widget);
  const about = !ready ? '' : figure.from ? figure.from.name : figure.count > 0 ? `${CALC_LABEL[calc]}, ${figure.count} hosts` : rows.length === 0 ? 'No such host' : 'Nothing reports it';
  const limit = THRESHOLDS[metric];
  // Where it starts to matter, as gaps in the ring
  const mark = (at: number) => <line key={at} x1={50 + RADIUS - 4.5} x2={50 + RADIUS + 4.5} y1={50} y2={50} transform={`rotate(${135 + (at / 100) * SWEEP} 50 50)`} stroke="rgb(var(--surface))" strokeWidth={1.6} />;

  return (
    <Frame title={label}>
      <div className="flex h-full min-h-0 flex-col items-center">
        <div className="relative min-h-0 w-full flex-1">
          <svg viewBox="0 0 100 88" className="h-full w-full" role="meter" aria-label={`${label}${about ? `, ${about}` : ''}`} aria-valuenow={Math.round(figure.value ?? 0)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={showValue(metric, figure.value)}>
            <circle cx={50} cy={50} r={RADIUS} fill="none" stroke="rgb(var(--surface-active))" strokeWidth={7} strokeLinecap="round" strokeDasharray={`${LENGTH} 999`} transform="rotate(135 50 50)" />
            {figure.value !== null && share > 0.005 && (
              <circle
                cx={50} cy={50} r={RADIUS} fill="none" strokeWidth={7} strokeLinecap="round" transform="rotate(135 50 50)"
                strokeDasharray={`${LENGTH * share} 999`}
                className="transition-[stroke-dasharray] duration-700 ease-out-quint"
                stroke={`rgb(var(--${tone === 'ok' ? 'accent' : tone}))`}
              />
            )}
            {[limit.warn, limit.crit].map(mark)}
            <text x={50} y={56} textAnchor="middle" fontSize={21} fontWeight={600} letterSpacing="-0.02em" fill={`rgb(var(--${tone === 'ok' ? 'text-primary' : tone}))`} className="tabular">
              {value}
              {unit && <tspan fontSize={9} fontWeight={400} dx={1.5} fill="rgb(var(--text-muted))">{unit}</tspan>}
            </text>
          </svg>
        </div>
        <p className="mt-1 max-w-full truncate text-xs text-text-muted">{about}</p>
      </div>
    </Frame>
  );
}

/* ── Ranking ────────────────────────────────────────────────────────── */

export function TopWidget({ widget }: { widget: WidgetOf<'top'> }) {
  const { metric, of, hosts: refs, limit } = widget.options;
  const { ready } = useScene();
  const rows = useHosts(refs);
  const top = useMemo(() => topBy(rows.filter((r) => of === 'all' || r.isVirtual === (of === 'guests')), (r) => readMetric(r, metric), limit), [rows, of, metric, limit]);
  const kind = kindOf(metric);
  const most = Math.max(1e-9, ...top.map((r) => readMetric(r, metric) ?? 0));

  return (
    <Frame title={titleOf(widget)} meta={of === 'all' ? undefined : of === 'hosts' ? 'Physical hosts' : 'VMs and LXC'} flush>
      {!ready ? (
        <div className="p-3.5 pt-0"><Loading /></div>
      ) : top.length === 0 ? (
        <Hint>Nothing reports it.</Hint>
      ) : (
        <ol className="h-full overflow-y-auto pb-1.5">
          {top.map((r, i) => {
            const value = readMetric(r, metric) ?? 0;
            return (
              <li key={r.id}>
                <Link to={`/servers/${encodeURIComponent(r.id)}`} className="grid grid-cols-[14px_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2.5 px-3.5 py-1.5 transition-colors hover:bg-surface-hover/60 focus-visible:bg-surface-hover focus-visible:outline-hidden">
                  <span className="text-xs text-text-faint tabular">{i + 1}</span>
                  <span className="flex min-w-0 items-center gap-2">
                    <DistroIcon distro={r.distro} size="xs" />
                    <span className="truncate text-[13px] text-text-primary">{r.name}</span>
                  </span>
                  {kind && kind !== 'temp' ? (
                    <Meter value={value} kind={kind} label={`${r.name} ${titleOf(widget)}`} />
                  ) : (
                    <span className="flex items-center gap-2">
                      <span className="relative h-1 min-w-6 flex-1 overflow-hidden rounded-full bg-surface-active" aria-hidden="true">
                        <span className={cn('absolute inset-y-0 left-0 rounded-full', TONE_BAR[toneOf(metric, value)])} style={{ width: `${(value / (kind === 'temp' ? 100 : most)) * 100}%` }} />
                      </span>
                      <span className="w-16 shrink-0 text-right text-xs text-text-secondary tabular">{showValue(metric, value)}</span>
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </Frame>
  );
}
