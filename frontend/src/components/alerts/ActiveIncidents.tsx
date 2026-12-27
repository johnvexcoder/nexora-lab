import { Link } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { Panel } from '@/components/mission/Panel';
import { useAlertAction, useIncidents } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { useAuthStore } from '@/store/auth';
import { IncidentRow } from './IncidentRow';
import { Problem } from './parts';

/** What is wrong right now, for the overview or one host. Takes no room when nothing is. */
export function ActiveIncidents({ host, limit = 5 }: { host?: string; limit?: number }) {
  const now = useClock(10_000).getTime();
  const { data, isPlaceholderData } = useIncidents({ status: 'active', ...(host && { host }) });
  const canRespond = useAuthStore((s) => s.has)('alerts.respond');
  const acknowledge = useAlertAction((id: number) => endpoints.alerts.act(id, 'acknowledge'));

  // The last host's incidents say nothing about this one
  if (!data || isPlaceholderData || data.incidents.length === 0) return null;
  const sorted = [...data.incidents.filter((i) => i.status === 'open'), ...data.incidents.filter((i) => i.status !== 'open')];
  return (
    <Panel
      id="active-incidents"
      title="Active incidents"
      meta={String(sorted.length)}
      flush
      actions={
        <Link to={host ? `/alerts?host=${encodeURIComponent(host)}` : '/alerts'} className="rounded-sm px-1 text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          {host ? 'All of this host' : 'All alerts'}
        </Link>
      }
    >
      <Problem error={acknowledge.error} />
      <ul className="divide-y divide-surface-border/70">
        {sorted.slice(0, limit).map((i) => (
          <IncidentRow key={i.id} incident={i} now={now} onAcknowledge={canRespond ? (id) => acknowledge.mutate(id) : undefined} busy={acknowledge.isPending} />
        ))}
      </ul>
      {sorted.length > limit && <p className="border-t border-surface-border px-4 py-2 text-xs text-text-muted">and {sorted.length - limit} more</p>}
    </Panel>
  );
}
