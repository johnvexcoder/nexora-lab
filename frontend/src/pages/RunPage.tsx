import { ArrowLeft, Ban, Check, SearchX } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { Problem } from '@/components/alerts/parts';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { StatusIcon } from '@/components/operate/parts';
import { RunLanes } from '@/components/operate/steps';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/Modal';
import { EmptyState, ErrorState, ForbiddenState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { useClock } from '@/hooks/useClock';
import { useOperateAction, useRun } from '@/hooks/useOperate';
import { formatMoment, formatSpan } from '@/lib/alerts';
import { describeCause, RUN_STATUS } from '@/lib/operate';
import { useAuthStore } from '@/store/auth';
import type { RunDetail } from '@/types/operate';

export default function RunPage() {
  const { data, error, isFetching, refetch } = useRun(Number(useParams<{ id: string }>().id));
  if (error instanceof ApiError && !data) {
    if (error.status === 404) {
      return (
        <EmptyState
          title="This run is gone"
          copy="Runs are kept for 180 days."
          icon={<SearchX className="size-6" aria-hidden="true" />}
          action={
            <Link to="/runbooks?tab=runs" className={TOOLBAR_BUTTON}>
              All runs
            </Link>
          }
        />
      );
    }
    if (error.status === 401 || error.status === 403) return <ForbiddenState title="Runs need sign-in" copy="Sign in with an account that is allowed to see runbooks." />;
  }
  if (error && !data) return <ErrorState title="Unable to load this run" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) {
    return (
      <div className="mx-auto flex w-full max-w-[900px] flex-col gap-4" aria-busy="true">
        <Skeleton className="h-20" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  return <Run run={data} />;
}

function Run({ run }: { run: RunDetail }) {
  const now = useClock(run.endedAt === null ? 1_000 : 60_000).getTime();
  const has = useAuthStore((s) => s.has);
  const [stopping, setStopping] = useState(false);
  const act = useOperateAction((what: 'approve' | 'cancel') => endpoints.operate.actOnRun(run.id, what));
  const waits = run.status === 'approval';
  // What an administrator is asked: a step of its own, or whether to start at all
  const at = run.stages.flat().flatMap((l) => l.steps.map((s, i) => (s.status === 'approval' ? i : -1))).find((i) => i >= 0);

  return (
    <div className="mx-auto flex w-full max-w-[900px] flex-col gap-4">
      <header className="flex flex-col gap-3">
        <Link to="/runbooks?tab=runs" className="inline-flex items-center gap-1.5 self-start rounded-xs text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Runs
        </Link>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <StatusIcon status={RUN_STATUS[run.status]} className="mt-1 size-5" />
            <div className="min-w-0">
              <h1 className="text-xl font-semibold tracking-tight text-balance text-text-primary">{run.name}</h1>
              <p className="mt-1 text-sm text-text-muted">
                {describeCause(run)}, {formatMoment(run.createdAt, now)}
                {run.endedAt !== null && ` · took ${formatSpan(run.endedAt - run.createdAt)}`}
                {run.runbookId && (
                  <>
                    {' · '}
                    <Link to={`/runbooks/${encodeURIComponent(run.runbookId)}`} className="underline decoration-text-faint underline-offset-4 hover:text-text-primary">
                      Runbook
                    </Link>
                  </>
                )}
              </p>
            </div>
          </div>
          {run.endedAt === null && has('runbooks.run') && (
            <Button variant="outline" icon={<Ban />} disabled={act.isPending} onClick={() => setStopping(true)}>
              {waits ? 'Turn down' : 'Stop'}
            </Button>
          )}
        </div>
        {run.message && run.status !== 'running' && !waits && (
          <p className={run.status === 'failed' ? 'rounded-lg border border-crit/30 bg-crit/5 px-3 py-2.5 text-[13px] wrap-anywhere text-text-secondary' : 'text-[13px] text-text-secondary'}>{run.message}</p>
        )}
        {waits && (
          <div className="flex flex-col gap-3 rounded-lg border border-warn/30 bg-warn/5 px-4 py-3 sm:flex-row sm:items-center">
            <p className="min-w-0 flex-1 text-[13px] leading-relaxed wrap-anywhere text-text-secondary">
              <span className="font-medium text-text-primary">{at === undefined ? 'May this start?' : run.steps[at]}</span>
              <span className="block text-xs text-text-muted">{has('runbooks.manage') ? 'Without an answer it is cancelled after a day.' : 'An administrator has to answer this. Without an answer it is cancelled after a day.'}</span>
            </p>
            {has('runbooks.manage') && (
              <Button icon={<Check />} disabled={act.isPending} onClick={() => act.mutate('approve')}>
                Approve
              </Button>
            )}
          </div>
        )}
        <Problem error={act.error} />
      </header>
      <RunLanes run={run} now={now} />
      <ConfirmModal
        open={stopping}
        onClose={() => setStopping(false)}
        onConfirm={() => act.mutate('cancel', { onSettled: () => setStopping(false) })}
        title={waits ? 'Turn this down?' : 'Stop this run?'}
        description={waits ? 'Nothing more is done.' : 'What is being done right now can not be called back and goes on to its end. Nothing after it is started.'}
        confirmLabel={waits ? 'Turn down' : 'Stop run'}
        tone="warning"
        busy={act.isPending}
      />
    </div>
  );
}
