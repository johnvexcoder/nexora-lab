import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { Bell, CornerDownLeft, Keyboard, LayoutGrid, MapPin, Moon, Newspaper, PanelLeft, Rows3, ScrollText, Search, Server, Sparkles, Sun, Zap } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { StatusDot } from '@/components/ui/Status';
import { Kbd, MOD_KEY } from '@/components/ui/primitives';
import { useBoards } from '@/hooks/useBoards';
import { useCopilotInfo, useCopilotOffer } from '@/hooks/useCopilot';
import { useSavedLogQueries } from '@/hooks/useLogs';
import { useNavGroups } from '@/hooks/useNavigation';
import { useTelemetry } from '@/hooks/useTelemetry';
import { fieldFilter } from '@/lib/logQuery';
import { logsPath } from '@/lib/logs';
import { cn } from '@/lib/utils';
import { useSites } from '@/hooks/useSites';
import { useAuthStore } from '@/store/auth';
import { useCopilotStore } from '@/store/copilot';
import { useTheme } from '@/store/theme';
import { useUiStore } from '@/store/ui';
import type { SearchResults } from '@/types';

/**
 * Token match: every word of the query must appear in the item's value or
 * keywords. Remote results (prefixed `remote:`) were already matched by the
 * server, so they always pass.
 */
function filter(value: string, search: string, keywords?: string[]): number {
  if (value.startsWith('remote:logs')) return 0.1; // always there, always last
  if (value.startsWith('remote:')) return 1;
  const hay = `${value} ${(keywords ?? []).join(' ')}`.toLowerCase();
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.every((w) => hay.includes(w))) return hay.startsWith(words[0] ?? '') ? 1 : 0.8;
  return 0;
}

/** Rather something to ask than something to find. */
const looksLikeQuestion = (text: string) => text.endsWith('?') || text.split(/\s+/).length >= 3;

function Item({
  value,
  keywords,
  onSelect,
  icon,
  title,
  subtitle,
  trailing,
}: {
  value: string;
  keywords?: string[];
  onSelect: () => void;
  icon: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <Command.Item
      value={value}
      keywords={keywords}
      onSelect={onSelect}
      className="group flex h-10 cursor-pointer items-center gap-3 rounded-lg px-2.5 text-[13px] text-text-secondary outline-hidden data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-primary"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-surface-border bg-surface-input text-text-muted [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">
        <span className="text-text-primary">{title}</span>
        {subtitle && <span className="ml-2 text-xs text-text-muted">{subtitle}</span>}
      </span>
      {trailing}
      <CornerDownLeft className="hidden size-3.5 text-text-muted group-data-[selected=true]:block" aria-hidden="true" />
    </Command.Item>
  );
}

const GROUP =
  'px-1.5 pb-1.5 [&_[cmdk-group-heading]]:eyebrow [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5';

export function CommandPalette() {
  const open = useUiStore((s) => s.commandPaletteOpen);
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const setShortcutsOpen = useUiStore((s) => s.setShortcutsOpen);
  const { appearance, density, setAppearance, setDensity } = useTheme();
  const navigate = useNavigate();
  const { servers } = useTelemetry();
  const pages = useNavGroups().flatMap((g) => g.items);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const trimmed = query.trim();
  const { data } = useQuery({
    queryKey: ['search', trimmed],
    queryFn: () => endpoints.search(trimmed),
    enabled: open && trimmed.length > 1,
    staleTime: 5_000,
  });
  const remote: SearchResults = (trimmed.length > 1 && data) || { servers: [], notifications: [], actions: [] };

  const canReadLogs = useAuthStore((s) => s.has)('logs.view');
  const { data: saved } = useSavedLogQueries(open && canReadLogs);
  const canOperate = useAuthStore((s) => s.has)('runbooks.view');
  const offered = useCopilotOffer();
  const answers = useCopilotInfo().data?.state;
  const canAsk = offered && (answers === 'ready' || answers === 'demo');
  const boards = useBoards(open).data?.boards ?? [];
  const sites = useSites().data?.sites ?? [];
  // Only once logs are what is being asked for, or every host shows up twice
  const wantsLogs = canReadLogs && /^logs?\b/i.test(trimmed);

  const hosts = useMemo(
    () => [...servers].sort((a, b) => a.spec.name.localeCompare(b.spec.name)),
    [servers],
  );

  // The best match is the choice, whatever arrives later, until somebody moves it
  const [choice, setChoice] = useState('');
  const moved = useRef(false);
  useEffect(() => {
    moved.current = false;
  }, [open, trimmed]);
  useEffect(() => {
    if (!open || moved.current) return;
    const frame = requestAnimationFrame(() => setChoice(document.querySelector('[cmdk-item]:not([aria-disabled="true"])')?.getAttribute('data-value') ?? ''));
    return () => cancelAnimationFrame(frame);
  }, [open, trimmed, data, hosts.length]);

  function run(action: () => void) {
    setOpen(false);
    action();
  }

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Command palette"
      filter={filter}
      value={choice}
      onValueChange={setChoice}
      onKeyDown={(e) => {
        if (/^(Arrow|Home|End)/.test(e.key)) moved.current = true;
      }}
      onPointerMove={() => {
        moved.current = true;
      }}
      loop
      overlayClassName="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] data-[state=open]:animate-fade-in"
      contentClassName="fixed left-1/2 top-[12vh] z-50 w-[min(640px,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-surface-border bg-surface-elevated shadow-popover data-[state=open]:animate-fade-in"
    >
      <div className="flex h-12 items-center gap-2.5 border-b border-surface-border px-4">
        <Search className="size-4 shrink-0 text-text-muted" />
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Search hosts, pages, alerts and actions…"
          className="h-full w-full bg-transparent text-sm text-text-primary outline-hidden placeholder:text-text-muted"
        />
        <Kbd>Esc</Kbd>
      </div>

      <Command.List className="max-h-[min(440px,calc(100dvh-14rem))] overflow-y-auto overscroll-contain py-1">
        {canAsk && trimmed.length > 0 && looksLikeQuestion(trimmed) && (
          <Command.Group heading="Copilot" className={GROUP}>
            <Item
              value={`remote:ask ${trimmed}`}
              onSelect={() => run(() => {
                const copilot = useCopilotStore.getState();
                copilot.show();
                void copilot.ask(trimmed);
              })}
              icon={<Sparkles />}
              title={`Ask “${trimmed}”`}
            />
          </Command.Group>
        )}

        <Command.Empty className="flex flex-col items-center gap-1 py-12 text-center">
          <span className="text-[13px] text-text-secondary">No results for “{trimmed}”</span>
          <span className="text-xs text-text-muted">Try a host name, IP address or page.</span>
        </Command.Empty>

        <Command.Group heading="Navigate" className={GROUP}>
          {pages.map((item) => {
            const Icon = item.icon;
            return (
              <Item
                key={item.to}
                value={`page ${item.label}`}
                keywords={[item.hint]}
                onSelect={() => run(() => navigate(item.to))}
                icon={<Icon />}
                title={item.label}
                subtitle={item.hint}
                trailing={
                  <span className="hidden gap-0.5 sm:flex">
                    <Kbd>G</Kbd>
                    <Kbd>{item.chord.toUpperCase()}</Kbd>
                  </span>
                }
              />
            );
          })}
        </Command.Group>

        {hosts.length > 0 && (
          <Command.Group heading="Hosts" className={GROUP}>
            {hosts.map((s) => (
              <Item
                key={s.spec.id}
                value={`host ${s.spec.name} ${s.spec.id}`}
                keywords={[s.spec.ip, s.spec.os, s.spec.role ?? '', s.status]}
                onSelect={() => run(() => navigate(`/servers/${encodeURIComponent(s.spec.id)}`))}
                icon={<Server />}
                title={s.spec.name}
                subtitle={<span className="font-mono">{s.spec.ip}</span>}
                trailing={
                  <span className="flex items-center gap-2 text-xs text-text-muted">
                    <span className="hidden max-w-[140px] truncate sm:inline">{s.spec.os}</span>
                    <StatusDot status={s.status} pulse={false} className="size-2 [&>span]:size-2" />
                  </span>
                }
              />
            ))}
          </Command.Group>
        )}

        {sites.length > 0 && (
          <Command.Group heading="Sites" className={GROUP}>
            {sites.map((s) => (
              <Item key={s.id} value={`site ${s.name} ${s.id}`} keywords={[s.note]} onSelect={() => run(() => navigate(`/servers?site=${s.id}`))} icon={<MapPin />} title={s.name} subtitle={`${s.total} host${s.total === 1 ? '' : 's'}${s.offline ? `, ${s.offline} offline` : ''}`} />
            ))}
          </Command.Group>
        )}

        {boards.length > 0 && (
          <Command.Group heading="Dashboards" className={GROUP}>
            {boards.map((b) => (
              <Item key={b.id} value={`dashboard ${b.name} ${b.id}`} keywords={[b.description]} onSelect={() => run(() => navigate(`/boards/${b.id}`))} icon={<LayoutGrid />} title={b.name} subtitle={b.description} />
            ))}
          </Command.Group>
        )}

        {wantsLogs && (
          <Command.Group heading="Logs" className={GROUP}>
            {hosts.map((s) => (
              <Item
                key={s.spec.id}
                value={`logs ${s.spec.name} ${s.spec.id}`}
                keywords={[s.spec.hostname]}
                onSelect={() => run(() => navigate(logsPath(fieldFilter('host', s.spec.hostname))))}
                icon={<ScrollText />}
                title={`Logs of ${s.spec.name}`}
              />
            ))}
          </Command.Group>
        )}

        {canReadLogs && saved && saved.queries.length > 0 && (
          <Command.Group heading="Saved log searches" className={GROUP}>
            {saved.queries.map((q) => (
              <Item
                key={q.id}
                value={`saved ${q.name} ${q.id}`}
                keywords={['logs', q.query]}
                onSelect={() => run(() => navigate(logsPath(q.query)))}
                icon={<ScrollText />}
                title={q.name}
                subtitle={<span className="font-mono">{q.query}</span>}
              />
            ))}
          </Command.Group>
        )}

        {remote.notifications.length > 0 && (
          <Command.Group heading="Alerts" className={GROUP}>
            {remote.notifications.map((n) => (
              <Item
                key={n.id}
                value={`remote:notification:${n.id}`}
                onSelect={() => run(() => navigate(n.route))}
                icon={<Bell />}
                title={n.title}
                subtitle={n.subtitle}
              />
            ))}
          </Command.Group>
        )}

        {canOperate && (
          <Command.Group heading="Reports" className={GROUP}>
            <Item value="daily digest" keywords={['summary', 'yesterday', 'last 24 hours', 'report']} onSelect={() => run(() => navigate('/digest'))} icon={<Newspaper />} title="Daily digest" subtitle="What the last 24 hours were like" />
          </Command.Group>
        )}

        {remote.actions.length > 0 && (
          <Command.Group heading="Quick actions" className={GROUP}>
            {remote.actions.map((a) => (
              <Item
                key={a.id}
                value={`remote:action:${a.id}`}
                onSelect={() => run(() => navigate(a.route))}
                icon={<Zap />}
                title={a.title}
                subtitle={a.subtitle}
              />
            ))}
          </Command.Group>
        )}

        {offered && (
          <Command.Group heading="Copilot" className={GROUP}>
            <Item value="copilot ask ai assistant" keywords={['question', 'chat', 'why', 'summarize']} onSelect={() => run(() => useCopilotStore.getState().show())} icon={<Sparkles />} title="Ask the copilot" subtitle="Questions about your lab, in your own words" trailing={<span className="hidden gap-0.5 sm:flex"><Kbd>{MOD_KEY}</Kbd><Kbd>I</Kbd></span>} />
          </Command.Group>
        )}

        <Command.Group heading="Preferences" className={GROUP}>
          <Item
            value="theme appearance toggle"
            keywords={['dark', 'light', 'mode']}
            onSelect={() => run(() => setAppearance(appearance === 'dark' ? 'light' : 'dark'))}
            icon={appearance === 'dark' ? <Sun /> : <Moon />}
            title={`Switch to ${appearance === 'dark' ? 'light' : 'dark'} theme`}
          />
          <Item
            value="density toggle"
            keywords={['compact', 'comfortable', 'spacing']}
            onSelect={() => run(() => setDensity(density === 'compact' ? 'comfortable' : 'compact'))}
            icon={<Rows3 />}
            title={`Use ${density === 'compact' ? 'comfortable' : 'compact'} density`}
          />
          <Item
            value="sidebar toggle collapse expand"
            onSelect={() => run(toggleSidebar)}
            icon={<PanelLeft />}
            title="Toggle sidebar"
            trailing={<Kbd>[</Kbd>}
          />
          <Item
            value="keyboard shortcuts help"
            onSelect={() => run(() => setShortcutsOpen(true))}
            icon={<Keyboard />}
            title="Keyboard shortcuts"
            trailing={<Kbd>?</Kbd>}
          />
        </Command.Group>

        {canReadLogs && trimmed.length > 1 && !wantsLogs && (
          <Command.Group heading="Logs" className={GROUP}>
            <Item value="remote:logs" onSelect={() => run(() => navigate(logsPath(trimmed)))} icon={<ScrollText />} title={`Search logs for “${trimmed}”`} />
          </Command.Group>
        )}
      </Command.List>

      <div className={cn('flex h-9 items-center gap-4 border-t border-surface-border px-4 text-[11px] text-text-muted')}>
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd> open</span>
        <span className="ml-auto hidden sm:inline">{servers.length} hosts indexed</span>
      </div>
    </Command.Dialog>
  );
}
