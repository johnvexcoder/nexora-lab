import { Link } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { Panel } from '@/components/mission/Panel';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { THRESHOLDS, type AttentionItem } from '@/lib/fleetModel';
import { cn } from '@/lib/utils';

export function AttentionPanel({ items, className }: { items: AttentionItem[]; className?: string }) {
  const crit = items.filter((i) => i.severity === 'crit').length;
  return (
    <Panel
      id="attention"
      title="Needs attention"
      meta={items.length > 0 ? `${items.length} host${items.length === 1 ? '' : 's'}${crit ? ` · ${crit} critical` : ''}` : undefined}
      flush
      className={className}
      footer={
        <span title="Warning / critical thresholds">
          Thresholds: CPU {THRESHOLDS.cpu.warn}/{THRESHOLDS.cpu.crit}% · Mem {THRESHOLDS.ram.warn}/{THRESHOLDS.ram.crit}% · Disk {THRESHOLDS.disk.warn}/
          {THRESHOLDS.disk.crit}% · Temp {THRESHOLDS.temp.warn}/{THRESHOLDS.temp.crit}°C
        </span>
      }
    >
      {items.length === 0 ? (
        <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
          <CheckCircle2 className="size-5 text-success" aria-hidden="true" />
          <p className="text-sm font-medium text-text-primary">All systems nominal</p>
          <p className="text-xs text-text-muted">Every host is reachable and within its thresholds.</p>
        </div>
      ) : (
        <ul className="divide-y divide-surface-border/70">
          {items.slice(0, 7).map(({ row, severity, reasons }) => (
            <li key={row.id}>
              <Link
                to={`/servers/${encodeURIComponent(row.id)}`}
                className="flex items-start gap-2.5 px-4 py-2.5 transition-colors hover:bg-surface-hover/60 focus-visible:bg-surface-hover focus-visible:outline-hidden"
              >
                <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', severity === 'crit' ? 'bg-crit' : 'bg-warn')} role="img" aria-label={severity === 'crit' ? 'Critical' : 'Warning'} />
                <DistroIcon distro={row.distro} size="xs" className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-text-primary">{row.name}</div>
                  <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs">
                    {reasons.map((r) => (
                      <span key={r} className={severity === 'crit' ? 'text-crit' : 'text-warn'}>
                        {r}
                      </span>
                    ))}
                  </div>
                </div>
              </Link>
            </li>
          ))}
          {items.length > 7 && (
            <li className="px-4 py-2 text-xs text-text-muted">
              <Link to="/servers?status=attention" className="hover:text-text-primary">
                +{items.length - 7} more in Fleet
              </Link>
            </li>
          )}
        </ul>
      )}
    </Panel>
  );
}
