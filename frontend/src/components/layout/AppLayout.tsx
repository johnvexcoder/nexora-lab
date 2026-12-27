import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { queryClient } from '@/api/queryClient';
import { retryWsNow } from '@/api/ws';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { RecoveryBanner } from './RecoveryBanner';
import { BottomNav } from './BottomNav';
import { ShortcutsDialog } from './ShortcutsDialog';
import { PageBoundary } from './PageBoundary';
import { Unreachable } from './Unreachable';
import { LoadingScreen, RequireAuth } from '@/components/auth/RequireAuth';
import { NewPassword } from '@/components/auth/NewPassword';
import { CopilotPanel } from '@/components/copilot/CopilotPanel';
import { CommandPalette } from '@/components/search/CommandPalette';
import { NotificationToasts } from '@/components/notifications/NotificationToasts';
import { ActionDialog } from '@/components/operate/ActionDialog';
import { TooltipProvider } from '@/components/ui/primitives';
import { useGlobalShortcuts } from '@/hooks/useGlobalShortcuts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useCopilotStore } from '@/store/copilot';
import { fetchPages } from '@/lib/pages';
import { onOpen, renewSubscription } from '@/lib/push';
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
  const mustChange = useAuthStore((s) => s.user?.mustChangePassword ?? false);
  const location = useLocation();
  const isDashboard = location.pathname === '/';
  // Somebody's own dashboard uses the room there is
  const isBoard = /^\/boards\/./.test(location.pathname);

  useGlobalShortcuts();
  useTimeRangeUrlSync();

  useEffect(() => {
    if (status === 'loading') void bootstrap();
  }, [status, bootstrap]);

  // What one person saw and asked is not for the next
  const user = useAuthStore((s) => s.user?.id);
  const expired = useAuthStore((s) => s.expired);
  const had = useRef(user);
  useEffect(() => {
    if (user === had.current) return;
    if (had.current) {
      useCopilotStore.getState().forget();
      void queryClient.resetQueries();
    }
    had.current = user;
  }, [user]);

  // Right after signing in, ask again for what was refused before
  const inside = status === 'authenticated' && !mustChange;
  const was = useRef(inside || status === 'loading');
  useEffect(() => {
    if (!was.current && inside) {
      void queryClient.invalidateQueries();
      retryWsNow();
    }
    if (status !== 'loading') was.current = inside;
  }, [inside, status]);

  // This browser may get notifications for whoever was here last
  useEffect(() => {
    if (inside) void renewSubscription().catch(() => undefined);
  }, [inside, user]);

  // Not before the first page has what it needs
  useEffect(() => {
    if (!inside) return;
    const timer = setTimeout(fetchPages, 2_000);
    return () => clearTimeout(timer);
  }, [inside]);

  const navigate = useNavigate();
  useEffect(() => onOpen(navigate), [navigate]);

  // Without guest access there is nothing here for whoever isn't signed in
  const options = useQuery({ queryKey: ['auth', 'options'], queryFn: endpoints.auth.options, staleTime: 60_000, enabled: status === 'anonymous' });
  const guests = options.data?.guests ?? false;

  if (status === 'unreachable') return <Unreachable />;
  if (status === 'loading' || (status === 'anonymous' && !expired && options.isPending)) return <LoadingScreen />;
  if (status === 'anonymous' && !guests && !expired) return <Navigate to={`/login?${new URLSearchParams({ next: location.pathname + location.search })}`} replace />;
  if (mustChange) return <NewPassword />;

  return (
    <TooltipProvider delayDuration={350} skipDelayDuration={150}>
    <RequireAuth guests={guests}>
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
            <PageBoundary><Outlet /></PageBoundary>
          ) : (
            <div className={cn('mx-auto w-full px-4 py-5 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-6 lg:pb-8', isBoard ? 'max-w-[2200px]' : 'max-w-[1440px]')}>
              <PageBoundary><Outlet /></PageBoundary>
            </div>
          )}
        </main>
      </div>

      <CopilotPanel />

      {/* Mobile bottom nav */}
      <BottomNav />

      <CommandPalette />
      <ShortcutsDialog />
      <NotificationToasts />
      <ActionDialog />
    </div>
    </RequireAuth>
    </TooltipProvider>
  );
}