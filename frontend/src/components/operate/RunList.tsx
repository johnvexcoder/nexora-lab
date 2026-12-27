import { Link } from 'react-router-dom';
import { formatMoment, formatSpan, listNames } from '@/lib/alerts';
import { describeCause, RUN_STATUS } from '@/lib/operate';
import type { Run } from '@/types/operate';
import { StatusIcon } from './parts';

export function RunList({ runs, now, named = true }: { runs: Run[]; now: number; named?: boolean }) {
  return (
    <ul className="divide-y divide-surface-border/70">
      {runs.map((r) => (
        <li key={r.id} className="relative flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-surface-hover/60">
          <StatusIcon status={RUN_STATUS[r.status]} className="mt-0.5" />
          <div className="min-w-0 flex-1">
            <Link
              to={`/runbooks/runs/${r.id}`}
              className="block truncate text-[13px] font-medium text-text-primary after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset"
            >
              {named ? r.name : RUN_STATUS[r.status].label}
              <span className="font-normal text-text-muted"> on {listNames(r.hosts.map((h) => h.name))}</span>
            </Link>
            <p className="truncate text-xs text-text-muted">{r.message || describeCause(r)}</p>
          </div>
          <span className="shrink-0 pt-0.5 text-right text-xs text-text-secondary tabular">
            {formatMoment(r.createdAt, now)}
            <span className="block text-text-muted">{r.endedAt === null ? (r.status === 'approval' ? 'waiting' : 'running') : formatSpan(r.endedAt - r.createdAt)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
