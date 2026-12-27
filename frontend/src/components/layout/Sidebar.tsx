import { NavLink } from 'react-router-dom';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { BrandMark } from '@/components/branding/BrandMark';
import { Kbd, Tooltip } from '@/components/ui/primitives';
import { useOpenIncidents } from '@/hooks/useAlerts';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useNavGroups } from '@/hooks/useNavigation';
import type { NavItem } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { useTerminalStore } from '@/store/terminals';
import { useUiStore } from '@/store/ui';

function SidebarLink({ item, collapsed, count }: { item: NavItem; collapsed: boolean; count?: number }) {
  const Icon = item.icon;
  const link = (
    <NavLink
      to={item.to}
      end={item.end}
      aria-label={collapsed ? item.label : undefined}
      className={({ isActive }) =>
        cn(
          'group relative flex h-8 items-center gap-2.5 rounded-lg text-[13px] font-medium transition-colors',
          collapsed ? 'w-8 justify-center' : 'px-2',
          isActive
            ? 'bg-surface-active text-text-primary'
            : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary',
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <span
              aria-hidden="true"
              className={cn('absolute top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-accent', collapsed ? '-left-3' : '-left-3')}
            />
          )}
          <Icon className={cn('size-4 shrink-0', isActive ? 'text-accent' : 'text-text-muted group-hover:text-text-secondary')} strokeWidth={1.9} />
          {!collapsed && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
          {!!count && count > 0 && (
            <span
              className={cn(
                'tabular rounded-md bg-accent/15 font-semibold text-accent',
                collapsed ? 'absolute -right-1 -top-1 h-4 min-w-4 px-1 text-[9px] leading-4' : 'h-[18px] min-w-[18px] px-1 text-center text-[10px] leading-[18px]',
              )}
            >
              {count > 99 ? '99+' : count}
            </span>
          )}
        </>
      )}
    </NavLink>
  );

  if (!collapsed) return link;
  return (
    <Tooltip content={item.label} shortcut={['G', item.chord.toUpperCase()]} side="right">
      {link}
    </Tooltip>
  );
}

/**
 * Mission Control sidebar: labelled, grouped navigation that collapses to an
 * icon rail (`[` or the footer button). Desktop only; phones use BottomNav.
 */
export function Sidebar() {
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const counts: Record<string, number> = {
    '/alerts': useOpenIncidents(),
    '/terminal': useTerminalStore((s) => s.tabs.filter((t) => t.status !== 'closed').length),
  };
  const groups = useNavGroups();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);

  if (!isDesktop) return null;

  return (
    <aside
      aria-label="Main navigation"
      className={cn(
        'hidden h-full shrink-0 flex-col border-r border-surface-border bg-base-soft transition-[width] duration-200 ease-out-quint lg:flex',
        collapsed ? 'w-14' : 'w-[220px]',
      )}
    >
      <div className={cn('flex h-12 shrink-0 items-center gap-2.5 border-b border-surface-border', collapsed ? 'justify-center' : 'px-4')}>
        <BrandMark variant="core" className="h-6 w-6" />
        {!collapsed && (
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span className="text-[14px] font-semibold tracking-[-0.01em] text-text-primary">Nexora</span>
            <span className="text-[12px] font-medium text-text-muted">Lab</span>
          </div>
        )}
      </div>

      <nav className={cn('flex flex-1 flex-col gap-5 overflow-y-auto py-4', collapsed ? 'items-center px-3' : 'px-3')}>
        {groups.map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            {collapsed ? (
              <div className="mx-auto mb-1 h-px w-5 bg-surface-border first:hidden" aria-hidden="true" />
            ) : (
              <div className="eyebrow mb-1 px-2">{group.label}</div>
            )}
            {group.items.map((item) => (
              <SidebarLink key={item.to} item={item} collapsed={collapsed} count={counts[item.to]} />
            ))}
          </div>
        ))}
      </nav>

      <div className={cn('flex shrink-0 items-center border-t border-surface-border py-2', collapsed ? 'justify-center' : 'px-3')}>
        <Tooltip content={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} shortcut={['[']} side="right">
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cn(
              'flex h-8 items-center gap-2.5 rounded-lg text-[13px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary',
              collapsed ? 'w-8 justify-center' : 'w-full px-2',
            )}
          >
            {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
            {!collapsed && (
              <>
                <span className="flex-1 text-left">Collapse</span>
                <Kbd>[</Kbd>
              </>
            )}
          </button>
        </Tooltip>
      </div>
    </aside>
  );
}
