import { KpiTile } from '@/components/mission/KpiTile';
import { StatusBar } from '@/components/mission/Meter';
import { Sparkline } from '@/components/ui/Sparkline';
import { TONE_BAR, fleetSeries, formatCapacity, formatRate, toneFor, type FleetTotals, type HostRow } from '@/lib/fleetModel';
import { cn } from '@/lib/utils';

const toneOf = (t: 'ok' | 'warn' | 'crit') => (t === 'ok' ? 'default' : t);

export function OverviewKpis({
  rows,
  totals,
  containers,
  className,
}: {
  rows: HostRow[];
  totals: FleetTotals;
  containers: { running: number; total: number };
  className?: string;
}) {
  const reporting = rows.filter((r) => r.status !== 'offline');
  const physical = rows.filter((r) => !r.isVirtual);
  const cpuSeries = fleetSeries(reporting, 'cpu');
  const ramSeries = fleetSeries(reporting, 'ram');
  const netSeries = fleetSeries(physical.length ? physical : rows, 'netDown', 'sum');
  const cores = physical.reduce((a, r) => a + r.cores, 0);
  const workloads = totals.vms + totals.lxc + containers.total;
  const diskPct = totals.diskTotalGb > 0 ? (totals.diskUsedGb / totals.diskTotalGb) * 100 : null;
  const problems = totals.degraded + totals.offline;

  return (
    <div className={cn('grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6', className)}>
      <KpiTile
        label="Hosts"
        to="/servers"
        value={totals.online}
        unit={`/ ${totals.hosts} online`}
        tone={totals.offline > 0 ? 'crit' : totals.degraded > 0 ? 'warn' : 'default'}
        sub={
          problems > 0 ? (
            <>
              {totals.degraded > 0 && <span className="text-warn">{totals.degraded} degraded</span>}
              {totals.degraded > 0 && totals.offline > 0 && ' · '}
              {totals.offline > 0 && <span className="text-crit">{totals.offline} offline</span>}
            </>
          ) : (
            `${physical.length} physical · ${totals.hosts - physical.length} virtual`
          )
        }
        visual={<StatusBar online={totals.online} degraded={totals.degraded} offline={totals.offline} />}
      />
      <KpiTile
        label="Workloads"
        to="/workloads"
        value={workloads}
        sub={`${totals.vms} VMs · ${totals.lxc} LXC · ${containers.total} containers`}
        visual={
          <div className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-surface-active" aria-hidden="true">
            {workloads > 0 && (
              <>
                <span className="bg-series-2" style={{ width: `${(totals.vms / workloads) * 100}%` }} />
                <span className="bg-series-4" style={{ width: `${(totals.lxc / workloads) * 100}%` }} />
                <span className="bg-series-1" style={{ width: `${(containers.total / workloads) * 100}%` }} />
              </>
            )}
          </div>
        }
      />
      <KpiTile
        label="CPU"
        value={totals.avgCpu == null ? '—' : Math.round(totals.avgCpu)}
        unit={totals.avgCpu == null ? undefined : '% avg'}
        tone={toneOf(toneFor('cpu', totals.avgCpu))}
        sub={`${cores} physical cores`}
        visual={<Trend data={cpuSeries} color="rgb(var(--series-1))" id="kpi-cpu" min={0} />}
      />
      <KpiTile
        label="Memory"
        value={totals.avgRam == null ? '—' : Math.round(totals.avgRam)}
        unit={totals.avgRam == null ? undefined : '% avg'}
        tone={toneOf(toneFor('ram', totals.avgRam))}
        sub={`across ${reporting.length} reporting hosts`}
        visual={<Trend data={ramSeries} color="rgb(var(--series-2))" id="kpi-ram" min={0} />}
      />
      <KpiTile
        label="Storage"
        value={diskPct == null ? '—' : Math.round(diskPct)}
        unit={diskPct == null ? undefined : '% used'}
        tone={toneOf(toneFor('disk', diskPct))}
        sub={`${formatCapacity(totals.diskUsedGb)} of ${formatCapacity(totals.diskTotalGb)}`}
        visual={
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-active" aria-hidden="true">
            <div className={cn('h-full rounded-full', TONE_BAR[toneFor('disk', diskPct)])} style={{ width: `${Math.min(100, diskPct ?? 0)}%` }} />
          </div>
        }
      />
      <KpiTile
        label="Edge traffic"
        value={formatRate(totals.netDown).split(' ')[0]}
        unit={`${formatRate(totals.netDown).split(' ')[1] ?? ''} in`}
        sub={`${formatRate(totals.netUp)} out`}
        visual={<Trend data={netSeries} color="rgb(var(--series-5))" id="kpi-net" />}
      />
    </div>
  );
}

function Trend({ data, color, id, min }: { data: number[]; color: string; id: string; min?: number }) {
  if (data.length < 2) return <div className="h-7" />;
  return (
    <div className="-mx-0.5" aria-hidden="true">
      <Sparkline data={data} height={28} color={color} id={id} min={min} />
    </div>
  );
}
