import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

/**
 * KPI tile: eyebrow label, one large tabular value, a quiet sub-line and a
 * visual slot (sparkline, status bar…) pinned to the bottom.
 */
export function KpiTile({
  label,
  value,
  unit,
  sub,
  tone = 'default',
  visual,
  to,
  className,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  sub?: ReactNode;
  tone?: 'default' | 'warn' | 'crit';
  visual?: ReactNode;
  to?: string;
  className?: string;
}) {
  const body = (
    <>
      <div className="eyebrow">{label}</div>
      <div className="mt-1.5 flex items-baseline gap-1">
        <span
          className={cn(
            'text-[22px] leading-none font-semibold tracking-tight tabular',
            tone === 'crit' ? 'text-crit' : tone === 'warn' ? 'text-warn' : 'text-text-primary',
          )}
        >
          {value}
        </span>
        {unit && <span className="text-xs text-text-muted">{unit}</span>}
      </div>
      {sub && <div className="mt-1 truncate text-xs text-text-muted">{sub}</div>}
      {visual && <div className="mt-auto pt-3">{visual}</div>}
    </>
  );

  const cls = cn('card flex min-h-[116px] min-w-0 flex-col p-3.5', to && 'card-hover focus-visible:ring-2 focus-visible:ring-accent', className);
  return to ? (
    <Link to={to} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}
