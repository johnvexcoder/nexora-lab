import { cn } from '@/lib/utils';
import type { Severity } from '@/types';

export function StatusDot({
  status,
  className,
  pulse,
}: {
  status: string;
  className?: string;
  pulse?: boolean;
}) {
  const color =
    status === 'online' ? 'bg-success'
      : status === 'degraded' ? 'bg-warn'
        : status === 'offline' ? 'bg-crit'
          : 'bg-text-muted';

  // Steady dots read calmer; only problems pulse unless a caller opts in.
  const shouldPulse = pulse ?? (status === 'offline' || status === 'degraded');

  return (
    <span className={cn('relative flex h-2.5 w-2.5', className)}>
      {shouldPulse && (
        <span className={cn('absolute inline-flex h-full w-full rounded-full opacity-60 animate-ping [animation-duration:2s]', color)} />
      )}
      <span className={cn('relative inline-flex h-2.5 w-2.5 rounded-full', color)} />
    </span>
  );
}

export function ReachDot({ reachability }: { reachability: string }) {
  const color =
    reachability === 'accessible' ? 'bg-success'
      : reachability === 'degraded' ? 'bg-warn'
        : reachability === 'unreachable' ? 'bg-crit'
          : 'bg-text-muted';
  return <span className={cn('h-2 w-2 rounded-full', color)} />;
}

export function SeverityDot({ severity }: { severity: Severity }) {
  const color =
    severity === 'critical' ? 'bg-crit' : severity === 'warning' ? 'bg-warn' : severity === 'success' ? 'bg-accent' : 'bg-info';
  return <span className={cn('mt-1 h-2 w-2 shrink-0 rounded-full', color)} />;
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      data-loading=""
      className={cn(
        'animate-pulse rounded-lg bg-surface-active/60',
        className,
      )}
    />
  );
}
