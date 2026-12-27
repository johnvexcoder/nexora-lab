import { NavLink } from 'react-router-dom';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { NAV_ITEMS } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { useNotificationStore } from '@/store/notifications';

// Seven fit a phone. Settings is also in the account menu, so it gives way.
const ITEMS = NAV_ITEMS.filter((item) => item.to !== '/settings');

export function BottomNav() {
  const isMobile = useMediaQuery('(max-width: 1023px)');
  const unread = useNotificationStore((s) => s.unread);

  if (!isMobile) return null;

  return (
    <nav
      aria-label="Navigation"
      className="fixed inset-x-0 bottom-0 z-40 flex border-t border-surface-border bg-base-soft/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
    >
      {ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink key={item.to} to={item.to} end={item.end} className="min-w-0 flex-1" aria-label={item.label}>
            {({ isActive }) => (
              <div
                className={cn(
                  'relative flex min-h-14 flex-col items-center justify-center gap-1 py-1.5 transition-colors',
                  isActive ? 'text-text-primary' : 'text-text-muted',
                )}
              >
                {isActive && <span className="absolute top-0 h-[2px] w-6 rounded-full bg-accent" />}
                <span className="relative">
                  <Icon className={cn('size-5', isActive && 'text-accent')} strokeWidth={isActive ? 2.1 : 1.8} />
                  {item.to === '/alerts' && unread > 0 && (
                    <span className="absolute -right-1 -top-0.5 size-2 rounded-full bg-accent ring-2 ring-base-soft" />
                  )}
                </span>
                <span className="max-w-full truncate text-[10px] leading-[1.35] font-medium">{item.label}</span>
              </div>
            )}
          </NavLink>
        );
      })}
    </nav>
  );
}
