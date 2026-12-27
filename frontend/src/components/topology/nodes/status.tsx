import type { InfraStatus, InfraMetrics } from '@/lib/infrastructure';
import { cn } from '@/lib/utils';
import { STALE_THRESHOLD_MS } from '@/lib/constants';

/**
 * Compact status visuals for topology nodes.
 *
 * Per the design system, status must never rely on color alone: every node
 * button exposes the status in its accessible name, and the `StatusPill`
 * renders a text label next to the color dot whenever space allows.
 */

export interface StatusMeta {
  /** Status dot / accent color. */
  color: string;
  /** Subtle badge background tint for the state. */
  bgColor: string;
  /** Human-readable label (used for accessible names and pills). */
  label: string;
}

export const STATUS_META: Record<InfraStatus, StatusMeta> = {
  online: { color: 'rgb(var(--success))', bgColor: 'rgb(var(--success) / 0.12)', label: 'Online' },
  degraded: { color: 'rgb(var(--warn))', bgColor: 'rgb(var(--warn) / 0.12)', label: 'Degraded' },
  offline: { color: 'rgb(var(--crit))', bgColor: 'rgb(var(--crit) / 0.12)', label: 'Offline' },
  unknown: { color: 'rgb(var(--text-muted))', bgColor: 'rgb(var(--text-muted) / 0.12)', label: 'Unknown' },
  stale: { color: 'rgb(var(--text-muted))', bgColor: 'rgb(var(--text-muted) / 0.12)', label: 'Stale' },
};

export function getStatusMeta(status: InfraStatus): StatusMeta {
  return STATUS_META[status] ?? STATUS_META.unknown;
}

/** Threshold (ms) after which telemetry is considered stale. Matches backend STALE_THRESHOLD_MS. */
export { STALE_THRESHOLD_MS };

/**
 * True when we have observed data for this node at least once. A node that
 * never produced a reading is `unknown` — distinct from `stale` (observed,
 * then aged out). Missing data is never reported as measured.
 */
export function hasObservation(metrics: InfraMetrics | undefined): boolean {
  return Boolean(metrics?.lastSeen);
}

/** Check if previously observed metrics have aged past the stale threshold. */
export function isStale(metrics: InfraMetrics | undefined): boolean {
  if (!metrics?.lastSeen) return false;
  return Date.now() - metrics.lastSeen > STALE_THRESHOLD_MS;
}

/**
 * Compute effective status including staleness/observation:
 *  - never observed      → `unknown`
 *  - observed, aged      → `stale`
 *  - otherwise           → provider-reported status
 */
export function getEffectiveStatus(status: InfraStatus, metrics?: InfraMetrics): InfraStatus {
  if (!hasObservation(metrics)) return 'unknown';
  if (isStale(metrics)) return 'stale';
  return status;
}

export function StatusPill({
  status,
  compact = false,
  className,
  showStale = false,
}: {
  status: InfraStatus;
  /** Dot only — text omitted (status still exposed via the node accessible name). */
  compact?: boolean;
  className?: string;
  /** Show stale indicator overlay when true. */
  showStale?: boolean;
}) {
  const meta = getStatusMeta(status);
  const isStaleStatus = status === 'stale';
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 font-semibold uppercase tracking-wider relative',
        compact ? 'py-px text-[7px] leading-[10px]' : 'py-[1px] text-[8px] leading-[11px]',
        className,
      )}
      style={{ backgroundColor: meta.bgColor, color: meta.color }}
      aria-hidden="true"
    >
      <span
        className={cn(
          'h-[5px] w-[5px] shrink-0 rounded-full',
          isStaleStatus && 'animate-pulse',
        )}
        style={{ backgroundColor: meta.color }}
      />
      {!compact && <span>{meta.label}</span>}
      {showStale && isStaleStatus && (
        <span className="ml-0.5 text-[7px] leading-none animate-pulse" aria-label="Stale data">
          ⏱
        </span>
      )}
    </span>
  );
}