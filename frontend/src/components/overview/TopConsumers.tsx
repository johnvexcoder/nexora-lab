import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Panel } from '@/components/mission/Panel';
import { Meter } from '@/components/mission/Meter';
import { Segmented } from '@/components/ui/primitives';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { formatRate, topBy, type HostRow } from '@/lib/fleetModel';

type By = 'cpu' | 'ram' | 'net';

export function TopConsumers({ rows, className }: { rows: HostRow[]; className?: string }) {
  const [by, setBy] = useState<By>('cpu');
  const pick = (r: HostRow) => (by === 'cpu' ? r.cpu : by === 'ram' ? r.ramPct : r.netDown + r.netUp);
  const top = topBy(rows, pick, 5);
  const maxNet = Math.max(1, ...top.map((r) => r.netDown + r.netUp));

  return (
    <Panel
      id="top"
      title="Top consumers"
      flush
      className={className}
      actions={
        <Segmented<By>
          size="sm"
          label="Rank by"
          value={by}
          onValueChange={setBy}
          options={[
            { value: 'cpu', label: 'CPU' },
            { value: 'ram', label: 'Mem' },
            { value: 'net', label: 'Net' },
          ]}
        />
      }
    >
      <ol className="divide-y divide-surface-border/70">
        {top.map((r, i) => (
          <li key={r.id}>
            <Link
              to={`/servers/${encodeURIComponent(r.id)}`}
              className="grid grid-cols-[16px_minmax(0,1fr)_120px] items-center gap-2.5 px-4 py-2 transition-colors hover:bg-surface-hover/60 focus-visible:bg-surface-hover focus-visible:outline-hidden"
            >
              <span className="text-xs text-text-faint tabular">{i + 1}</span>
              <span className="flex min-w-0 items-center gap-2">
                <DistroIcon distro={r.distro} size="xs" />
                <span className="truncate text-[13px] text-text-primary">{r.name}</span>
              </span>
              {by === 'net' ? (
                <span className="flex items-center gap-2">
                  <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-surface-active" aria-hidden="true">
                    <span className="absolute inset-y-0 left-0 rounded-full bg-series-5" style={{ width: `${((r.netDown + r.netUp) / maxNet) * 100}%` }} />
                  </span>
                  <span className="w-16 shrink-0 text-right text-xs text-text-secondary tabular">{formatRate(r.netDown + r.netUp)}</span>
                </span>
              ) : (
                <Meter value={by === 'cpu' ? r.cpu : r.ramPct} kind={by} label={`${r.name} ${by === 'cpu' ? 'CPU' : 'memory'}`} />
              )}
            </Link>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
