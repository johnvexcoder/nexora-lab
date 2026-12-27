import { useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { queryClient } from '@/api/queryClient';
import { retryWsNow } from '@/api/ws';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { RecoveryBanner } from './RecoveryBanner';
import { BottomNav } from './BottomNav';
import { ShortcutsDialog } from './ShortcutsDialog';
import { CommandPalette } from '@/components/search/CommandPalette';
import { NotificationToasts } from '@/components/notifications/NotificationToasts';
import { ActionDialog } from '@/components/operate/ActionDialog';
import { TooltipProvider } from '@/components/ui/primitives';
import { useGlobalShortcuts } from '@/hooks/useGlobalShortcuts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useTimeRangeUrlSync } from '@/store/timeRange';

/**
 * Application shell: a fixed full-height icon navigation rail on the left with
 * a header + scrollable content column to its right. The dashboard is rendered
 * full-bleed so its topology/greeting can fill the workspace; every other page
 * uses a bounded content container.
 */
export function AppLayout() {
  const status = useAuthStore((s) => s.status);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const location = useLocation();
  const isDashboard = location.pathname === '/';
  // Somebody's own dashboard uses the room there is
  const isBoard = /^\/boards\/./.test(location.pathname);

  useGlobalShortcuts();
  useTimeRangeUrlSync();

  useEffect(() => {
    if (status === 'loading') void bootstrap();
  }, [status, bootstrap]);

  // Right after signing in, ask again for what was refused before
  const was = useRef(status);
  useEffect(() => {
    if (was.current === 'anonymous' && status === 'authenticated') {
      void queryClient.invalidateQueries();
      retryWsNow();
    }
    was.current = status;
  }, [status]);

  return (
    <TooltipProvider delayDuration={350} skipDelayDuration={150}>
    <div className="flex h-dvh min-h-0 w-full overflow-hidden">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface-elevated focus:px-4 focus:py-2 focus:text-text-primary focus:ring-2 focus:ring-accent">Skip to main content</a>

      {/* Integrated left navigation rail (desktop/tablet) */}
      <Sidebar />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <RecoveryBanner />

        {/* relative: hidden inputs and labels in it must scroll with it, not make the document taller */}
        <main
          id="main-content"
          tabIndex={-1}
          className={
            isDashboard
              ? 'relative min-h-0 flex-1 overflow-hidden'
              : 'relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden'
          }
        >
          {isDashboard ? (
            <Outlet />
          ) : (
            <div className={cn('mx-auto w-full px-4 py-5 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-6 lg:pb-8', isBoard ? 'max-w-[2200px]' : 'max-w-[1440px]')}>
              <Outlet />
            </div>
          )}
        </main>
      </div>

      {/* Mobile bottom nav */}
      <BottomNav />

      <CommandPalette />
      <ShortcutsDialog />
      <NotificationToasts />
      <ActionDialog />
    </div>
    </TooltipProvider>
  );
}