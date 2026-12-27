import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { formatMoment, formatSpan, incidentPath, listNames } from '@/lib/alerts';
import type { Incident } from '@/types/alerts';
import { SeverityIcon } from './parts';

/** One incident in a list: what, where, since when, and whose it is. */
export function IncidentRow({ incident: i, now, onAcknowledge, busy }: { incident: Incident; now: number; onAcknowledge?: (id: number) => void; busy?: boolean }) {
  const resolved = i.status === 'resolved';
  const facts = [
    // The title names the first host already
    i.hosts.length > 1 && listNames(i.hosts.map((h) => h.name)),
    `${resolved ? '' : 'since '}${formatMoment(i.openedAt, now)}`,
    !resolved && i.alertCount > 1 && `${i.firingCount} of ${i.alertCount} alerts still on`,
    resolved && i.resolvedBy && `closed by ${i.resolvedBy}`,
    i.status === 'acknowledged' && `acknowledged by ${i.acknowledgedBy}`,
  ].filter(Boolean);

  const acknowledge = i.status === 'open' && onAcknowledge && (
    // Above the link that covers the row
    <Button variant="outline" size="xs" className="relative" disabled={busy} onClick={() => onAcknowledge(i.id)}>
      Acknowledge
    </Button>
  );

  return (
    <li className="group relative flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-surface-hover/60">
      <SeverityIcon severity={i.severity} resolved={resolved} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <Link
          to={incidentPath(i.id)}
          className="line-clamp-2 text-[13px] font-medium break-words text-text-primary after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset"
        >
          {i.title}
        </Link>
        <p className="mt-0.5 text-xs text-text-muted">{facts.join(' · ')}</p>
        {acknowledge && <div className="mt-2 sm:hidden">{acknowledge}</div>}
      </div>
      {acknowledge && <div className="hidden sm:block">{acknowledge}</div>}
      <span className="w-20 shrink-0 pt-0.5 text-right text-xs text-text-secondary tabular">{formatSpan((i.resolvedAt ?? now) - i.openedAt)}</span>
    </li>
  );
}
