import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { endpoints } from '@/api/endpoints';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { useAlertAction } from '@/hooks/useAlerts';
import { ANOMALY_METRICS, CONDITION_KINDS, METRIC_LABEL, METRIC_UNIT, scopeHosts, scopeOf, scopeReady, START_LIMIT, startCondition, suggestName, THRESHOLD_METRICS } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import type { AlertHost, AlertRule, Condition, RuleInput } from '@/types/alerts';
import { FIELD, FIELD_AREA, FIELD_INLINE, FormRow, HostScope, Problem, SeverityPicker } from './parts';
import { RulePreviewBox } from './RulePreviewBox';

const FORM = 'alert-rule-form';

/** Write or change a rule, and see at once what it would have done. */
export function RuleDialog({ start, rule, hosts, onClose }: { start: RuleInput; rule: AlertRule | null; hosts: AlertHost[]; onClose: () => void }) {
  const [name, setName] = useState(start.name);
  const [severity, setSeverity] = useState(start.severity);
  const [condition, setCondition] = useState<Condition>(start.condition);
  const [scope, setScope] = useState(() => scopeOf(start.hosts, start.except));
  const [note, setNote] = useState(start.note);
  const save = useAlertAction((input: RuleInput) => (rule ? endpoints.alerts.updateRule(rule.id, input) : endpoints.alerts.createRule(input)));

  // What the preview depends on. The name and note don't change what a rule does.
  const draft = useMemo<RuleInput | null>(
    () =>
      isComplete(condition) && scopeReady(scope)
        ? { name: 'Preview', severity: 'info', enabled: true, condition, hosts: scopeHosts(scope), except: scope.mode === 'except', note: '' }
        : null,
    [condition, scope],
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    save.mutate({ ...draft, name: name.trim() || suggestName(condition), severity, enabled: start.enabled, note: note.trim() }, { onSuccess: onClose });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={rule ? `Edit ${rule.name}` : 'New rule'}
      size="lg"
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={save.isPending || !draft}>
            {rule ? 'Save rule' : 'Create rule'}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-5">
        <FormRow label="Alert me about" group>
          <div className="grid gap-2 sm:grid-cols-2">
            {CONDITION_KINDS.map(({ kind, label, hint }) => (
              <label key={kind} className="relative flex cursor-pointer flex-col rounded-lg border border-surface-border px-3 py-2 transition-colors hover:bg-surface-hover has-checked:border-accent/60 has-checked:bg-accent/5 has-focus-visible:ring-2 has-focus-visible:ring-accent">
                <input type="radio" name="kind" checked={condition.kind === kind} onChange={() => setCondition(startCondition(kind))} className="sr-only" />
                <span className="text-[13px] font-medium text-text-primary">{label}</span>
                <span className="text-xs text-text-muted">{hint}</span>
              </label>
            ))}
          </div>
        </FormRow>

        <FormRow label="When" group>
          <ConditionFields condition={condition} onChange={setCondition} hosts={hosts} />
        </FormRow>

        <FormRow label="On" group>
          <HostScope hosts={hosts} scope={scope} canExcept onChange={setScope} />
        </FormRow>

        <RulePreviewBox draft={draft} severity={severity} />

        <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_auto]">
          <FormRow label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={suggestName(condition)} autoComplete="off" className={FIELD} />
          </FormRow>
          <FormRow label="Severity" group>
            <SeverityPicker value={severity} onChange={setSeverity} />
          </FormRow>
        </div>

        <FormRow label="What to do about it" hint="Shown with the incident and sent along with the message.">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1_000} rows={2} placeholder="Check the backup drive first." className={FIELD_AREA} />
        </FormRow>
        <Problem error={save.error} />
      </form>
    </Modal>
  );
}

function isComplete(c: Condition): boolean {
  if (!Number.isFinite(c.minutes) || c.minutes < 1) return false;
  if (c.kind === 'metric') return Number.isFinite(c.value);
  if (c.kind === 'log') return c.query.trim() !== '' && Number.isFinite(c.count) && c.count >= 1;
  return true;
}

/* ── The condition, as a sentence with blanks ───────────────────────── */

function Sentence({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 text-[13px] text-text-secondary">{children}</div>;
}

/** Holds what is typed, so a number can be cleared and written anew. */
function NumberField({ value, onChange, label, min, max, step = 1, wide }: { value: number; onChange: (v: number) => void; label: string; min: number; max: number; step?: number | 'any'; wide?: boolean }) {
  const [text, setText] = useState(String(value));
  const [last, setLast] = useState(value);
  // Changed from outside, for example by picking another metric
  if (!Object.is(value, last)) {
    setLast(value);
    if (Number.isFinite(value) && Number(text) !== value) setText(String(value));
  }
  return (
    <input
      type="number"
      required
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value === '' ? NaN : e.target.valueAsNumber);
      }}
      className={cn(FIELD_INLINE, 'text-right tabular', wide ? 'max-w-24' : 'max-w-20')}
    />
  );
}

function ConditionFields({ condition: c, onChange, hosts }: { condition: Condition; onChange: (c: Condition) => void; hosts: AlertHost[] }) {
  switch (c.kind) {
    case 'metric':
      return (
        <Sentence>
          <select aria-label="Metric" value={c.metric} onChange={(e) => onChange({ ...c, metric: e.target.value as typeof c.metric, value: START_LIMIT[e.target.value as typeof c.metric] })} className={FIELD_INLINE}>
            {THRESHOLD_METRICS.map((m) => (
              <option key={m} value={m}>
                {METRIC_LABEL[m]}
              </option>
            ))}
          </select>
          is
          <select aria-label="Above or below" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as typeof c.op })} className={FIELD_INLINE}>
            <option value="above">above</option>
            <option value="below">below</option>
          </select>
          <NumberField label="Limit" value={c.value} min={0} max={METRIC_UNIT[c.metric] === '%' ? 100 : 1_000_000} step="any" onChange={(value) => onChange({ ...c, value })} />
          {METRIC_UNIT[c.metric]} for
          <NumberField label="Minutes" value={c.minutes} min={1} max={60} onChange={(minutes) => onChange({ ...c, minutes })} />
          minutes
        </Sentence>
      );
    case 'absence':
      return (
        <div className="flex flex-col gap-3">
          <Sentence>
            <select aria-label="What" value={c.subject} onChange={(e) => onChange({ ...c, subject: e.target.value as typeof c.subject })} className={FIELD_INLINE}>
              <option value="host">A host has no contact</option>
              <option value="container">A container is not running</option>
              <option value="health">A container fails its health check</option>
            </select>
            for
            <NumberField label="Minutes" value={c.minutes} min={1} max={1_440} onChange={(minutes) => onChange({ ...c, minutes })} />
            minutes
          </Sentence>
          {c.subject !== 'host' && (
            <FormRow label="Which containers" hint="Leave empty for every container that has been running. Separate names with commas. A * stands for anything, and a ! in front leaves a name out.">
              <input list="alert-containers" value={c.containers} onChange={(e) => onChange({ ...c, containers: e.target.value })} maxLength={500} placeholder="postgres, nextcloud*, !watchtower" autoComplete="off" className={FIELD} />
              <datalist id="alert-containers">
                {[...new Set(hosts.flatMap((h) => h.containers))].sort().map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </FormRow>
          )}
        </div>
      );
    case 'log':
      return (
        <div className="flex flex-col gap-3">
          <Sentence>
            <select aria-label="How many" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as typeof c.op, count: e.target.value === 'fewerThan' ? 1 : 5 })} className={FIELD_INLINE}>
              <option value="atLeast">At least</option>
              <option value="fewerThan">Fewer than</option>
            </select>
            <NumberField label="Lines" value={c.count} min={1} max={1_000_000} onChange={(count) => onChange({ ...c, count })} wide />
            matching line{c.count === 1 ? '' : 's'} in
            <NumberField label="Minutes" value={c.minutes} min={1} max={1_440} onChange={(minutes) => onChange({ ...c, minutes })} />
            minutes
          </Sentence>
          <FormRow
            label="Lines that match"
            hint={c.op === 'fewerThan' ? 'Good for things that should happen, like a nightly backup. Counted over all chosen hosts together, or for each host when you pick some.' : 'The same search as on the Logs page. Counted for each host on its own.'}
          >
            <input value={c.query} onChange={(e) => onChange({ ...c, query: e.target.value })} required maxLength={1_000} placeholder='level:error "connection refused"' autoComplete="off" spellCheck={false} className={cn(FIELD, 'font-mono')} />
          </FormRow>
        </div>
      );
    case 'anomaly':
      return (
        <div className="flex flex-col gap-3">
          <Sentence>
            <select aria-label="Metric" value={c.metric} onChange={(e) => onChange({ ...c, metric: e.target.value as typeof c.metric })} className={FIELD_INLINE}>
              {ANOMALY_METRICS.map((m) => (
                <option key={m} value={m}>
                  {METRIC_LABEL[m]}
                </option>
              ))}
            </select>
            is
            <select aria-label="Direction" value={c.direction} onChange={(e) => onChange({ ...c, direction: e.target.value as typeof c.direction })} className={FIELD_INLINE}>
              <option value="above">above</option>
              <option value="below">below</option>
              <option value="both">above or below</option>
            </select>
            its usual range for
            <select aria-label="Minutes" value={c.minutes} onChange={(e) => onChange({ ...c, minutes: Number(e.target.value) })} className={FIELD_INLINE}>
              {[...new Set([10, 15, 30, 45, 60, 120, c.minutes])].sort((a, b) => a - b).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            minutes
          </Sentence>
          <FormRow label="Speak up" hint="Learned from each host's own last two weeks. Needs at least three days of history.">
            <select value={c.sensitivity} onChange={(e) => onChange({ ...c, sensitivity: e.target.value as typeof c.sensitivity })} className={cn(FIELD, 'max-w-72')}>
              <option value="low">Only when it is far off</option>
              <option value="medium">When it is clearly off</option>
              <option value="high">Already when it is a little off</option>
            </select>
          </FormRow>
        </div>
      );
  }
}
