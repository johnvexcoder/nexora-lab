import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  ChevronRight,
  FlaskConical,
  Keyboard,
  LogIn,
  LogOut,
  Moon,
  Pencil,
  RefreshCw,
  Rows3,
  Search,
  Settings,
  Sparkles,
  Sun,
  UserRound,
} from 'lucide-react';
import { BrandMark } from '@/components/branding/BrandMark';
import {
  Kbd,
  MOD_KEY,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
  Segmented,
  Tooltip,
} from '@/components/ui/primitives';
import { endpoints } from '@/api/endpoints';
import { getWsState, retryWsNow } from '@/api/ws';
import { useCopilotOffer } from '@/hooks/useCopilot';
import { useClock } from '@/hooks/useClock';
import { useVisitorScopes } from '@/hooks/useNavigation';
import { useNotifications } from '@/hooks/useNotifications';
import { useTelemetry } from '@/hooks/useTelemetry';
import { notificationPath } from '@/lib/alerts';
import { SEVERITY_META } from '@/lib/constants';
import { routeShowsTimeRange, sectionFor } from '@/lib/navigation';
import { cn, formatClock } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useCopilotStore } from '@/store/copilot';
import { useNotificationStore } from '@/store/notifications';
import { useTheme, type ThemeAppearance, type ThemeDensity } from '@/store/theme';
import { useTimeRange } from '@/store/timeRange';
import { useAvailableRanges } from '@/hooks/useMetrics';
import { useUiStore } from '@/store/ui';
import type { HistoryRange } from '@/types';
import { DispatchModal } from './DispatchModal';

const ICON_BTN =
  'relative flex size-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary data-[state=open]:bg-surface-hover data-[state=open]:text-text-primary';

/** Public health check: works for guests, unlike /diagnostics. */
function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: endpoints.health, staleTime: 60_000 });
}

/* ── Breadcrumb ─────────────────────────────────────────────────────── */

/** Pages without an entry of their own in the sidebar, and where they belong. */
const UNDER: Array<{ path: string; parent: string; to: string; label: string }> = [
  { path: '/digest', parent: 'Alerts', to: '/alerts', label: 'Daily digest' },
  { path: '/docs/api', parent: 'Settings', to: '/settings?tab=api', label: 'API' },
];

function Breadcrumb() {
  const { pathname } = useLocation();
  const { servers } = useTelemetry();
  const section = sectionFor(pathname);
  const hostId = pathname.match(/^\/servers\/([^/]+)$/)?.[1];
  const host = hostId ? servers.find((s) => s.spec.id === decodeURIComponent(hostId)) : undefined;

  const page = UNDER.find((u) => pathname === u.path || pathname.startsWith(`${u.path}/`));
  const parent = page ? { to: page.to, label: page.parent } : section;
  const here = page?.label ?? (hostId ? (host?.spec.name ?? decodeURIComponent(hostId)) : undefined);

  return (
    <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1.5 text-[13px] md:flex">
      {parent &&
        (here ? (
          <Link to={parent.to} className="shrink-0 text-text-muted transition-colors hover:text-text-primary">
            {parent.label}
          </Link>
        ) : (
          <span className="shrink-0 font-medium text-text-primary">{parent.label}</span>
        ))}
      {here && (
        <>
          <ChevronRight className="size-3.5 shrink-0 text-text-faint" aria-hidden="true" />
          <span className="truncate font-medium text-text-primary">{here}</span>
        </>
      )}
    </nav>
  );
}

/* ── Demo-mode chip ─────────────────────────────────────────────────── */

function DemoChip() {
  const { data } = useHealth();
  const maySetUp = useAuthStore((s) => s.has('settings.view'));
  if (!data?.mockMode) return null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Demo data"
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-info/30 bg-info/10 px-2 text-[11px] font-semibold text-info transition-colors hover:bg-info/15"
        >
          <FlaskConical className="size-3.5" />
          <span className="hidden sm:inline">Demo data</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[300px] p-4">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-text-primary">
          <FlaskConical className="size-4 text-info" /> You're exploring a demo lab
        </div>
        <p className="mt-2 text-xs leading-relaxed text-text-secondary">
          Every host, metric and alert here is simulated, so you can try Nexora safely. Nothing touches real machines.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-text-secondary">
          To monitor your own lab, set <code className="rounded-sm bg-surface-input px-1 py-0.5 text-[11px]">MOCK_MODE=false</code> and pair an agent on each host.
        </p>
        {maySetUp && (
          <PopoverClose asChild>
            <Link
              to="/settings?tab=agents"
              className="mt-3 inline-flex h-7 items-center rounded-lg bg-accent px-2.5 text-xs font-medium text-on-accent transition-colors hover:bg-accent-hover"
            >
              Set up agents
            </Link>
          </PopoverClose>
        )}
      </PopoverContent>
    </Popover>
  );
}

/* ── Live status ────────────────────────────────────────────────────── */

function ConnectionStatus() {
  const { connected, wsStatus } = useTelemetry();
  const reconnectAttempt = wsStatus === 'reconnecting' ? getWsState().attempt : 0;
  const state = wsStatus === 'reconnecting' ? 'reconnecting' : connected ? 'live' : 'offline';
  const meta = {
    live: { label: 'Live', dot: 'bg-success', text: 'text-text-secondary', tip: 'Receiving live telemetry' },
    reconnecting: { label: 'Reconnecting', dot: 'bg-warn', text: 'text-warn', tip: `Reconnecting (attempt ${reconnectAttempt})` },
    offline: { label: 'Offline', dot: 'bg-crit', text: 'text-crit', tip: 'Live telemetry disconnected' },
  }[state];

  return (
    <div className="flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs" role="status" title={meta.tip}>
      <span className="relative flex size-2">
        {state === 'live' && <span className="absolute inset-0 animate-ping rounded-full bg-success opacity-40 [animation-duration:2.4s]" />}
        <span className={cn('relative size-2 rounded-full', meta.dot)} />
      </span>
      <span className={cn('hidden font-medium lg:inline', meta.text)}>{meta.label}</span>
      {state !== 'live' && (
        <button
          type="button"
          onClick={retryWsNow}
          className="ml-0.5 flex items-center gap-1 rounded-md border border-current/25 px-1.5 py-0.5 text-[10px] font-semibold transition-opacity hover:opacity-75"
          aria-label="Retry live telemetry connection"
        >
          <RefreshCw className="size-2.5" /> Retry
        </button>
      )}
    </div>
  );
}

function ClockChip() {
  const now = useClock();
  return (
    <span className="hidden font-mono text-xs text-text-muted 2xl:inline" aria-live="off" title={now.toString()}>
      {formatClock(now)}
    </span>
  );
}

/* ── Time range ─────────────────────────────────────────────────────── */

function TimeRangePicker({ className }: { className: string }) {
  const { pathname } = useLocation();
  const range = useTimeRange((s) => s.range);
  const setRange = useTimeRange((s) => s.setRange);
  const visible = routeShowsTimeRange(pathname);
  const ranges = useAvailableRanges(visible);
  if (!visible) return null;

  return (
    <div className={className}>
      <Segmented<HistoryRange> label="Time range" value={range} onValueChange={setRange} options={ranges.map((r) => ({ value: r.value, label: r.label, title: r.long }))} />
    </div>
  );
}

/* ── Notifications ──────────────────────────────────────────────────── */

function NotificationsPopover() {
  const navigate = useNavigate();
  const unread = useNotificationStore((s) => s.unread);
  const items = useNotificationStore((s) => s.items);
  const markAllRead = useNotificationStore((s) => s.markAllRead);
  const markRead = useNotificationStore((s) => s.markRead);
  const open = useUiStore((s) => s.notificationPanelOpen);
  const setOpen = useUiStore((s) => s.setNotificationPanelOpen);

  useNotifications(12);

  function openNotification(n: (typeof items)[number]) {
    setOpen(false);
    markRead([n.id]);
    endpoints.notifications.read([n.id]).catch(() => undefined);
    navigate(notificationPath(n));
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Notifications">
        <PopoverTrigger asChild>
          <button type="button" className={ICON_BTN} aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}>
            <Bell className="size-4" />
            {unread > 0 && (
              <span className="tabular absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-on-accent">
                {unread > 9 ? '9+' : unread}
              </span>
            )}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent className="w-[min(380px,calc(100vw-1.5rem))] overflow-hidden p-0">
        <div className="flex h-10 items-center justify-between border-b border-surface-border px-3">
          <span className="text-[13px] font-semibold text-text-primary">Notifications</span>
          <button
            type="button"
            onClick={() => {
              markAllRead();
              endpoints.notifications.readAll().catch(() => undefined);
            }}
            className="text-xs font-medium text-text-muted transition-colors hover:text-text-primary"
          >
            Mark all read
          </button>
        </div>
        <div className="max-h-[min(400px,calc(100dvh-8rem))] overflow-y-auto">
          {items.length === 0 && <div className="px-4 py-10 text-center text-xs text-text-muted">You're all caught up.</div>}
          {items.slice(0, 12).map((n) => (
            <button
              key={n.id}
              type="button"
              onClick={() => openNotification(n)}
              className={cn(
                'flex w-full items-start gap-2.5 border-b border-surface-border/60 px-3 py-2.5 text-left transition-colors last:border-b-0 hover:bg-surface-hover',
                !n.read && 'bg-accent/[0.03]',
              )}
            >
              <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', SEVERITY_META[n.severity].dot)} />
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-[13px]', n.read ? 'text-text-secondary' : 'font-medium text-text-primary')}>{n.title}</span>
                <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-text-muted">{n.message}</span>
              </span>
            </button>
          ))}
        </div>
        <Link
          to="/alerts?tab=activity"
          onClick={() => setOpen(false)}
          className="flex h-9 items-center justify-center border-t border-surface-border text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
        >
          View all
        </Link>
      </PopoverContent>
    </Popover>
  );
}

/* ── User menu ──────────────────────────────────────────────────────── */

function UserMenu() {
  const navigate = useNavigate();
  const authStatus = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const { appearance, density, setAppearance, setDensity } = useTheme();
  const setShortcutsOpen = useUiStore((s) => s.setShortcutsOpen);
  const signedIn = authStatus === 'authenticated' && !!user;
  const initials = signedIn ? user.username.slice(0, 2).toUpperCase() : null;

  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label="Account and preferences"
          className="flex h-8 shrink-0 items-center gap-2 rounded-lg pl-1 pr-1 transition-colors hover:bg-surface-hover data-[state=open]:bg-surface-hover sm:pr-2"
        >
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-md text-[10px] font-bold',
              signedIn ? 'bg-accent/15 text-accent' : 'bg-surface-active text-text-muted',
            )}
          >
            {initials ?? <UserRound className="size-3.5" />}
          </span>
          <span className="hidden max-w-[120px] truncate text-xs font-medium text-text-secondary md:inline">
            {signedIn ? user.username : 'Guest'}
          </span>
        </button>
      </MenuTrigger>
      <MenuContent className="w-60">
        <div className="px-2 pb-2 pt-1.5">
          <div className="truncate text-[13px] font-medium text-text-primary">{signedIn ? user.username : 'Guest'}</div>
          <div className="text-xs text-text-muted">{signedIn ? user.role.replace('_', ' ').toLowerCase() : 'Read-only access'}</div>
        </div>
        <MenuSeparator />
        <MenuLabel>Appearance</MenuLabel>
        <MenuRadioGroup value={appearance} onValueChange={(v) => setAppearance(v as ThemeAppearance)}>
          <MenuRadioItem value="dark"><Moon /> Dark</MenuRadioItem>
          <MenuRadioItem value="light"><Sun /> Light</MenuRadioItem>
        </MenuRadioGroup>
        <MenuLabel>Density</MenuLabel>
        <MenuRadioGroup value={density} onValueChange={(v) => setDensity(v as ThemeDensity)}>
          <MenuRadioItem value="comfortable"><Rows3 /> Comfortable</MenuRadioItem>
          <MenuRadioItem value="compact"><Rows3 /> Compact</MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem icon={<Keyboard />} shortcut="?" onSelect={() => setShortcutsOpen(true)}>Keyboard shortcuts</MenuItem>
        {signedIn && <MenuItem icon={<Settings />} shortcut="G S" onSelect={() => navigate('/settings')}>Settings</MenuItem>}
        <MenuSeparator />
        {signedIn ? (
          <MenuItem
            icon={<LogOut />}
            tone="danger"
            onSelect={() => {
              void logout();
              navigate('/');
            }}
          >
            Sign out
          </MenuItem>
        ) : (
          <MenuItem icon={<LogIn />} onSelect={() => navigate(`/login?${new URLSearchParams({ next: location.pathname + location.search })}`)}>Sign in</MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}

function CopilotButton() {
  const offered = useCopilotOffer();
  const open = useCopilotStore((s) => s.open);
  const toggle = useCopilotStore((s) => s.toggle);
  if (!offered) return null;
  return (
    <Tooltip content="Ask the copilot" shortcut={[MOD_KEY, 'I']}>
      <button type="button" onClick={toggle} aria-label="Copilot" aria-expanded={open} className={cn(ICON_BTN, open && 'bg-surface-hover text-accent')}>
        <Sparkles className="size-4" />
      </button>
    </Tooltip>
  );
}

/* ── Topbar ─────────────────────────────────────────────────────────── */

export function Topbar() {
  const setCommandPaletteOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const [dispatchModalOpen, setDispatchModalOpen] = useState(false);
  const visiting = useVisitorScopes();

  return (
    <>
    <header className="relative z-20 flex h-12 shrink-0 items-center gap-2 border-b border-surface-border bg-base/85 px-3 backdrop-blur-md sm:gap-3 sm:px-4">
      <BrandMark variant="core" className="h-6 w-6 lg:hidden" />
      <Breadcrumb />

      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-surface-border bg-surface-input px-2.5 text-[13px] text-text-muted transition-colors hover:border-text-faint hover:text-text-secondary md:mx-auto md:max-w-[420px]"
        aria-label="Search or jump to"
      >
        <Search className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left">Search or jump to…</span>
        <span className="hidden shrink-0 gap-0.5 sm:flex">
          <Kbd>{MOD_KEY}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        <TimeRangePicker className="hidden md:block" />
        <DemoChip />
        <ConnectionStatus />
        <ClockChip />
        <div className="mx-1 hidden h-5 w-px bg-surface-border sm:block" aria-hidden="true" />
        {!visiting && (
          <Tooltip content="New note or issue">
            <button type="button" onClick={() => setDispatchModalOpen(true)} className={cn(ICON_BTN, 'hidden sm:flex')} aria-label="New note or issue">
              <Pencil className="size-4" />
            </button>
          </Tooltip>
        )}
        <CopilotButton />
        {(!visiting || visiting.includes('notifications')) && <NotificationsPopover />}
        <UserMenu />
      </div>

      <DispatchModal open={dispatchModalOpen} onOpenChange={setDispatchModalOpen} />
    </header>
    {/* No room for it above on a phone */}
    <TimeRangePicker className="flex shrink-0 justify-center overflow-x-auto border-b border-surface-border bg-base/85 px-3 py-1.5 md:hidden" />
    </>
  );
}
