import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Link, useNavigate } from 'react-router-dom';
import { TriangleAlert, X, Zap } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { useActionPreview, useOperateAction, useOperation } from '@/hooks/useOperate';
import { useClock } from '@/hooks/useClock';
import { formatMoment, formatSpan } from '@/lib/alerts';
import { OPERATION_STATUS } from '@/lib/operate';
import { cn } from '@/lib/utils';
import { useCopilotStore } from '@/store/copilot';
import { useOperateStore } from '@/store/operate';
import type { ActionRequest, Danger } from '@/types/operate';
import { Effects, Obstacle, Output, StatusIcon } from './parts';

/** Asks before anything is done, then shows how it goes. One for the whole app. */
export function ActionDialog() {
  const asking = useOperateStore((s) => s.asking);
  const watching = useOperateStore((s) => s.watching);
  const following = useOperateStore((s) => s.following);
  const beside = useCopilotStore((s) => s.open);
  return (
    <>
      {asking && <Confirm key={JSON.stringify(asking)} request={asking} />}
      {watching && <Watch key={watching} id={watching} />}
      <div className={cn('pointer-events-none fixed right-4 bottom-20 left-4 z-40 flex flex-col gap-2 sm:left-auto sm:w-[340px] lg:bottom-6', beside ? 'max-md:top-14 max-md:bottom-auto md:right-[444px]' : 'lg:right-6')}>
        <AnimatePresence>
          {following.map((id) => (
            <Follow key={id} id={id} />
          ))}
        </AnimatePresence>
      </div>
    </>
  );
}

const FORM = 'operate-confirm';
const VARIANT: Record<Danger, 'primary' | 'warning' | 'danger'> = { low: 'primary', medium: 'warning', high: 'danger' };

function Confirm({ request }: { request: ActionRequest }) {
  const leave = useOperateStore((s) => s.leave);
  const watch = useOperateStore((s) => s.watch);
  const [typed, setTyped] = useState('');
  const { data, error } = useActionPreview(request);
  const start = useOperateAction(endpoints.operate.start);
  // What can't be taken back is confirmed by name, so nobody does it to the wrong host
  const byName = data?.danger === 'high';
  const ready = data !== undefined && data.problem === null && (!byName || typed.trim() === data.host);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready && !start.isPending) start.mutate(request, { onSuccess: ({ operation }) => watch(operation.id) });
  }

  return (
    <Modal
      open
      onClose={() => leave()}
      title={data ? data.label : 'One moment'}
      subtitle={data?.host}
      busy={start.isPending}
      icon={data?.danger === 'low' ? <Zap className="size-4" /> : <TriangleAlert className={cn('size-4', data?.danger === 'high' ? 'text-crit' : 'text-warn')} />}
      footer={
        <>
          <Button variant="ghost" onClick={() => leave()} disabled={start.isPending}>
            {data?.problem ? 'Close' : 'Cancel'}
          </Button>
          {data && !data.problem && (
            <Button type="submit" form={FORM} variant={VARIANT[data.danger]} disabled={!ready || start.isPending}>
              {start.isPending ? 'Starting…' : data.label}
            </Button>
          )}
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-4">
        {!data && !error && <Skeleton className="h-14" />}
        {data?.problem ? <Obstacle text={data.problem} /> : data && <Effects items={data.effect} />}
        {data && byName && !data.problem && (
          <FormRow label={`Type ${data.host} to confirm`}>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} className={cn(FIELD, 'font-mono')} />
          </FormRow>
        )}
        <Problem error={error ?? start.error} />
      </form>
    </Modal>
  );
}

function Watch({ id }: { id: string }) {
  const leave = useOperateStore((s) => s.leave);
  const { operation: o, text, skipped, error } = useOperation(id);
  const now = useClock(1_000).getTime();
  const running = o?.status === 'running';
  return (
    <Modal
      open
      onClose={() => leave(running ? id : undefined)}
      title={o?.label ?? 'One moment'}
      subtitle={o ? `${o.hostName}, by ${o.by}` : undefined}
      size="lg"
      icon={o && <StatusIcon status={OPERATION_STATUS[o.status]} />}
      footer={
        <>
          {running && <p className="mr-auto text-xs text-text-muted">It goes on when you close this.</p>}
          <Button variant={running ? 'ghost' : 'primary'} onClick={() => leave(running ? id : undefined)}>
            Close
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {o ? (
          <>
            <p role="status" className="text-[13px] text-text-secondary">
              <span className="font-medium text-text-primary">{OPERATION_STATUS[o.status].label}</span>
              {o.message && <span className="wrap-anywhere"> · {o.message}</span>}
            </p>
            <p className="text-xs text-text-muted tabular">
              {formatMoment(o.createdAt, now)}
              {o.endedAt === null ? `, for ${formatSpan(Math.max(0, now - o.createdAt))}` : `, took ${formatSpan(o.endedAt - o.createdAt)}`}
              {o.runId !== null && (
                <>
                  {' · part of '}
                  <Link to={`/runbooks/runs/${o.runId}`} onClick={() => leave(running ? id : undefined)} className="underline decoration-text-faint underline-offset-4 hover:text-text-primary">
                    a run
                  </Link>
                </>
              )}
            </p>
            {text ? <Output text={text} skipped={skipped} className="max-h-[46dvh] min-h-24" /> : !running && <p className="text-xs text-text-muted">It printed nothing.</p>}
          </>
        ) : (
          !error && <Skeleton className="h-40" />
        )}
        <Problem error={error} />
      </div>
    </Modal>
  );
}

/** A quiet word when something that was left running has ended. */
function Follow({ id }: { id: string }) {
  const { operation: o } = useOperation(id);
  const drop = useOperateStore((s) => s.drop);
  const watch = useOperateStore((s) => s.watch);
  const navigate = useNavigate();
  const ended = o !== null && o.status !== 'running';
  const good = o?.status === 'ok';

  useEffect(() => {
    if (!ended || !good) return;
    const timer = window.setTimeout(() => drop(id), 7_000);
    return () => window.clearTimeout(timer);
  }, [ended, good, drop, id]);

  if (!o || !ended) return null;
  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="pointer-events-auto flex items-start gap-3 rounded-xl border border-surface-border bg-surface-elevated p-3 shadow-popover"
    >
      <StatusIcon status={OPERATION_STATUS[o.status]} className="mt-0.5" />
      <button type="button" onClick={() => (o.runId === null ? watch(id) : navigate(`/runbooks/runs/${o.runId}`))} className="min-w-0 flex-1 rounded-xs text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
        <span className="block truncate text-[13px] font-medium text-text-primary">
          {o.label} · {o.hostName}
        </span>
        <span className="line-clamp-2 text-xs text-text-muted">{o.message || OPERATION_STATUS[o.status].label}</span>
      </button>
      <button type="button" onClick={() => drop(id)} aria-label="Dismiss" className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary">
        <X className="size-3.5" />
      </button>
    </motion.div>
  );
}
