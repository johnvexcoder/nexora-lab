import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/api/queryClient';
import { AppLayout } from '@/components/layout/AppLayout';
import DashboardPage from '@/pages/DashboardPage';
import LoginPage from '@/pages/LoginPage';
import { LoadingScreen, RequireAuth } from '@/components/auth/RequireAuth';
import { PageBoundary } from '@/components/layout/PageBoundary';
import { page } from '@/lib/pages';

// In the order in which they are fetched once the first page stands
const ServersPage = page(() => import('@/pages/ServersPage'));
const ServerDetailPage = page(() => import('@/pages/ServerDetailPage'));
const AlertsPage = page(() => import('@/pages/AlertsPage'));
const IncidentPage = page(() => import('@/pages/IncidentPage'));
const WorkloadsPage = page(() => import('@/pages/WorkloadsPage'));
const ExplorePage = page(() => import('@/pages/ExplorePage'));
const LogsPage = page(() => import('@/pages/LogsPage'));
const NetworkPage = page(() => import('@/pages/NetworkPage'));
const BoardsPage = page(() => import('@/pages/BoardsPage'));
const BoardPage = page(() => import('@/pages/BoardPage'));
const RunbooksPage = page(() => import('@/pages/RunbooksPage'));
const RunbookPage = page(() => import('@/pages/RunbookPage'));
const RunPage = page(() => import('@/pages/RunPage'));
const RunbookEditorPage = page(() => import('@/pages/RunbookEditorPage'));
const UpdatesPage = page(() => import('@/pages/UpdatesPage'));
const TerminalPage = page(() => import('@/pages/TerminalPage'));
const DigestPage = page(() => import('@/pages/DigestPage'));
const SettingsPage = page(() => import('@/pages/SettingsPage'));
const ApiDocsPage = page(() => import('@/pages/ApiDocsPage'));
const StatusPage = page(() => import('@/pages/StatusPage'));
const WallPage = page(() => import('@/pages/WallPage'));
const ConfirmedPage = page(() => import('@/pages/ConfirmedPage'));

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<PageBoundary waiting={<LoadingScreen />}><Outlet /></PageBoundary>}>
            <Route path="/confirmed" element={<ConfirmedPage />} />
            <Route path="/wall" element={<WallPage />} />
            <Route path="/status" element={<StatusPage />} />
          </Route>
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
            <Route path="/runbooks/new" element={<RequireAuth permission="runbooks.manage"><RunbookEditorPage /></RequireAuth>} />
            <Route path="/runbooks/runs/:id" element={<RequireAuth permission="runbooks.view"><RunPage /></RequireAuth>} />
            <Route path="/runbooks/:id" element={<RequireAuth permission="runbooks.view"><RunbookPage /></RequireAuth>} />
            <Route path="/runbooks/:id/edit" element={<RequireAuth permission="runbooks.manage"><RunbookEditorPage /></RequireAuth>} />
            <Route path="/updates" element={<RequireAuth permission="runbooks.view"><UpdatesPage /></RequireAuth>} />
            <Route path="/terminal" element={<RequireAuth permission="terminal.open"><TerminalPage /></RequireAuth>} />
            <Route path="/digest" element={<RequireAuth permission="runbooks.view"><DigestPage /></RequireAuth>} />
            <Route path="/digest/:day" element={<RequireAuth permission="runbooks.view"><DigestPage /></RequireAuth>} />
            <Route path="/docs/api" element={<ApiDocsPage />} />
            <Route
              path="/settings"
              element={
                <RequireAuth>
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
