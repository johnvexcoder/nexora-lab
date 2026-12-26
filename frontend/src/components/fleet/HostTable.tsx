import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ExpandedState,
  type Row,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, ChevronRight } from 'lucide-react';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { StatusDot } from '@/components/ui/Status';
import { Sparkline } from '@/components/ui/Sparkline';
import { Meter } from '@/components/mission/Meter';
import { distroLabel } from '@/lib/distro';
import {
  TONE_TEXT,
  formatCapacity,
  formatRate,
  formatUptimeShort,
  severityScore,
  toneFor,
  type HostRow,
} from '@/lib/fleetModel';
import { cn } from '@/lib/utils';

export type HostColumnId = 'host' | 'status' | 'type' | 'os' | 'ip' | 'cpu' | 'ram' | 'disk' | 'temp' | 'net' | 'uptime' | 'trend';

/** Column catalogue for the column picker; `host` is always shown. */
export const HOST_COLUMNS: Array<{ id: HostColumnId; label: string }> = [
  { id: 'status', label: 'Status' },
  { id: 'type', label: 'Type' },
  { id: 'os', label: 'Operating system' },
  { id: 'ip', label: 'Address' },
  { id: 'cpu', label: 'CPU' },
  { id: 'ram', label: 'Memory' },
  { id: 'disk', label: 'Disk' },
  { id: 'temp', label: 'Temperature' },
  { id: 'net', label: 'Network' },
  { id: 'uptime', label: 'Uptime' },
  { id: 'trend', label: 'CPU trend' },
];

/** Tree rows for TanStack: a row's children are the hosts that name it as parent. */
export type HostNode = HostRow & { subRows?: HostNode[] };

export function buildHostTree(rows: HostRow[]): HostNode[] {
  const ids = new Set(rows.map((r) => r.id));
  const children = new Map<string, HostNode[]>();
  const roots: HostNode[] = [];
  const nodes = rows.map((r) => ({ ...r }) as HostNode);
  for (const n of nodes) {
    if (n.parentId && ids.has(n.parentId)) {
      const list = children.get(n.parentId) ?? [];
      list.push(n);
      children.set(n.parentId, list);
    } else {
      roots.push(n);
    }
  }
  for (const n of nodes) {
    const kids = children.get(n.id);
    if (kids) n.subRows = kids;
  }
  return roots;
}

const VIRTUALIZE_AT = 120;
const STATUS_LABEL = { online: 'Online', degraded: 'Degraded', offline: 'Offline' } as const;
const col = createColumnHelper<HostNode>();

function Header({ label, align }: { label: string; align?: 'right' }) {
  return <span className={cn('truncate', align === 'right' && 'text-right')}>{label}</span>;
}

export function HostTable({
  rows,
  tree = false,
  compact = false,
  limit,
  columnVisibility,
  initialSort = [{ id: 'status', desc: true }],
  contextIds,
  className,
  emptyMessage = 'No hosts match these filters.',
}: {
  rows: HostRow[];
  /** Nest guests under their parent host. */
  tree?: boolean;
  /** One-line rows for embedding in other surfaces. */
  compact?: boolean;
  limit?: number;
  columnVisibility?: VisibilityState;
  initialSort?: SortingState;
  /** Rows kept only to show where a match lives in the tree; rendered dimmed. */
  contextIds?: ReadonlySet<string>;
  className?: string;
  emptyMessage?: string;
}) {
  const navigate = useNavigate();
  const [sorting, setSorting] = useState<SortingState>(initialSort);
  const [expanded, setExpanded] = useState<ExpandedState>(true);

  const data = useMemo<HostNode[]>(() => (tree ? buildHostTree(rows) : rows), [rows, tree]);

  const columns = useMemo(
    () => [
      col.accessor('name', {
        id: 'host',
        header: () => <Header label="Host" />,
        sortingFn: 'alphanumeric',
        cell: ({ row }) => <HostCell row={row} tree={tree} compact={compact} />,
        meta: { width: undefined },
      }),
      col.accessor((r) => severityScore(r), {
        id: 'status',
        header: () => <Header label="Status" />,
        sortDescFirst: true,
        cell: ({ row }) => (
          <span className="flex items-center gap-2 text-xs text-text-secondary">
            <StatusDot status={row.original.status} className="size-2 [&>span]:size-2" />
            {STATUS_LABEL[row.original.status]}
          </span>
        ),
        meta: { width: 104 },
      }),
      col.accessor('categoryLabel', {
        id: 'type',
        header: () => <Header label="Type" />,
        cell: (c) => <span className="truncate text-xs text-text-secondary" title={c.row.original.platform}>{c.getValue()}</span>,
        meta: { width: 120 },
      }),
      col.accessor((r) => distroLabel(r.distro), {
        id: 'os',
        header: () => <Header label="OS" />,
        cell: (c) => <span className="block truncate text-xs text-text-secondary" title={c.row.original.os}>{c.getValue()}</span>,
        meta: { width: 168 },
      }),
      col.accessor('ip', {
        id: 'ip',
        header: () => <Header label="Address" />,
        sortingFn: (a, b) => ipKey(a.original.ip) - ipKey(b.original.ip),
        cell: (c) => <span className="font-mono text-xs text-text-secondary">{c.getValue() || '—'}</span>,
        meta: { width: 120 },
      }),
      col.accessor('cpu', {
        id: 'cpu',
        header: () => <Header label="CPU" />,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) =>
          r.status === 'offline' ? <Dash /> : <Meter value={r.cpu} kind="cpu" label={`${r.name} CPU`} title={`${r.cores} cores · load ${r.load.toFixed(2)}`} />,
        meta: { width: 124 },
      }),
      col.accessor('ramPct', {
        id: 'ram',
        header: () => <Header label="Memory" />,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) =>
          r.status === 'offline' ? <Dash /> : <Meter value={r.ramPct} kind="ram" label={`${r.name} memory`} title={`${formatCapacity(r.ramUsedGb)} of ${formatCapacity(r.ramTotalGb)}`} />,
        meta: { width: 124 },
      }),
      col.accessor('diskPct', {
        id: 'disk',
        header: () => <Header label="Disk" />,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) => (
          <Meter value={r.diskTotalGb > 0 ? r.diskPct : null} kind="disk" label={`${r.name} disk`} title={`${formatCapacity(r.diskUsedGb)} of ${formatCapacity(r.diskTotalGb)}`} />
        ),
        meta: { width: 124 },
      }),
      col.accessor((r) => r.temp ?? -1, {
        id: 'temp',
        header: () => <Header label="Temp" align="right" />,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) =>
          r.temp == null || r.status === 'offline' ? (
            <Dash right />
          ) : (
            <span className={cn('block text-right text-xs tabular', TONE_TEXT[toneFor('temp', r.temp)])}>{Math.round(r.temp)}°C</span>
          ),
        meta: { width: 64, align: 'right' },
      }),
      col.accessor((r) => r.netDown + r.netUp, {
        id: 'net',
        header: () => <Header label="Network" align="right" />,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) =>
          r.status === 'offline' ? (
            <Dash right />
          ) : (
            <span className="flex flex-col items-end text-[11px] leading-tight tabular text-text-secondary" title={`In ${formatRate(r.netDown)} · Out ${formatRate(r.netUp)}`}>
              <span><span className="text-text-faint">↓</span> {formatRate(r.netDown)}</span>
              {!compact && <span><span className="text-text-faint">↑</span> {formatRate(r.netUp)}</span>}
            </span>
          ),
        meta: { width: 92, align: 'right' },
      }),
      col.accessor('uptimeSeconds', {
        id: 'uptime',
        header: () => <Header label="Uptime" align="right" />,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) =>
          r.status === 'offline' ? <Dash right /> : <span className="block text-right text-xs tabular text-text-secondary">{formatUptimeShort(r.uptimeSeconds)}</span>,
        meta: { width: 80, align: 'right' },
      }),
      col.display({
        id: 'trend',
        header: () => <Header label="CPU trend" />,
        cell: ({ row: { original: r } }) =>
          r.status === 'offline' || (r.history?.cpu?.length ?? 0) < 2 ? (
            <Dash />
          ) : (
            <div className="w-full max-w-24" aria-hidden="true">
              <Sparkline data={r.history.cpu.slice(-36)} height={18} min={0} max={100} color="rgb(var(--series-1))" id={`trend-${r.id}`} />
            </div>
          ),
        meta: { width: 112 },
      }),
    ],
    [tree, compact],
  );

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table is not compiler-memoizable; this component opts out
  const table = useReactTable({
    data,
    columns,
    state: { sorting, expanded, columnVisibility },
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    getSubRows: (r) => r.subRows,
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    enableSortingRemoval: false,
  });

  const allRows = table.getRowModel().rows;
  const visibleRows = limit ? allRows.slice(0, limit) : allRows;
  const leafColumns = table.getVisibleLeafColumns();
  const minWidth = leafColumns.reduce((sum, c) => sum + ((c.columnDef.meta as ColMeta)?.width ?? 240), 0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtual = visibleRows.length > VIRTUALIZE_AT;
  const rowHeight = compact ? 36 : 48;
  const virtualizer = useVirtualizer({
    count: virtual ? visibleRows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });
  const items = virtual ? virtualizer.getVirtualItems() : [];
  const padTop = virtual && items.length ? items[0].start : 0;
  const padBottom = virtual && items.length ? virtualizer.getTotalSize() - items[items.length - 1].end : 0;
  const renderRows = virtual ? items.map((i) => visibleRows[i.index]) : visibleRows;

  return (
    <div ref={scrollRef} className={cn('overflow-x-auto', virtual && 'max-h-[72vh] overflow-y-auto', className)}>
      <table className="w-full table-fixed border-collapse text-left" style={{ minWidth }}>
        <colgroup>
          {leafColumns.map((c) => (
            <col key={c.id} style={{ width: (c.columnDef.meta as ColMeta)?.width }} />
          ))}
        </colgroup>
        <thead className={cn(virtual && 'sticky top-0 z-10 bg-surface')}>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id} className="border-b border-surface-border">
              {hg.headers.map((h) => {
                const sorted = h.column.getIsSorted();
                const right = (h.column.columnDef.meta as ColMeta)?.align === 'right';
                return (
                  <th
                    key={h.id}
                    scope="col"
                    aria-sort={sorted ? (sorted === 'desc' ? 'descending' : 'ascending') : undefined}
                    className="h-8 px-3 text-2xs font-medium tracking-[0.04em] text-text-muted uppercase first:pl-4 last:pr-4"
                  >
                    {h.column.getCanSort() ? (
                      <button
                        type="button"
                        onClick={h.column.getToggleSortingHandler()}
                        className={cn(
                          'group inline-flex max-w-full items-center gap-1 rounded-xs uppercase hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
                          right && 'flex-row-reverse float-right',
                          sorted && 'text-text-primary',
                        )}
                      >
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        {sorted === 'desc' ? <ArrowDown className="size-3" /> : sorted === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3 opacity-0 group-hover:opacity-40" />}
                      </button>
                    ) : (
                      flexRender(h.column.columnDef.header, h.getContext())
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {padTop > 0 && (
            <tr aria-hidden="true">
              <td style={{ height: padTop }} colSpan={leafColumns.length} />
            </tr>
          )}
          {renderRows.map((row) => {
            const context = contextIds?.has(row.id);
            return (
              <tr
                key={row.id}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('a,button')) return;
                  navigate(`/servers/${encodeURIComponent(row.original.id)}`);
                }}
                className={cn(
                  'cursor-pointer border-b border-surface-border/70 transition-colors last:border-b-0 hover:bg-surface-hover/60',
                  context && 'opacity-50',
                )}
                style={{ height: rowHeight } as CSSProperties}
              >
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className="truncate px-3 first:pl-4 last:pr-4">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            );
          })}
          {padBottom > 0 && (
            <tr aria-hidden="true">
              <td style={{ height: padBottom }} colSpan={leafColumns.length} />
            </tr>
          )}
          {visibleRows.length === 0 && (
            <tr>
              <td colSpan={leafColumns.length} className="px-4 py-10 text-center text-sm text-text-muted">
                {emptyMessage}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

type ColMeta = { width?: number; align?: 'right' } | undefined;

function Dash({ right }: { right?: boolean }) {
  return <span className={cn('block text-xs text-text-faint', right && 'text-right')}>—</span>;
}

function ipKey(ip: string): number {
  const parts = (ip || '').split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p))) return Number.MAX_SAFE_INTEGER;
  return ((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3];
}

function HostCell({ row, tree, compact }: { row: Row<HostNode>; tree: boolean; compact: boolean }) {
  const r = row.original;
  const canExpand = row.getCanExpand();
  const secondary = r.isVirtual && !tree ? `on ${r.parentName} · ${r.hostname}` : r.hostname;
  return (
    <div className="flex min-w-0 items-center gap-2.5" style={{ paddingLeft: tree ? row.depth * 20 : 0 }}>
      {tree &&
        (canExpand ? (
          <button
            type="button"
            onClick={row.getToggleExpandedHandler()}
            aria-label={row.getIsExpanded() ? `Collapse ${r.name}` : `Expand ${r.name}`}
            aria-expanded={row.getIsExpanded()}
            className="-ml-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-text-muted hover:bg-surface-active hover:text-text-primary"
          >
            <ChevronRight className={cn('size-3.5 transition-transform', row.getIsExpanded() && 'rotate-90')} />
          </button>
        ) : (
          <span className="-ml-1 size-5 shrink-0" aria-hidden="true" />
        ))}
      <DistroIcon distro={r.distro} size={compact ? 'xs' : 'sm'} />
      <div className="min-w-0 leading-tight">
        <Link
          to={`/servers/${encodeURIComponent(r.id)}`}
          className="block truncate text-[13px] font-medium text-text-primary decoration-text-faint underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
        >
          {r.name}
        </Link>
        {!compact && <span className="block truncate text-[11px] text-text-faint">{secondary}</span>}
      </div>
    </div>
  );
}
