import { Gauge } from 'lucide-react';
import { DashboardPanel } from './DashboardPanel';
import type { FleetResources } from '@/lib/fleet';

const RING_COLORS = {
  cpu: 'rgb(var(--series-1))',
  ram: 'rgb(var(--series-2))',
  storage: 'rgb(var(--series-4))',
};

function ResourceRing({
  value,
  label,
  color,
}: {
  value: number | null;
  label: string;
  color: string;
}) {
  const size = 84;
  const stroke = 7;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const known = value != null && Number.isFinite(value);
  const clamped = known ? Math.min(100, Math.max(0, value)) : 0;
  const offset = known ? circumference - (clamped / 100) * circumference : circumference;

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="rgb(var(--surface-active))" strokeWidth={stroke} />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={known ? color : 'rgb(var(--text-faint))'}
            strokeWidth={stroke}
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray="100 100"
            strokeDashoffset={(offset / circumference) * 100}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          {known ? (
            <span className="tabular text-lg font-semibold tracking-tight text-text-primary">{Math.round(clamped)}<span className="text-[11px] font-normal text-text-muted">%</span></span>
          ) : (
            <span className="tabular text-lg font-semibold text-text-muted">—</span>
          )}
        </div>
      </div>
      <span className="eyebrow">{label}</span>
    </div>
  );
}

export function SystemResourcesPanel({ resources }: { resources: FleetResources }) {
  return (
    <DashboardPanel icon={<Gauge className="h-4 w-4" />} title="System Resources">
      <div className="flex items-start justify-around">
        <ResourceRing value={resources.cpu} label="CPU" color={RING_COLORS.cpu} />
        <ResourceRing value={resources.ram} label="RAM" color={RING_COLORS.ram} />
        <ResourceRing value={resources.storagePct} label="Storage" color={RING_COLORS.storage} />
      </div>
      {(resources.cpu == null && resources.ram == null && resources.storagePct == null) && (
        <p className="mt-3 text-center text-[11px] text-text-muted">Storage telemetry unavailable.</p>
      )}
    </DashboardPanel>
  );
}