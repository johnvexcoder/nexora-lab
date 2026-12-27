import { Ellipsis } from 'lucide-react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/primitives';
import { useOpenIncidents } from '@/hooks/useAlerts';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useNavGroups } from '@/hooks/useNavigation';
import { sectionFor } from '@/lib/navigation';
import { cn } from '@/lib/utils';

/** What one looks at on a phone. The rest is behind "More". */
const FIRST = ['/', '/servers', '/workloads', '/logs', '/alerts'];

const SLOT = 'relative flex min-h-14 w-full flex-col items-center justify-center gap-1 py-1.5 transition-colors';
const LABEL = 'max-w-full truncate text-[10px] leading-[1.35] font-medium';

export function BottomNav() {
  const isMobile = useMediaQuery('(max-width: 1023px)');
  const incidents = useOpenIncidents();
  const items = useNavGroups().flatMap((g) => g.items);
  const navigate = useNavigate();
  const here = sectionFor(useLocation().pathname);

  if (!isMobile) return null;

  const rest = items.filter((i) => !FIRST.includes(i.to));
  const inRest = rest.find((i) => i.to === here?.to);

  return (
    <nav
      aria-label="Navigation"
      className="fixed inset-x-0 bottom-0 z-40 flex border-t border-surface-border bg-base-soft/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
    >
      {items
        .filter((i) => FIRST.includes(i.to))
        .map((item) => {
          const Icon = item.icon;
          return (
            <NavLink key={item.to} to={item.to} end={item.end} className="min-w-0 flex-1" aria-label={item.label}>
              {({ isActive }) => (
                <div className={cn(SLOT, isActive ? 'text-text-primary' : 'text-text-muted')}>
                  {isActive && <span className="absolute top-0 h-[2px] w-6 rounded-full bg-accent" />}
                  <span className="relative">
                    <Icon className={cn('size-5', isActive && 'text-accent')} strokeWidth={isActive ? 2.1 : 1.8} />
                    {item.to === '/alerts' && incidents > 0 && <span className="absolute -right-1 -top-0.5 size-2 rounded-full bg-accent ring-2 ring-base-soft" />}
                  </span>
                  <span className={LABEL}>{item.label}</span>
                </div>
              )}
            </NavLink>
          );
        })}
      <Menu>
        <MenuTrigger asChild>
          <button type="button" className={cn(SLOT, 'min-w-0 flex-1', inRest ? 'text-text-primary' : 'text-text-muted')} aria-label={inRest ? `More pages, now on ${inRest.label}` : 'More pages'}>
            {inRest && <span className="absolute top-0 h-[2px] w-6 rounded-full bg-accent" />}
            {inRest ? <inRest.icon className="size-5 text-accent" strokeWidth={2.1} /> : <Ellipsis className="size-5" strokeWidth={1.8} />}
            <span className={LABEL}>{inRest?.label ?? 'More'}</span>
          </button>
        </MenuTrigger>
        <MenuContent side="top" className="min-w-48">
          {rest.map((item) => (
            <MenuItem key={item.to} icon={<item.icon />} className="h-10" onSelect={() => navigate(item.to)}>
              {item.label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </nav>
  );
}
