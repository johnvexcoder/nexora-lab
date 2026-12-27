import { useState } from 'react';
import { Copy, Ellipsis, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { Problem, QuietNote, ROW_BUTTON, Switch } from '@/components/alerts/parts';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { OperationList } from '@/components/operate/OperationList';
import { MoreButton, StatusIcon } from '@/components/operate/parts';
import { RunDialog } from '@/components/operate/RunDialog';
import { RunList } from '@/components/operate/RunList';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Tooltip } from '@/components/ui/primitives';
import { useClock } from '@/hooks/useClock';
import { useOperateAction, useOperations, useRunbooks, useRuns } from '@/hooks/useOperate';
import { formatMoment } from '@/lib/alerts';
import { describeSchedule, hereZone, RUN_STATUS } from '@/lib/operate';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { Runbook } from '@/types/operate';

const TABS = [
  { id: 'runbooks', label: 'Runbooks' },
  { id: 'runs', label: 'Runs' },
  { id: 'actions', label: 'Actions' },
] as const;

export default function RunbooksPage() {
  const [params] = useSearchParams();
  const canManage = useAuthStore((s) => s.has)('runbooks.manage');
  const tab = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'runbooks';
  const running = useRuns({}, 20).data?.pages[0].rows.filter((r) => r.endedAt === null) ?? [];
  const waiting = running.filter((r) => r.status === 'approval').length;

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
      <PageHeader
        title="Runbooks"
        actions={
          canManage && (
            <Link to="/runbooks/new" className={TOOLBAR_BUTTON}>
              <Plus className="size-3.5" aria-hidden="true" />
              New runbook
            </Link>
          )
        }
      >
        {running.length === 0
          ? 'Routine work that checks, acts and checks again'
          : [running.length > waiting && `${running.length - waiting} running`, waiting > 0 && `${waiting} waiting for approval`].filter(Boolean).join(' · ')}
      </PageHeader>
      <nav aria-label="Runbooks" className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto border-b border-surface-border px-4 sm:mx-0 sm:px-0">
        {TABS.map((t) => (
          <Link
            key={t.id}
            to={t.id === 'runbooks' ? '/runbooks' : `/runbooks?tab=${t.id}`}
            aria-current={tab === t.id ? 'page' : undefined}
            className={cn(
              '-mb-px flex h-9 shrink-0 items-center border-b-2 px-2.5 text-[13px] font-medium transition-colors focus-visible:rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
              tab === t.id ? 'border-accent text-text-primary' : 'border-transparent text-text-muted hover:text-text-primary',
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === 'runbooks' && <BooksTab />}
      {tab === 'runs' && <RunsTab />}
      {tab === 'actions' && <ActionsTab />}
    </div>
  );
}

function BooksTab() {
  const { data, isError, isFetching, refetch } = useRunbooks();
  const now = useClock(30_000).getTime();
  const has = useAuthStore((s) => s.has);
  const canManage = has('runbooks.manage');
  const canRun = has('runbooks.run');
  const navigate = useNavigate();
  const [starting, setStarting] = useState<Runbook | null>(null);
  const [deleting, setDeleting] = useState<Runbook | null>(null);
  const enable = useOperateAction((b: { id: string; enabled: boolean }) => endpoints.operate.enableRunbook(b.id, b.enabled));
  const remove = useOperateAction((id: string) => endpoints.operate.removeRunbook(id));

  if (isError && !data) return <ErrorState title="Unable to load the runbooks" onRetry={() => void refetch()} retrying={isFetching} />;
  const books = [...(data?.runbooks ?? [])].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <Panel id="runbooks" title="Runbooks" meta={data ? String(books.length) : undefined} flush>
        <Problem error={enable.error} />
        {!data ? (
          <div className="p-4">
            <Skeleton className="h-64" />
          </div>
        ) : books.length === 0 ? (
          <QuietNote>No runbooks yet.</QuietNote>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {books.map((b) => (
              <li key={b.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link to={`/runbooks/${encodeURIComponent(b.id)}`} className="text-[13px] font-medium wrap-anywhere text-text-primary decoration-text-faint underline-offset-2 hover:underline focus-visible:rounded-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                    {b.name}
                  </Link>
                  <p className="mt-0.5 text-xs text-text-muted">{describeTriggers(b, now)}</p>
                </div>
                {b.lastRun && (
                  <Link to={`/runbooks/runs/${b.lastRun.id}`} className="hidden shrink-0 items-center gap-1.5 rounded-xs text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent sm:flex">
                    <StatusIcon status={RUN_STATUS[b.lastRun.status]} className="size-3.5" />
                    <span className="tabular">{formatMoment(b.lastRun.createdAt, now)}</span>
                  </Link>
                )}
                {(b.schedule || b.alert) && (
                  <Tooltip content={b.enabled ? 'Starts by itself' : (b.cannotEnable ?? 'Does not start by itself')}>
                    <span className="flex">
                      <Switch checked={b.enabled} disabled={!canManage || enable.isPending || (!b.enabled && b.cannotEnable !== null)} label={`${b.name} starts by itself`} onChange={(enabled) => enable.mutate({ id: b.id, enabled })} />
                    </span>
                  </Tooltip>
                )}
                {canRun && (
                  <Button variant="outline" size="sm" icon={<Play />} onClick={() => setStarting(b)} aria-label={`Run ${b.name}`}>
                    Run
                  </Button>
                )}
                {canManage && (
                  <Menu>
                    <MenuTrigger asChild>
                      <button type="button" aria-label={`More for ${b.name}`} className={ROW_BUTTON}>
                        <Ellipsis className="size-4" />
                      </button>
                    </MenuTrigger>
                    <MenuContent className="min-w-44">
                      <MenuItem icon={<Pencil />} onSelect={() => navigate(`/runbooks/${encodeURIComponent(b.id)}/edit`)}>
                        Edit
                      </MenuItem>
                      <MenuItem icon={<Copy />} onSelect={() => navigate(`/runbooks/new?from=${encodeURIComponent(b.id)}`)}>
                        Duplicate
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => setDeleting(b)}>
                        Delete
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {starting && <RunDialog key={starting.id} book={starting} id={starting.id} onClose={() => setStarting(null)} />}
      <ConfirmModal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
        title={`Delete ${deleting?.name ?? 'runbook'}?`}
        description={
          <>
            It no longer starts by itself. A run that is under way goes on, and past runs stay.
            <Problem error={remove.error} />
          </>
        }
        confirmLabel="Delete runbook"
        busy={remove.isPending}
      />
    </>
  );
}

/** What starts a runbook, on one line. */
function describeTriggers(b: Runbook, now: number): string {
  const parts = [
    b.schedule && describeSchedule(b.schedule, hereZone()),
    b.alert && `${b.schedule ? 'on' : 'On'} an alert of ${b.alert.rules.length === 1 ? 'one rule' : `${b.alert.rules.length} rules`}`,
  ].filter(Boolean);
  if (parts.length === 0) return 'Started by hand';
  const next = b.enabled && b.nextRunAt !== null ? `, next ${formatMoment(b.nextRunAt, now)}` : '';
  return `${parts.join(', or ')}${b.enabled ? next : ' (off)'}`;
}

function RunsTab() {
  const query = useRuns();
  const now = useClock(10_000).getTime();
  const rows = query.data?.pages.flatMap((p) => p.rows) ?? [];
  if (query.isError && !query.data) return <ErrorState title="Unable to load the runs" onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  return (
    <Panel id="runs" title="Runs" meta="kept for 180 days" flush>
      {!query.data ? (
        <div className="p-4">
          <Skeleton className="h-64" />
        </div>
      ) : rows.length === 0 ? (
        <QuietNote>Nothing has run yet.</QuietNote>
      ) : (
        <RunList runs={rows} now={now} />
      )}
      <MoreButton query={query} />
    </Panel>
  );
}

function ActionsTab() {
  const query = useOperations();
  const now = useClock(10_000).getTime();
  const rows = query.data?.pages.flatMap((p) => p.rows) ?? [];
  if (query.isError && !query.data) return <ErrorState title="Unable to load the actions" onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  return (
    <Panel id="actions" title="Actions" meta="everything done to a host from here, kept for 90 days" flush>
      {!query.data ? (
        <div className="p-4">
          <Skeleton className="h-64" />
        </div>
      ) : rows.length === 0 ? (
        <QuietNote>Nothing has been done yet. Actions are on the page of each host, and in Workloads.</QuietNote>
      ) : (
        <OperationList operations={rows} now={now} />
      )}
      <MoreButton query={query} />
    </Panel>
  );
}
