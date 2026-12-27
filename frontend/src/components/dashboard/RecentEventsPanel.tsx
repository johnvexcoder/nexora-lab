import { useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useNotifications } from '@/hooks/useNotifications';
import { useNotificationStore } from '@/store/notifications';
import { endpoints } from '@/api/endpoints';
import { notificationPath } from '@/lib/alerts';
import { relativeTime, cn } from '@/lib/utils';
import { SEVERITY_META } from '@/lib/constants';
import { Panel } from '@/components/mission/Panel';

export function RecentEventsPanel({ limit = 6, className }: { limit?: number; className?: string }) {
  const { items, unread } = useNotifications(30);
  const markRead = useNotificationStore((s) => s.markRead);
  const navigate = useNavigate();

  const events = useMemo(() => items.slice(0, limit), [items, limit]);

  function openEvent(n: (typeof items)[number]) {
    markRead([n.id]);
    endpoints.notifications.read([n.id]).catch(() => undefined);
    navigate(notificationPath(n));
  }

  return (
    <Panel
      id="events"
      title="Recent events"
      meta={unread > 0 ? `${unread} unread` : undefined}
      flush
      className={className}
      actions={
        <Link to="/alerts?tab=activity" className="rounded-sm px-1 text-xs text-text-muted transition-colors hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          View all
        </Link>
      }
    >
      {events.length === 0 ? (
        <p className="px-4 py-8 text-center text-xs text-text-muted">No recent infrastructure events.</p>
      ) : (
        <ul className="divide-y divide-surface-border/70">
          {events.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => openEvent(n)}
                className="flex w-full items-start gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-surface-hover/60 focus-visible:bg-surface-hover focus-visible:outline-hidden"
              >
                <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', SEVERITY_META[n.severity].dot)} aria-hidden="true" />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className={cn('block truncate text-[13px]', n.read ? 'text-text-secondary' : 'font-medium text-text-primary')}>{n.title}</span>
                  <span className="mt-0.5 block truncate text-xs text-text-muted">{n.message}</span>
                </span>
                <span className="shrink-0 pt-0.5 text-[11px] text-text-faint tabular">{relativeTime(n.timestamp)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
