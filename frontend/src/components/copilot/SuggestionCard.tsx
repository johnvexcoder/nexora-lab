import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Hand } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Effects, Obstacle } from '@/components/operate/parts';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Status';
import { useSuggestion } from '@/hooks/useCopilot';
import { useOperateAction } from '@/hooks/useOperate';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useOperateStore } from '@/store/operate';
import type { Suggestion } from '@/types/ai';
import type { Danger } from '@/types/operate';

const VARIANT: Record<Danger, 'primary' | 'warning' | 'danger'> = { low: 'primary', medium: 'warning', high: 'danger' };

/** One suggestion by its id, as it stands now. */
export function SuggestionById({ id }: { id: string }) {
  const { data, isError } = useSuggestion(id);
  if (data) return <SuggestionCard suggestion={data} />;
  return isError ? <p className="text-xs text-text-muted">This suggestion is not kept any more.</p> : <Skeleton className="h-24" />;
}

/** What an AI would do. Nothing happens until somebody who may do it says yes, here. */
export function SuggestionCard({ suggestion: s, full = false }: { suggestion: Suggestion; full?: boolean }) {
  const me = useAuthStore((st) => st.user?.username);
  const watch = useOperateStore((st) => st.watch);
  const [typed, setTyped] = useState('');
  const approve = useOperateAction(() => endpoints.ai.approve(s.id));
  const dismiss = useOperateAction(() => endpoints.ai.dismiss(s.id));
  const busy = approve.isPending || dismiss.isPending;
  const open = s.status === 'open';
  // What can't be taken back is confirmed by name, as everywhere
  const ready = !s.problem && (!s.confirm || typed.trim() === s.confirm);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready && !busy) approve.mutate(undefined, { onSuccess: ({ operation }) => operation && watch(operation) });
  }

  return (
    <form onSubmit={submit} className={cn('flex flex-col gap-2.5 rounded-lg border bg-surface-input p-3', open ? 'border-accent-border' : 'border-surface-border')}>
      <div className="flex items-start gap-2.5">
        <Hand className={cn('mt-0.5 size-4 shrink-0', open ? 'text-accent' : 'text-text-faint')} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium wrap-anywhere text-text-primary">
            {s.label}
            {s.hostName && <span className="font-normal text-text-muted"> on {s.hostName}</span>}
          </p>
          {full && (
            <p className="text-xs text-text-muted">
              {s.source}, asked by {s.by}
            </p>
          )}
        </div>
      </div>
      {s.reason && <p className="text-xs leading-relaxed wrap-anywhere text-text-muted">{s.reason}</p>}
      {open && s.effect.length > 0 && <Effects items={s.effect} className="text-xs!" />}
      {open && s.problem && <Obstacle text={s.problem} className="text-xs!" />}
      {open && s.mayApprove && s.confirm && !s.problem && (
        <FormRow label={`Type ${s.confirm} to confirm`}>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} className={cn(FIELD, 'font-mono')} />
        </FormRow>
      )}
      <Problem error={approve.error ?? dismiss.error} />
      {open ? (
        <div className="flex flex-wrap items-center gap-2">
          {s.mayApprove && (
            <Button type="submit" size="sm" variant={VARIANT[s.danger]} disabled={!ready || busy}>
              {approve.isPending ? 'Starting…' : 'Approve and do it'}
            </Button>
          )}
          {(s.mayApprove || s.by === me) && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => dismiss.mutate(undefined)}>
              Dismiss
            </Button>
          )}
          {!s.mayApprove && <span className="text-xs text-text-muted">Somebody with more rights has to approve it.</span>}
        </div>
      ) : (
        <Outcome suggestion={s} onWatch={watch} />
      )}
    </form>
  );
}

const LINK = 'inline-flex items-center gap-1 rounded-xs text-xs font-medium text-text-secondary hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent';

function Outcome({ suggestion: s, onWatch }: { suggestion: Suggestion; onWatch: (id: string) => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
      <span>{s.status === 'approved' ? `Approved by ${s.decidedBy}` : s.status === 'dismissed' ? `Dismissed by ${s.decidedBy}` : 'Nobody decided in time'}</span>
      {s.outcome &&
        (s.kind === 'runbook' ? (
          <Link to={`/runbooks/runs/${s.outcome}`} className={LINK}>
            See the run <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
        ) : (
          <button type="button" onClick={() => onWatch(s.outcome!)} className={LINK}>
            See how it went <ArrowRight className="size-3" aria-hidden="true" />
          </button>
        ))}
    </div>
  );
}
