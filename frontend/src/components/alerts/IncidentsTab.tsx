import { CircleCheck } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { endpoints } from '@/api/endpoints';
import { ApiError } from '@/api/client';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { ErrorState, ForbiddenState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useAlertAction, useAlertRules, useIncidentHistory, useIncidents } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { selectServers, useTelemetryStore } from '@/store/telemetry';
import type { AlertSeverity } from '@/types/alerts';
import { IncidentRow } from './IncidentRow';
import { FIELD, Problem, QuietNote } from './parts';

export function IncidentsTab({ severity, host, onFilter }: { severity: AlertSeverity | null; host: string | null; onFilter: (changes: Record<string, string | null>) => void }) {
  const now = useClock(10_000).getTime();
  const servers = useTelemetryStore(useShallow(selectServers));
  const canRespond = useAuthStore((s) => s.has)('alerts.respond');
  const filter = { ...(severity && { severity }), ...(host && { host }) };
  const active = useIncidents({ status: 'active', ...filter });
  const past = useIncidentHistory(filter);
  const rules = useAlertRules();
  const acknowledge = useAlertAction((id: number) => endpoints.alerts.act(id, 'acknowledge'));

  if (active.error instanceof ApiError && [401, 403].includes(active.error.status)) {
    return <ForbiddenState title="Alerts need sign-in" copy="Sign in with an account that is allowed to see alerts." />;
  }
  if (active.isError && !active.data) return <ErrorState title="Unable to load incidents" onRetry={() => void active.refetch()} retrying={active.isFetching} />;

  const open = active.data?.incidents ?? [];
  // What nobody looks after comes first
  const current = [...open.filter((i) => i.status === 'open'), ...open.filter((i) => i.status === 'acknowledged')];
  const older = past.data?.pages.flatMap((p) => p.incidents) ?? [];
  const watching = rules.data?.rules.filter((r) => r.enabled).length;
  const filtered = severity !== null || host !== null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<AlertSeverity | 'all'>
          label="Severity"
          value={severity ?? 'all'}
          onValueChange={(v) => onFilter({ severity: v === 'all' ? null : v })}
          options={[{ value: 'all', label: 'All' }, { value: 'critical', label: 'Critical' }, { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }]}
        />
        <select aria-label="Host" value={host ?? ''} onChange={(e) => onFilter({ host: e.target.value || null })} className={cn(FIELD, 'max-w-44')}>
          <option value="">Every host</option>
          {[...servers].sort((a, b) => a.spec.name.localeCompare(b.spec.name)).map((s) => (
            <option key={s.spec.id} value={s.spec.id}>
              {s.spec.name}
            </option>
          ))}
        </select>
      </div>

      <Panel id="active-incidents" title="Active" meta={current.length > 0 ? String(current.length) : undefined} flush>
        <Problem error={acknowledge.error} />
        {!active.data ? (
          <div className="p-4">
            <Skeleton className="h-16" />
          </div>
        ) : current.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center">
            <CircleCheck className="size-5 text-success" aria-hidden="true" />
            <p className="text-sm font-medium text-text-primary">{filtered ? 'Nothing active for this filter' : 'Nothing is wrong right now'}</p>
            {!filtered && watching !== undefined && (
              <p className="text-xs text-text-muted">{watching === 0 ? 'No rule is switched on, so nothing is being watched.' : `${watching} rule${watching === 1 ? ' is' : 's are'} watching.`}</p>
            )}
          </div>
        ) : (
          <ul className={cn('divide-y divide-surface-border/70 transition-opacity', active.isPlaceholderData && 'opacity-60')}>
            {current.map((i) => (
              <IncidentRow key={i.id} incident={i} now={now} onAcknowledge={canRespond ? (id) => acknowledge.mutate(id) : undefined} busy={acknowledge.isPending} />
            ))}
          </ul>
        )}
      </Panel>

      <Panel id="past-incidents" title="Resolved" meta="kept for 90 days" flush>
        {!past.data ? (
          <div className="p-4">
            <Skeleton className="h-32" />
          </div>
        ) : older.length === 0 ? (
          <QuietNote>{filtered ? 'Nothing resolved for this filter.' : 'Incidents that are over show up here.'}</QuietNote>
        ) : (
          <>
            <ul className={cn('divide-y divide-surface-border/70 transition-opacity', past.isPlaceholderData && 'opacity-60')}>
              {older.map((i) => (
                <IncidentRow key={i.id} incident={i} now={now} />
              ))}
            </ul>
            {past.hasNextPage && (
              <div className="flex justify-center border-t border-surface-border py-2">
                <Button variant="ghost" size="sm" onClick={() => void past.fetchNextPage()} disabled={past.isFetchingNextPage}>
                  {past.isFetchingNextPage ? 'Loading' : 'Show older'}
                </Button>
              </div>
            )}
          </>
        )}
      </Panel>
    </>
  );
}
