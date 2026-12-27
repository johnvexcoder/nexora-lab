import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/api/queryClient';
import { AppLayout } from '@/components/layout/AppLayout';
import BoardPage from '@/pages/BoardPage';
import BoardsPage from '@/pages/BoardsPage';
import DashboardPage from '@/pages/DashboardPage';
import ServersPage from '@/pages/ServersPage';
import ServerDetailPage from '@/pages/ServerDetailPage';
import WorkloadsPage from '@/pages/WorkloadsPage';
import ExplorePage from '@/pages/ExplorePage';
import LogsPage from '@/pages/LogsPage';
import AlertsPage from '@/pages/AlertsPage';
import IncidentPage from '@/pages/IncidentPage';
import NetworkPage from '@/pages/NetworkPage';
import RunbooksPage from '@/pages/RunbooksPage';
import RunbookPage from '@/pages/RunbookPage';
import RunPage from '@/pages/RunPage';
import UpdatesPage from '@/pages/UpdatesPage';
import SettingsPage from '@/pages/SettingsPage';
import StatusPage from '@/pages/StatusPage';
import WallPage from '@/pages/WallPage';
import { RequireAuth } from '@/components/auth/RequireAuth';
import { Skeleton } from '@/components/ui/Status';

// Each brings a library of its own that no other page needs
const RunbookEditorPage = lazy(() => import('@/pages/RunbookEditorPage'));
const TerminalPage = lazy(() => import('@/pages/TerminalPage'));

const later = <Skeleton className="mx-auto h-96 w-full max-w-[1100px]" />;

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Navigate to="/settings" replace />} />
          <Route path="/wall" element={<WallPage />} />
          <Route path="/status" element={<StatusPage />} />
          <Route element={<AppLayout />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/boards" element={<RequireAuth permission="dashboard.view"><BoardsPage /></RequireAuth>} />
            <Route path="/boards/:id" element={<RequireAuth permission="dashboard.view"><BoardPage /></RequireAuth>} />
            <Route path="/servers" element={<ServersPage />} />
            <Route path="/servers/:id" element={<ServerDetailPage />} />
            <Route path="/workloads" element={<WorkloadsPage />} />
            <Route path="/explore" element={<ExplorePage />} />
            <Route path="/logs" element={<LogsPage />} />
            <Route path="/alerts" element={<AlertsPage />} />
            <Route path="/alerts/incidents/:id" element={<IncidentPage />} />
            <Route path="/network" element={<NetworkPage />} />
            <Route path="/runbooks" element={<RequireAuth permission="runbooks.view"><RunbooksPage /></RequireAuth>} />
            <Route path="/runbooks/new" element={<RequireAuth permission="runbooks.manage"><Suspense fallback={later}><RunbookEditorPage /></Suspense></RequireAuth>} />
            <Route path="/runbooks/runs/:id" element={<RequireAuth permission="runbooks.view"><RunPage /></RequireAuth>} />
            <Route path="/runbooks/:id" element={<RequireAuth permission="runbooks.view"><RunbookPage /></RequireAuth>} />
            <Route path="/runbooks/:id/edit" element={<RequireAuth permission="runbooks.manage"><Suspense fallback={later}><RunbookEditorPage /></Suspense></RequireAuth>} />
            <Route path="/updates" element={<RequireAuth permission="runbooks.view"><UpdatesPage /></RequireAuth>} />
            <Route path="/terminal" element={<RequireAuth permission="terminal.open"><Suspense fallback={later}><TerminalPage /></Suspense></RequireAuth>} />
            <Route
              path="/settings"
              element={
                <RequireAuth permission="settings.view">
                  <SettingsPage />
                </RequireAuth>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
