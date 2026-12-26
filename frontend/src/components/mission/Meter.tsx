import { cn } from '@/lib/utils';
import { TONE_BAR, TONE_TEXT, toneFor, type MetricKind } from '@/lib/fleetModel';

/**
 * Inline utilisation meter for table cells and lists. Neutral while healthy so
 * only threshold breaches carry colour.
 */
export function Meter({
  value,
  kind,
  label,
  title,
  className,
}: {
  value: number | null | undefined;
  kind: Exclude<MetricKind, 'temp'>;
  /** Accessible name, e.g. "CPU". */
  label: string;
  /** Native tooltip, e.g. "12.4 GB of 32 GB". */
  title?: string;
  className?: string;
}) {
  if (value == null || !Number.isFinite(value)) {
    return <span className={cn('text-xs text-text-faint', className)}>—</span>;
  }
  const v = Math.max(0, Math.min(100, value));
  const tone = toneFor(kind, v);
  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)} title={title}>
      <span
        role="meter"
        aria-label={label}
        aria-valuenow={Math.round(v)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="relative h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-surface-active"
      >
        <span className={cn('absolute inset-y-0 left-0 rounded-full transition-[width] duration-500', TONE_BAR[tone])} style={{ width: `${v}%` }} />
      </span>
      <span className={cn('w-8 shrink-0 text-right text-xs tabular', TONE_TEXT[tone])}>{Math.round(v)}%</span>
    </div>
  );
}

/** Stacked status bar: online / degraded / offline proportions. */
export function StatusBar({ online, degraded, offline, className }: { online: number; degraded: number; offline: number; className?: string }) {
  const total = online + degraded + offline || 1;
  const seg = (n: number, cls: string) => (n > 0 ? <span className={cls} style={{ width: `${(n / total) * 100}%` }} /> : null);
  return (
    <div
      className={cn('flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-surface-active', className)}
      role="img"
      aria-label={`${online} online, ${degraded} degraded, ${offline} offline`}
    >
      {seg(online, 'bg-success/80')}
      {seg(degraded, 'bg-warn')}
      {seg(offline, 'bg-crit')}
    </div>
  );
}
