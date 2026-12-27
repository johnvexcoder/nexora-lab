import { useMemo, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, FlaskConical, PackageCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { CheckRow, FIELD_INLINE, FormRow, Problem, ROW_BUTTON } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Segmented } from '@/components/ui/primitives';
import { useOperateAction, useOperateHosts } from '@/hooks/useOperate';
import { dependants, suggestStages } from '@/lib/operate';
import type { HostUpdateSummary, RolloutInput } from '@/types/operate';
import { PlanView } from './steps';

const FORM = 'rollout-form';

/** Updates on many hosts: a first one, and the rest only if that went well. */
export function RolloutDialog({ hosts, onClose }: { hosts: HostUpdateSummary[]; onClose: () => void }) {
  const navigate = useNavigate();
  const [security, setSecurity] = useState(hosts.some((h) => (h.security ?? 0) > 0));
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [restart, setRestart] = useState(false);
  const [watch, setWatch] = useState(5);
  // Which group somebody has moved a host to
  const [moved, setMoved] = useState<ReadonlyMap<string, number>>(new Map());
  const plan = useMutation({ mutationFn: endpoints.operate.planRollout });
  const start = useOperateAction(endpoints.operate.startRollout);

  const { hosts: all } = useOperateHosts();

  // Those that matter least to others go first, so a bad update is noticed there
  const due = useMemo(() => {
    const weight = dependants(all);
    return hosts
      .filter((h) => h.online && (security ? h.security !== null && h.security > 0 : h.pending > 0))
      .sort((a, b) => (weight.get(a.key) ?? 0) - (weight.get(b.key) ?? 0) || a.name.localeCompare(b.name));
  }, [hosts, all, security]);
  const suggested = useMemo(() => {
    const chosen = due.filter((h) => !left.has(h.key)).map((h) => h.key);
    return new Map(suggestStages(chosen).flatMap((stage, n) => stage.map((key) => [key, n] as const)));
  }, [due, left]);
  const groupOf = (key: string) => moved.get(key) ?? suggested.get(key) ?? 0;
  const numbers = [...new Set([...suggested.keys()].map(groupOf))].sort((a, b) => a - b);
  const stages = numbers.map((n) => [...suggested.keys()].filter((key) => groupOf(key) === n));
  const input: RolloutInput = { stages, security, restart, watch };
  const busy = plan.isPending || start.isPending;
  const unknown = security ? hosts.filter((h) => h.security === null && h.pending > 0) : [];
  const cannotRestart = restart ? due.filter((h) => suggested.has(h.key) && !h.canRestart) : [];

  /** What was planned is no longer what would run. */
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    plan.reset();
  };

  function submit(e: FormEvent) {
    e.preventDefault();
    if (stages.length > 0 && !busy) {
      start.mutate(input, {
        onSuccess: (r) => {
          onClose();
          navigate(`/runbooks/runs/${r.id}`);
        },
      });
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Install updates"
      subtitle="One group after the other. It stops at the first that fails or sets off an alert."
      size="lg"
      busy={start.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={start.isPending}>
            Cancel
          </Button>
          <Button variant="outline" icon={<FlaskConical />} disabled={stages.length === 0 || busy} onClick={() => plan.mutate(input)}>
            {plan.isPending ? 'Looking…' : 'Dry run'}
          </Button>
          <Button type="submit" form={FORM} variant="warning" icon={<PackageCheck />} disabled={stages.length === 0 || busy}>
            {start.isPending ? 'Starting…' : `Install on ${suggested.size} ${suggested.size === 1 ? 'host' : 'hosts'}`}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-5">
        <FormRow label="What" group hint={unknown.length > 0 ? `Left out, because they don't say which updates are for security: ${unknown.map((h) => h.name).join(', ')}.` : undefined}>
          <Segmented<'security' | 'all'>
            label="What"
            value={security ? 'security' : 'all'}
            onValueChange={(v) => change(setSecurity)(v === 'security')}
            options={[{ value: 'security', label: 'Security updates' }, { value: 'all', label: 'All updates' }]}
            className="self-start"
          />
        </FormRow>
        <FormRow label="Where, and in which order" group>
          {due.length === 0 ? (
            <p className="text-[13px] text-text-muted">No host has {security ? 'security ' : ''}updates right now.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {numbers.map((n, i) => (
                <section key={n} className="rounded-lg border border-surface-border" aria-label={`Group ${i + 1}`}>
                  <h4 className="border-b border-surface-border px-3 py-1.5 text-xs font-medium text-text-muted">{i === 0 ? 'First' : `Then${watch > 0 ? `, after ${watch} quiet minutes` : ''}`}</h4>
                  <ul>
                    {stages[i].map((key) => {
                      const h = due.find((x) => x.key === key)!;
                      return (
                        <li key={key} className="flex items-center gap-2 px-3 py-1.5">
                          <div className="min-w-0 flex-1">
                            <CheckRow checked onChange={() => change(setLeft)(new Set([...left, key]))}>
                              <span className="text-text-primary">{h.name}</span> <span className="text-xs text-text-muted">{security ? h.security : h.pending} packages</span>
                            </CheckRow>
                          </div>
                          <button type="button" aria-label={`${h.name} earlier`} disabled={i === 0} onClick={() => change(setMoved)(new Map([...moved, [key, numbers[i - 1]]]))} className={ROW_BUTTON}>
                            <ChevronUp className="size-3.5" />
                          </button>
                          <button type="button" aria-label={`${h.name} later`} disabled={i === numbers.length - 1 && stages[i].length === 1} onClick={() => change(setMoved)(new Map([...moved, [key, numbers[i + 1] ?? n + 1]]))} className={ROW_BUTTON}>
                            <ChevronDown className="size-3.5" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
              {due.some((h) => left.has(h.key)) && (
                <ul className="flex flex-col gap-1.5 px-3 pt-1">
                  {due
                    .filter((h) => left.has(h.key))
                    .map((h) => (
                      <li key={h.key}>
                        <CheckRow checked={false} onChange={() => change(setLeft)(new Set([...left].filter((k) => k !== h.key)))}>
                          {h.name} <span className="text-xs text-text-muted">left out</span>
                        </CheckRow>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          )}
        </FormRow>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-text-secondary">
            Watch each group for
            <select aria-label="Minutes to watch each group" value={watch} onChange={(e) => change(setWatch)(Number(e.target.value))} className={FIELD_INLINE}>
              {[0, 5, 15, 30, 60, 120].map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? 'no time' : `${m} min`}
                </option>
              ))}
            </select>
            before the next one
          </div>
          <CheckRow checked={restart} onChange={change(setRestart)} hint={cannotRestart.length > 0 ? `These don't allow it, so their restart will fail: ${cannotRestart.map((h) => h.name).join(', ')}.` : 'Everything on them is gone for a few minutes. Without it, a new kernel waits for the next restart.'}>
            Restart hosts that need it
          </CheckRow>
        </div>
        <Problem error={start.error ?? plan.error} />
        {plan.data && <PlanView plan={plan.data.stages} />}
      </form>
    </Modal>
  );
}
