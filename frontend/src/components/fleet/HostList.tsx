import { Link } from 'react-router-dom';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { StatusDot } from '@/components/ui/Status';
import { Meter } from '@/components/mission/Meter';
import type { HostRow } from '@/lib/fleetModel';
import { cn } from '@/lib/utils';

/** Phone-sized host list: one tappable row per host with three meters. */
export function HostList({ rows, className, emptyMessage = 'No hosts match these filters.' }: { rows: HostRow[]; className?: string; emptyMessage?: string }) {
  if (rows.length === 0) return <p className={cn('px-4 py-10 text-center text-sm text-text-muted', className)}>{emptyMessage}</p>;
  return (
    <ul className={cn('divide-y divide-surface-border/70', className)}>
      {rows.map((r) => (
        <li key={r.id}>
          <Link
            to={`/servers/${encodeURIComponent(r.id)}`}
            className="flex flex-col gap-2 px-4 py-3 transition-colors active:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-hidden"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <DistroIcon distro={r.distro} size="sm" />
              <div className="min-w-0 flex-1 leading-tight">
                <div className="truncate text-[13px] font-medium text-text-primary">{r.name}</div>
                <div className="truncate text-[11px] text-text-faint">
                  {r.isVirtual ? `${r.categoryLabel} on ${r.parentName}` : r.platform}
                  {r.ip && <span className="font-mono"> · {r.ip}</span>}
                </div>
              </div>
              <StatusDot status={r.status} className="size-2 [&>span]:size-2" />
            </div>
            {r.status !== 'offline' && (
              <div className="grid grid-cols-3 gap-3 pl-[30px]">
                <MiniMeter label="CPU">
                  <Meter value={r.cpu} kind="cpu" label={`${r.name} CPU`} />
                </MiniMeter>
                <MiniMeter label="Mem">
                  <Meter value={r.ramPct} kind="ram" label={`${r.name} memory`} />
                </MiniMeter>
                <MiniMeter label="Disk">
                  <Meter value={r.diskTotalGb > 0 ? r.diskPct : null} kind="disk" label={`${r.name} disk`} />
                </MiniMeter>
              </div>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function MiniMeter({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-0.5 text-2xs text-text-faint uppercase">{label}</div>
      {children}
    </div>
  );
}
