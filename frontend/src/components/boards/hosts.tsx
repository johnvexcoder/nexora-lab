import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Box, CircleSlash, HeartPulse, PowerOff, ServerOff, Thermometer, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Meter } from '@/components/mission/Meter';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { StatusDot } from '@/components/ui/Status';
import { usePlaces } from '@/hooks/useBoards';
import { useMetricsQuery } from '@/hooks/useMetrics';
import { COLUMN_LABEL, fillRef, formatUptimePercent, readMetric, showValue, slices, splitContainer, titleOf, type BoardHost } from '@/lib/boards';
import { STATUS_META } from '@/lib/constants';
import { formatWindow } from '@/lib/explorer';
import { formatUptimeShort, STATUS_ORDER, TONE_TEXT, toneFor } from '@/lib/fleetModel';
import { cn } from '@/lib/utils';
import { TIME_RANGES } from '@/store/timeRange';
import type { TableColumn, WidgetOf } from '@/types/boards';
import { Frame, Hint, Loading, Trouble } from './Frame';
import { useHost, useHosts, useScene } from './scene';
import { UptimeBar } from './UptimeBar';

const hostPath = (r: BoardHost) => `/servers/${encodeURIComponent(r.id)}`;

/* ── Table ──────────────────────────────────────────────────────────── */

type SortKey = 'name' | TableColumn;

function sortValue(r: BoardHost, key: SortKey): string | number {
  switch (key) {
    case 'name':
      return r.name.toLowerCase();
    case 'status':
      return -STATUS_ORDER[r.status];
    case 'os':
      return r.distro.name.toLowerCase();
    case 'ip':
      return r.ip.split('.').map((n) => n.padStart(3, '0')).join('.');
    case 'uptime':
      return r.uptimeSeconds;
    default:
      return r.status === 'offline' ? -1 : (readMetric(r, key) ?? -1);
  }
}
const LEFT = new Set<SortKey>(['name', 'status', 'os', 'ip']);

export function TableWidget({ widget }: { widget: WidgetOf<'table'> }) {
  const { columns, hosts: refs } = widget.options;
  const { ready } = useScene();
  const rows = useHosts(refs);
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: 'name', down: false });
  const sorted = useMemo(() => {
    const by = (a: BoardHost, b: BoardHost) => {
      const [x, y] = [sortValue(a, sort.key), sortValue(b, sort.key)];
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.down ? -1 : 1) || a.name.localeCompare(b.name);
    };
    return [...rows].sort(by);
  }, [rows, sort]);

  const head = (key: SortKey, label: string) => {
    const on = sort.key === key;
    const Arrow = sort.down ? ArrowDown : ArrowUp;
    return (
      <th key={key} scope="col" aria-sort={on ? (sort.down ? 'descending' : 'ascending') : 'none'} className={cn('sticky top-0 z-10 border-b border-surface-border bg-surface px-3.5 py-1.5 font-normal shadow-[0_-8px_0_rgb(var(--surface))]', LEFT.has(key) ? 'text-left' : 'text-right')}>
        <button type="button" onClick={() => setSort({ key, down: on ? !sort.down : !LEFT.has(key) })} className="eyebrow inline-flex items-center gap-1 rounded-xs hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          {label}
          {on && <Arrow className="size-3" aria-hidden="true" />}
        </button>
      </th>
    );
  };

  return (
    <Frame title={titleOf(widget)} meta={ready ? String(rows.length) : undefined} flush>
      {!ready ? (
        <div className="p-3.5 pt-0"><Loading /></div>
      ) : rows.length === 0 ? (
        <Hint>None of these hosts is there any more.</Hint>
      ) : (
        <div className="h-full overflow-auto">
          <table className="w-full border-separate border-spacing-0 text-[13px]">
            <thead>
              <tr>
                {head('name', 'Host')}
                {columns.map((c) => head(c, COLUMN_LABEL[c]))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id} className="group">
                  <th scope="row" className="border-b border-surface-border/60 px-3.5 py-1.5 text-left font-normal group-last:border-0 group-hover:bg-surface-hover/60">
                    <Link to={hostPath(r)} className="flex min-w-0 items-center gap-2 rounded-xs text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                      <DistroIcon distro={r.distro} size="xs" />
                      <span className="truncate">{r.name}</span>
                    </Link>
                  </th>
                  {columns.map((c) => (
                    <td key={c} className={cn('border-b border-surface-border/60 px-3.5 py-1.5 whitespace-nowrap text-text-secondary group-last:border-0 group-hover:bg-surface-hover/60', !LEFT.has(c) && 'text-right tabular')}>
                      <Cell row={r} column={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Frame>
  );
}

function Cell({ row: r, column }: { row: BoardHost; column: TableColumn }) {
  const off = <span className="text-text-faint">—</span>;
  switch (column) {
    case 'status':
      return (
        <span className="inline-flex items-center gap-2">
          <StatusDot status={r.status} pulse={false} className="size-2 [&>span]:size-2" />
          {STATUS_META[r.status].label}
        </span>
      );
    case 'os':
      return <>{r.os || off}</>;
    case 'ip':
      return <span className="font-mono text-xs">{r.ip || '—'}</span>;
    case 'uptime':
      return r.status === 'offline' ? off : <>{formatUptimeShort(r.uptimeSeconds)}</>;
    case 'cpu':
    case 'ram':
    case 'disk':
      return r.status === 'offline' ? off : <Meter value={readMetric(r, column)} kind={column} label={`${r.name} ${COLUMN_LABEL[column]}`} className="ml-auto w-24" />;
    case 'temp':
      return r.status === 'offline' || r.temp === null ? off : <span className={TONE_TEXT[toneFor('temp', r.temp)]}>{showValue('temp', r.temp)}</span>;
    default:
      return r.status === 'offline' ? off : <>{showValue(column, readMetric(r, column))}</>;
  }
}

/* ── One host ───────────────────────────────────────────────────────── */

export function HostWidget({ widget }: { widget: WidgetOf<'host'> }) {
  const { ready } = useScene();
  const r = useHost(widget.options.host);
  if (r === 'unset') return <Frame title={widget.title || 'Host'}><Hint>No host is picked yet.</Hint></Frame>;
  if (r === 'gone') return <Frame title={widget.title || 'Host'}>{ready ? <Hint>This host is not there any more.</Hint> : <Loading />}</Frame>;
  const off = r.status === 'offline';
  const facts = [
    { label: 'Up for', value: off ? '—' : formatUptimeShort(r.uptimeSeconds) },
    { label: 'Load', value: off ? '—' : showValue('load', r.load) },
    { label: 'In', value: off ? '—' : showValue('netDown', r.netDown) },
    { label: 'Out', value: off ? '—' : showValue('netUp', r.netUp) },
  ];
  return (
    <Frame title={widget.title || undefined}>
      <div className="flex h-full flex-col gap-3 overflow-y-auto">
        <div className="flex min-w-0 items-center gap-3">
          <DistroIcon distro={r.distro} size="lg" />
          <div className="min-w-0 flex-1">
            <Link to={hostPath(r)} className="block truncate rounded-xs text-[15px] font-semibold tracking-tight text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">{r.name}</Link>
            <p className="truncate text-xs text-text-muted">{r.os || r.categoryLabel}{r.ip && <span className="font-mono"> · {r.ip}</span>}</p>
          </div>
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-text-secondary">
            {!off && r.temp !== null && (
              <span className={cn('mr-1.5 flex items-center gap-1 tabular', TONE_TEXT[toneFor('temp', r.temp)])} title="Temperature">
                <Thermometer className="size-3.5" aria-hidden="true" />
                {Math.round(r.temp)}°
              </span>
            )}
            <StatusDot status={r.status} pulse={false} className="size-2 [&>span]:size-2" />
            {STATUS_META[r.status].label}
          </span>
        </div>
        <dl className="flex flex-col gap-2">
          {(['cpu', 'ram', 'disk'] as const).map((m) => (
            <div key={m} className="flex items-center gap-3">
              <dt className="w-16 shrink-0 text-xs text-text-muted">{COLUMN_LABEL[m]}</dt>
              <dd className="min-w-0 flex-1"><Meter value={off ? null : readMetric(r, m)} kind={m} label={`${r.name} ${COLUMN_LABEL[m]}`} /></dd>
            </div>
          ))}
        </dl>
        <dl className="mt-auto grid grid-cols-4 gap-2 border-t border-surface-border/70 pt-2.5">
          {facts.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="truncate text-2xs text-text-muted">{f.label}</dt>
              <dd className="truncate text-xs text-text-primary tabular">{f.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Frame>
  );
}

/* ── One container ──────────────────────────────────────────────────── */

export function ContainerWidget({ widget }: { widget: WidgetOf<'container'> }) {
  const { values } = useScene();
  const { hosts, error } = usePlaces();
  const target = fillRef(widget.options.container, values);
  const { host: key, name } = splitContainer(target);
  const host = hosts?.find((h) => h.key === key);
  const c = host?.containers.find((x) => x.name === name);

  if (!target) return <Frame title={widget.title || 'Container'}><Hint>No container is picked yet.</Hint></Frame>;
  if (!hosts) return <Frame title={widget.title || name}>{error ? <Trouble error={error} /> : <Loading />}</Frame>;

  const state: { icon: LucideIcon; text: string; tone: string } = !host
    ? { icon: CircleSlash, text: 'Its host is gone', tone: 'text-text-muted' }
    : !host.online
      ? { icon: ServerOff, text: 'Its host is offline', tone: 'text-crit' }
      : !c
        ? { icon: CircleSlash, text: 'Not there any more', tone: 'text-text-muted' }
        : !c.running
          ? { icon: PowerOff, text: 'Stopped', tone: 'text-crit' }
          : c.health === 'unhealthy'
            ? { icon: HeartPulse, text: 'Unhealthy', tone: 'text-warn' }
            : { icon: Box, text: c.health === 'healthy' ? 'Healthy' : c.health === 'starting' ? 'Starting' : 'Running', tone: 'text-success' };
  return (
    <Frame>
      <div className="flex h-full min-w-0 flex-col justify-center gap-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl border border-surface-border bg-surface-input', state.tone)}>
            <state.icon className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[15px] font-semibold tracking-tight text-text-primary">{widget.title || name}</h3>
            <p className="truncate text-xs text-text-muted">{widget.title ? `${name} on ` : 'on '}{host?.name ?? key}</p>
          </div>
          <span className={cn('shrink-0 text-xs font-medium', state.tone === 'text-success' ? 'text-text-secondary' : state.tone)}>{state.text}</span>
        </div>
        {c && (
          <p className="truncate font-mono text-[11px] text-text-muted" title={c.image}>
            {c.image}
            {c.ports.length > 0 && ` · ${c.ports.slice(0, 3).join(', ')}`}
          </p>
        )}
      </div>
    </Frame>
  );
}

/* ── Uptime ─────────────────────────────────────────────────────────── */

const CELLS = 40;

export function UptimeWidget({ widget }: { widget: WidgetOf<'uptime'> }) {
  const scene = useScene();
  const range = widget.options.range ?? scene.range;
  const rows = useHosts(widget.options.hosts);
  const { data, error } = useMetricsQuery('up', 'avg', { range, custom: null }, false);
  const list = useMemo(() => {
    const series = new Map(data?.series.map((s) => [s.hostId, s]));
    return rows
      .flatMap((r) => { const s = series.get(r.id); return s ? [{ row: r, percent: s.stats.avg, cells: slices(s.values, data!.from, data!.stepMs, CELLS) }] : []; })
      .sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101) || a.row.name.localeCompare(b.row.name));
  }, [data, rows]);

  return (
    <Frame title={titleOf(widget)} meta={TIME_RANGES.find((r) => r.value === range)?.long} flush>
      {!data || !scene.ready ? (
        <div className="h-full p-3.5 pt-0">{error ? <Trouble error={error} /> : <Loading />}</div>
      ) : list.length === 0 ? (
        <Hint>Nothing was recorded in this time.</Hint>
      ) : (
        <ul className="flex h-full flex-col gap-2.5 overflow-y-auto px-3.5 pb-3.5">
          {list.map(({ row, percent, cells }) => (
            <li key={row.id}>
              <p className="mb-1 flex items-baseline justify-between gap-2 text-xs">
                <Link to={hostPath(row)} className="truncate rounded-xs text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">{row.name}</Link>
                <span className="shrink-0 text-text-secondary tabular">{formatUptimePercent(percent)}</span>
              </p>
              <UptimeBar cells={cells.map((c) => ({ value: c.value, label: formatWindow(c.from, c.to) }))} label={`${row.name} was up ${formatUptimePercent(percent)} of the time`} className="h-3.5" />
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}
