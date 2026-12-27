import { formatMoment, formatSpan } from '@/lib/alerts';
import { OPERATION_STATUS } from '@/lib/operate';
import { useOperateStore } from '@/store/operate';
import type { Operation } from '@/types/operate';
import { StatusIcon } from './parts';

/** Actions, newest first. Each opens with what it printed. */
export function OperationList({ operations, now, host = true }: { operations: Operation[]; now: number; host?: boolean }) {
  const watch = useOperateStore((s) => s.watch);
  return (
    <ul className="divide-y divide-surface-border/70">
      {operations.map((o) => (
        <li key={o.id}>
          <button type="button" onClick={() => watch(o.id)} className="flex w-full min-w-0 items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-hover/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
            <StatusIcon status={OPERATION_STATUS[o.status]} className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-text-primary">
                {o.label}
                {host && <span className="font-normal text-text-muted"> on {o.hostName}</span>}
              </span>
              <span className="block truncate text-xs text-text-muted">{[o.status !== 'ok' && o.message, o.by].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="shrink-0 pt-0.5 text-right text-xs text-text-secondary tabular">
              <time dateTime={new Date(o.createdAt).toISOString()}>{formatMoment(o.createdAt, now)}</time>
              <span className="block text-text-muted">{o.endedAt === null ? 'running' : formatSpan(o.endedAt - o.createdAt)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
