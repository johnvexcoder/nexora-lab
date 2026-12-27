import { useEffect, useRef, useState } from 'react';
import { CheckCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useClock } from '@/hooks/useClock';
import { useNotifications } from '@/hooks/useNotifications';
import { formatMoment, incidentPath } from '@/lib/alerts';
import { SEVERITY_META } from '@/lib/constants';
import { cn } from '@/lib/utils';
import { useNotificationStore } from '@/store/notifications';
import type { Notification, Severity } from '@/types';
import { CheckRow, QuietNote } from './parts';

const FLASH_MS = 4_500;

/** Everything Nexora announced: incidents, containers, backups, logins. */
export function ActivityTab({ highlight, onShown }: { highlight: string | null; onShown: () => void }) {
  const now = useClock(30_000).getTime();
  const { items, unread, refetch, isLoading, isFetching, error } = useNotifications(100);
  const markAllRead = useNotificationStore((s) => s.markAllRead);
  const markRead = useNotificationStore((s) => s.markRead);
  const [severity, setSeverity] = useState<Severity | 'all'>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const navigate = useNavigate();
  const target = useRef<HTMLLIElement>(null);
  const found = highlight !== null && items.some((n) => n.id === highlight);

  // The one a link points at shows whatever the filters say
  const visible = items.filter((n) => n.id === highlight || ((severity === 'all' || n.severity === severity) && (!unreadOnly || !n.read)));

  function read(n: Pick<Notification, 'id' | 'read'>) {
    if (n.read) return;
    markRead([n.id]);
    endpoints.notifications.read([n.id]).catch(() => undefined);
  }

  useEffect(() => {
    if (!found) return;
    target.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = window.setTimeout(onShown, FLASH_MS);
    return () => window.clearTimeout(timer);
    // A new callback on every render must not start the flash over
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, highlight]);

  if (error && items.length === 0) return <ErrorState title="Unable to load the activity" onRetry={() => void refetch()} retrying={isFetching} />;

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented<Severity | 'all'>
          label="Severity"
          value={severity}
          onValueChange={setSeverity}
          options={[{ value: 'all', label: 'All' }, ...(['critical', 'warning', 'success', 'info'] as const).map((s) => ({ value: s, label: SEVERITY_META[s].label }))]}
        />
        <CheckRow checked={unreadOnly} onChange={setUnreadOnly}>
          Unread only
        </CheckRow>
        <Button
          variant="ghost"
          size="sm"
          icon={<CheckCheck />}
          className="ml-auto"
          disabled={unread === 0}
          onClick={() => {
            markAllRead();
            endpoints.notifications.readAll().then(() => refetch()).catch(() => undefined);
          }}
        >
          Mark all read
        </Button>
      </div>
      <Panel id="activity" title="Activity" meta={unread > 0 ? `${unread} unread` : 'all read'} flush>
        {isLoading && items.length === 0 ? (
          <div className="p-4">
            <Skeleton className="h-64" />
          </div>
        ) : visible.length === 0 ? (
          <QuietNote>{items.length === 0 ? 'Nothing has happened yet.' : 'Nothing matches this filter.'}</QuietNote>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {visible.map((n) => (
              <li key={n.id} ref={n.id === highlight ? target : undefined} className={cn('transition-colors duration-700', n.id === highlight && 'bg-accent/10')}>
                <button
                  type="button"
                  onClick={() => {
                    read(n);
                    if (n.incidentId) navigate(incidentPath(n.incidentId));
                  }}
                  className="flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-hover/60 focus-visible:bg-surface-hover focus-visible:outline-hidden"
                >
                  <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', SEVERITY_META[n.severity].dot)} role="img" aria-label={SEVERITY_META[n.severity].label} />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block text-[13px]', n.read ? 'text-text-secondary' : 'font-medium text-text-primary')}>
                      {n.title}
                      {!n.read && <span className="sr-only"> (unread)</span>}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed whitespace-pre-line text-text-muted">{n.message}</span>
                  </span>
                  <span className="shrink-0 pt-0.5 text-xs text-text-muted tabular">{formatMoment(n.timestamp, now)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
