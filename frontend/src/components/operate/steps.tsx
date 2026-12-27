import { useState } from 'react';
import { ChevronRight, CircleHelp, Clock, Eye, MoonStar, Zap, type LucideIcon } from 'lucide-react';
import { formatMoment, formatSpan } from '@/lib/alerts';
import { describeOtherwise, describeStep, kindOf, STEP_STATUS, type StepKind } from '@/lib/operate';
import { cn } from '@/lib/utils';
import { useOperateStore } from '@/store/operate';
import type { BookInput, Plan, RunDetail, RunLane, Step } from '@/types/operate';
import { Effects, StatusIcon } from './parts';

export const STEP_ICON: Record<StepKind, LucideIcon> = { do: Zap, check: Eye, wait: Clock, window: MoonStar, approval: CircleHelp };

/** The steps of a runbook, to read. */
export function StepList({ steps, inputs }: { steps: Step[]; inputs: BookInput[] }) {
  return (
    <ol className="flex flex-col">
      {steps.map((step, i) => {
        const Icon = STEP_ICON[kindOf(step)];
        const otherwise = describeOtherwise(step);
        return (
          <li key={i} className="relative flex gap-3 pb-4 last:pb-0">
            {i < steps.length - 1 && <span className="absolute top-7 bottom-1 left-3 w-px -translate-x-1/2 bg-surface-border" aria-hidden="true" />}
            <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md border border-surface-border bg-surface-input', 'do' in step ? 'text-accent' : 'text-text-muted')}>
              <Icon className="size-3.5" aria-hidden="true" />
            </span>
            <p className="min-w-0 pt-0.5 text-[13px] leading-relaxed wrap-anywhere text-text-primary">
              {describeStep(step, inputs)}
              {otherwise && <span className="text-text-muted">, {otherwise}</span>}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

const ANSWER = { yes: { label: 'Yes', tone: 'good' }, no: { label: 'No', tone: 'warn' }, later: { label: 'Not known yet', tone: 'quiet' } } as const;

/** What a dry run found: what each step would do, and whether it could. */
export function PlanView({ plan }: { plan: Plan }) {
  const problems = plan.flat().filter((l) => l.steps.some((s) => s.problem)).length;
  const lanes = plan.flat().length;
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="flex items-center gap-2 text-[13px] text-text-secondary">
        <StatusIcon status={problems > 0 ? { label: 'Not everywhere', tone: 'bad' } : { label: 'Fine', tone: 'good' }} />
        {problems === 0 ? 'It could run like this. Nothing was changed.' : lanes === 1 ? 'It would fail. Nothing was changed.' : `It would fail on ${problems} of ${lanes} hosts. Nothing was changed.`}
      </p>
      {plan.map((stage, n) => (
        <section key={n} className="rounded-lg border border-surface-border">
          {plan.length > 1 && <h4 className="border-b border-surface-border px-3 py-1.5 text-xs font-medium text-text-muted">{n === 0 ? 'First' : 'Then, if that went well'}</h4>}
          {stage.map((lane) => (
            <PlanLane key={lane.host} lane={lane} open={lanes === 1 || lane.steps.some((s) => s.problem)} />
          ))}
        </section>
      ))}
    </div>
  );
}

function PlanLane({ lane, open }: { lane: Plan[number][number]; open: boolean }) {
  const problem = lane.steps.some((s) => s.problem);
  return (
    <details open={open} className="group border-b border-surface-border/70 last:border-b-0">
      <summary className="flex h-9 cursor-pointer list-none items-center gap-2 px-3 text-[13px] font-medium text-text-primary hover:bg-surface-hover/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
        <ChevronRight className="size-3.5 text-text-muted transition-transform group-open:rotate-90" aria-hidden="true" />
        {lane.name}
        {problem && <StatusIcon status={{ label: 'Would fail', tone: 'bad' }} className="ml-auto size-3.5" />}
      </summary>
      <ol className="flex flex-col gap-3 px-3 pt-1 pb-3 pl-8">
        {lane.steps.map((s, i) => (
          <li key={i} className="flex flex-col gap-1">
            <p className="text-[13px] text-text-primary">{s.label}</p>
            {s.problem ? (
              <p className="text-xs leading-relaxed wrap-anywhere text-crit">{s.problem}</p>
            ) : s.effect ? (
              <Effects items={s.effect} className="text-xs! [&_li]:text-xs" />
            ) : (
              s.now && (
                <p className="flex items-start gap-1.5 text-xs leading-relaxed text-text-muted">
                  <StatusIcon status={ANSWER[s.now.is]} className="mt-0.5 size-3.5" />
                  Right now: {s.now.says}
                </p>
              )
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** A run on its way: groups of hosts, and how far each of them is. */
export function RunLanes({ run, now }: { run: RunDetail; now: number }) {
  const total = run.stages.flat().length;
  return (
    <div className="flex flex-col gap-4">
      {run.stages.map((stage, n) => (
        <section key={n} className="flex flex-col gap-2" aria-label={run.stages.length > 1 ? `Group ${n + 1}` : undefined}>
          {run.stages.length > 1 && (
            <h2 className="eyebrow">
              {total === run.stages.length ? `${n + 1} of ${total}` : `Group ${n + 1} of ${run.stages.length}${stage.length > 1 ? `, ${stage.length} hosts at once` : ''}`}
            </h2>
          )}
          {stage.map((lane) => (
            <LaneCard key={lane.host} lane={lane} labels={run.steps} now={now} alone={total <= 2} waits={run.status === 'approval'} />
          ))}
        </section>
      ))}
    </div>
  );
}

function LaneCard({ lane, labels, now, alone, waits }: { lane: RunLane; labels: string[]; now: number; alone: boolean; waits: boolean }) {
  const watch = useOperateStore((s) => s.watch);
  // Opens by itself while something happens there, until somebody decides otherwise
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? (alone || lane.status === 'running' || lane.status === 'failed');
  const at = lane.steps.findIndex((s) => s.status === 'running' || s.status === 'approval');
  const asks = waits && lane.steps.some((s) => s.status === 'approval');
  const status = asks ? STEP_STATUS.approval : STEP_STATUS[lane.status];
  return (
    <div className="card overflow-hidden">
      <button type="button" aria-expanded={open} onClick={() => setChosen(!open)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-hover/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
        <StatusIcon status={status} />
        <span className="text-[13px] font-medium text-text-primary">{lane.name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-text-muted">{lane.message ?? (at >= 0 ? labels[at] : status.label)}</span>
        <ChevronRight className={cn('size-3.5 shrink-0 text-text-muted transition-transform', open && 'rotate-90')} aria-hidden="true" />
      </button>
      {open && (
        <ol className="flex flex-col gap-0.5 border-t border-surface-border/70 px-4 py-2.5">
          {lane.steps.map((s, i) => (
            <li key={i} className="flex items-start gap-3 py-1">
              <StatusIcon status={STEP_STATUS[s.status]} className="mt-0.5 size-3.5" />
              <div className="min-w-0 flex-1">
                <p className={cn('text-[13px] wrap-anywhere', s.status === 'waiting' || s.status === 'skipped' ? 'text-text-muted' : 'text-text-primary')}>{labels[i]}</p>
                {s.message && <p className={cn('text-xs leading-relaxed wrap-anywhere', s.status === 'failed' ? 'text-crit' : 'text-text-muted')}>{s.message}</p>}
              </div>
              {s.operation && (
                <button type="button" onClick={() => watch(s.operation!)} className="shrink-0 rounded-xs text-xs text-text-secondary underline decoration-text-faint underline-offset-4 hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                  Output
                </button>
              )}
              {s.startedAt !== undefined && (
                <span className="w-16 shrink-0 text-right text-xs text-text-muted tabular" title={formatMoment(s.startedAt, now)}>
                  {formatSpan(Math.max(0, (s.endedAt ?? now) - s.startedAt))}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
