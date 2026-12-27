import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Circle, CirclePlay, Plus, RotateCw, X } from 'lucide-react';
import { ApiError } from '@/api/client';
import { QuietNote, ROW_BUTTON } from '@/components/alerts/parts';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { MoreButton, Obstacle } from '@/components/operate/parts';
import { PlayerDialog } from '@/components/terminal/Player';
import { closeShell, mountShell, openShell, pressKeys, tabId } from '@/components/terminal/session';
import { StepUpDialog } from '@/components/terminal/StepUpDialog';
import { TargetList } from '@/components/terminal/TargetList';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { problemText } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useOperateHosts, useTerminalLog } from '@/hooks/useOperate';
import { formatMoment, formatSpan } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { useTerminalStore, type TerminalTab, type TerminalTarget } from '@/store/terminals';
import type { TerminalSession } from '@/types/operate';

const nameOf = (t: Pick<TerminalTab, 'container' | 'hostName'>) => (t.container ? `${t.container} on ${t.hostName}` : t.hostName);

export default function TerminalPage() {
  const { tabs, active, wanted, show, want } = useTerminalStore();
  const [stepUp, setStepUp] = useState<TerminalTarget | null>(null);
  const [closing, setClosing] = useState<TerminalTab | null>(null);
  const { mutate: open, ...opening } = useMutation({
    mutationFn: openShell,
    onMutate: () => setStepUp(null),
    onError: (e, target) => {
      show(null);
      if (e instanceof ApiError && e.message === 'step_up_required') setStepUp(target);
    },
  });
  const current = tabs.find((t) => t.id === active);
  const refused = opening.error && !(opening.error instanceof ApiError && opening.error.message === 'step_up_required') ? opening.error : null;

  // Asked for in the menu of a host or a container. A tick later: a mutation started
  // while the page still mounts loses its state when React mounts it twice.
  useEffect(() => {
    if (!wanted) return;
    const timer = window.setTimeout(() => {
      want(null);
      open(wanted);
    });
    return () => window.clearTimeout(timer);
  }, [wanted, want, open]);

  const close = (t: TerminalTab) => (t.status === 'closed' ? closeShell(t.id) : setClosing(t));

  return (
    <div className="flex w-full flex-col gap-4">
      <PageHeader title="Terminal">A shell through the agent. No open SSH port is needed.</PageHeader>

      {tabs.length > 0 && (
        <div className="no-scrollbar -mx-4 flex items-end gap-1 overflow-x-auto border-b border-surface-border px-4 sm:mx-0 sm:px-0">
          <div role="tablist" aria-label="Open terminals" className="flex gap-1">
            {tabs.map((t, i) => (
              <div key={t.id} className={cn('group -mb-px flex h-9 shrink-0 items-center gap-1 border-b-2 pr-1', t.id === active ? 'border-accent' : 'border-transparent')}>
                <button
                  type="button"
                  role="tab"
                  id={tabId(t.id)}
                  aria-selected={t.id === active}
                  aria-controls="terminal-panel"
                  tabIndex={t.id === (active ?? tabs[0].id) ? 0 : -1}
                  onClick={() => show(t.id)}
                  onKeyDown={(e) => {
                    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                    if (step) document.getElementById(tabId(tabs[(i + step + tabs.length) % tabs.length].id))?.focus();
                  }}
                  className={cn('flex h-full max-w-56 items-center gap-2 pl-2 text-[13px] font-medium focus-visible:rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent', t.id === active ? 'text-text-primary' : 'text-text-muted hover:text-text-primary')}
                >
                  <span className={cn('size-1.5 shrink-0 rounded-full', t.status === 'open' ? 'bg-success' : t.status === 'opening' ? 'bg-warn motion-safe:animate-pulse' : 'bg-text-faint')} aria-hidden="true" />
                  <span className="truncate">{nameOf(t)}</span>
                  <span className="sr-only">{t.status === 'open' ? '' : t.status === 'opening' ? ', opening' : ', closed'}</span>
                </button>
                <button type="button" aria-label={`Close ${nameOf(t)}`} onClick={() => close(t)} className="flex size-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                  <X className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => show(null)} aria-pressed={!current} className={cn('mb-1 ml-1 flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent', current ? 'text-text-muted hover:bg-surface-hover hover:text-text-primary' : 'bg-surface-active text-text-primary')}>
            <Plus className="size-3.5" aria-hidden="true" />
            New
          </button>
        </div>
      )}

      {current ? (
        <ShellView key={current.id} tab={current} onAgain={() => { closeShell(current.id); open(current); }} />
      ) : (
        <>
          {refused && <Obstacle text={problemText(refused)} />}
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Panel id="open" title="Open a terminal" meta={opening.isPending ? 'opening' : undefined} flush>
              <TargetList busy={opening.isPending} onPick={open} />
            </Panel>
            <PastSessions />
          </div>
        </>
      )}

      {stepUp && <StepUpDialog onClose={() => setStepUp(null)} onDone={() => open(stepUp)} />}
      <ConfirmModal
        open={closing !== null}
        onClose={() => setClosing(null)}
        onConfirm={() => {
          if (closing) closeShell(closing.id);
          setClosing(null);
        }}
        title={`Close ${closing ? nameOf(closing) : 'terminal'}?`}
        description="Whatever runs in this shell ends with it."
        confirmLabel="Close terminal"
        tone="warning"
      />
    </div>
  );
}

function ShellView({ tab: t, onAgain }: { tab: TerminalTab; onAgain: () => void }) {
  const place = useRef<HTMLDivElement>(null);
  const touch = useMediaQuery('(pointer: coarse)');
  useEffect(() => mountShell(t.id, place.current!), [t.id]);
  return (
    <div role="tabpanel" id="terminal-panel" aria-labelledby={tabId(t.id)} className="flex flex-col gap-2">
      <div className="card flex h-[calc(100dvh-17rem)] min-h-64 flex-col overflow-hidden bg-surface-input lg:h-[calc(100dvh-16.5rem)]">
        <div ref={place} className="min-h-0 flex-1 overflow-hidden p-3" />
        {t.status === 'closed' && (
          <div role="status" className="flex items-center gap-3 border-t border-surface-border bg-surface px-4 py-2.5">
            <p className="min-w-0 flex-1 text-[13px] wrap-anywhere text-text-secondary">{t.message || 'The shell ended.'}</p>
            <Button variant="outline" size="sm" icon={<RotateCw />} onClick={onAgain}>
              Open again
            </Button>
          </div>
        )}
      </div>
      {touch && t.status === 'open' && <TouchKeys id={t.id} />}
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
        {t.status === 'opening' && <span>Opening…</span>}
        {t.login && <span>Signed in as {t.login}</span>}
        {t.recording && (
          <span className="flex items-center gap-1.5">
            <Circle className="size-2 fill-crit text-crit" aria-hidden="true" />
            Output is recorded
          </span>
        )}
        {!touch && <span>Copy with Ctrl+Shift+C, leave with Ctrl+Shift+X</span>}
      </p>
    </div>
  );
}

const KEYS = [
  { label: 'Esc', keys: '\x1b' },
  { label: 'Tab', keys: '\t' },
  { label: 'Ctrl C', keys: '\x03' },
  { label: 'Ctrl D', keys: '\x04' },
  { label: 'Up', keys: '\x1b[A', icon: ArrowUp },
  { label: 'Down', keys: '\x1b[B', icon: ArrowDown },
  { label: 'Left', keys: '\x1b[D', icon: ArrowLeft },
  { label: 'Right', keys: '\x1b[C', icon: ArrowRight },
];

function TouchKeys({ id }: { id: string }) {
  return (
    <div role="group" aria-label="Keys" className="flex gap-1.5 overflow-x-auto">
      {KEYS.map((k) => (
        <button key={k.label} type="button" aria-label={k.label} onClick={() => pressKeys(id, k.keys)} className="flex h-10 min-w-11 shrink-0 items-center justify-center rounded-lg border border-surface-border px-2.5 text-xs font-medium text-text-secondary active:bg-surface-active">
          {k.icon ? <k.icon className="size-4" /> : k.label}
        </button>
      ))}
    </div>
  );
}

function PastSessions() {
  const query = useTerminalLog();
  const now = useClock(30_000).getTime();
  const [playing, setPlaying] = useState<TerminalSession | null>(null);
  const { hosts } = useOperateHosts();
  const rows = query.data?.pages.flatMap((p) => p.rows) ?? [];
  const named = (s: TerminalSession) => nameOf({ container: s.container, hostName: hosts.find((h) => h.key === s.host)?.name ?? s.hostName });
  if (query.isError && !query.data) return <ErrorState title="Unable to load earlier terminals" onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  return (
    <Panel id="sessions" title="Sessions" flush>
      {!query.data ? (
        <div className="p-4">
          <Skeleton className="h-40" />
        </div>
      ) : rows.length === 0 ? (
        <QuietNote>No terminal has been opened yet.</QuietNote>
      ) : (
        <ul className="divide-y divide-surface-border/70">
          {rows.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-text-primary">{named(s)}</p>
                <p className="truncate text-xs text-text-muted">
                  {s.by}
                  {s.ip && ` from ${s.ip}`}
                  {s.ending && ` · ${s.ending}`}
                </p>
              </div>
              <span className="shrink-0 text-right text-xs text-text-secondary tabular">
                {formatMoment(s.startedAt, now)}
                <span className="block text-text-muted">{s.endedAt === null ? 'open now' : formatSpan(s.endedAt - s.startedAt)}</span>
              </span>
              {s.recording ? (
                <button type="button" aria-label={`Watch the recording of ${named(s)}`} onClick={() => setPlaying(s)} className={ROW_BUTTON}>
                  <CirclePlay className="size-4" />
                </button>
              ) : (
                <span className="w-7" />
              )}
            </li>
          ))}
        </ul>
      )}
      <MoreButton query={query} />
      {playing && <PlayerDialog session={playing} now={now} onClose={() => setPlaying(null)} />}
    </Panel>
  );
}
