import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, MessageCircleQuestion, Plus, Trash2, X } from 'lucide-react';
import { CheckRow, FIELD, FIELD_INLINE, FormRow, ROW_BUTTON } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/primitives';
import { METRIC_LABEL, METRIC_UNIT, THRESHOLD_METRICS } from '@/lib/alerts';
import { ACTION_IDS, ACTIONS, CHECK_IDS, CHECKS, choicesFor, grouped, hereZone, inputIn, kindOf, newStep, startArgs, STEP_KINDS, type ArgDef } from '@/lib/operate';
import { cn } from '@/lib/utils';
import type { ActionId, BookInput, CheckId, InputKind, OperateHost, Step, StepArgs, ThresholdMetric } from '@/types/operate';
import { NameField } from './RunDialog';
import { STEP_ICON } from './steps';

interface Shared {
  inputs: BookInput[];
  /** Where it runs, for the names that can be picked. */
  hosts: OperateHost[];
  /** The input that asks for this when the runbook starts, there already or new. */
  inputFor: (kind: InputKind) => BookInput;
}

export function StepsEditor({ steps, onChange, ...shared }: Shared & { steps: Step[]; onChange: (steps: Step[], input?: BookInput) => void }) {
  const move = (i: number, by: number) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-3">
      {steps.length > 0 && (
        <ol className="flex flex-col gap-2">
          {steps.map((step, i) => (
            <li key={i} className="flex gap-3 rounded-lg border border-surface-border px-3 py-3">
              <span className="w-4 shrink-0 pt-1.5 text-right text-xs text-text-muted tabular" aria-hidden="true">
                {i + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <StepFields step={step} label={`Step ${i + 1}`} onChange={(s, input) => onChange(steps.map((x, n) => (n === i ? s : x)), input)} {...shared} />
              </div>
              <div className="flex shrink-0 flex-col sm:flex-row">
                <button type="button" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} className={ROW_BUTTON}>
                  <ArrowUp className="size-3.5" />
                </button>
                <button type="button" aria-label={`Move step ${i + 1} down`} disabled={i === steps.length - 1} onClick={() => move(i, 1)} className={ROW_BUTTON}>
                  <ArrowDown className="size-3.5" />
                </button>
                <button type="button" aria-label={`Remove step ${i + 1}`} onClick={() => onChange(steps.filter((_, n) => n !== i))} className={ROW_BUTTON}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <Menu>
        <MenuTrigger asChild>
          <Button variant="outline" size="sm" icon={<Plus />} className="self-start" disabled={steps.length >= 30}>
            Add step
          </Button>
        </MenuTrigger>
        <MenuContent align="start" className="min-w-72">
          {STEP_KINDS.map(({ kind, label, hint }) => {
            const Icon = STEP_ICON[kind];
            return (
              <MenuItem key={kind} icon={<Icon />} className="h-auto min-h-8 py-1.5" onSelect={() => onChange([...steps, newStep(kind, hereZone())])}>
                <span className="block text-text-primary">{label}</span>
                <span className="block text-xs text-text-muted">{hint}</span>
              </MenuItem>
            );
          })}
        </MenuContent>
      </Menu>
    </div>
  );
}

const ACTION_GROUPS = grouped(ACTION_IDS, (id) => ACTIONS[id].group);
const CHECK_GROUPS = grouped(CHECK_IDS, (id) => CHECKS[id].group);

function Picker<Id extends string>({ label, value, groups, labelOf, onChange }: { label: string; value: Id; groups: Array<[string, Id[]]>; labelOf: (id: Id) => string; onChange: (id: Id) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Id)} className={FIELD}>
      {groups.map(([group, ids]) => (
        <optgroup key={group} label={group}>
          {ids.map((id) => (
            <option key={id} value={id}>
              {labelOf(id)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Keep what still fits when another action or check is picked. */
function carry(defs: ArgDef[], before: ArgDef[], args: StepArgs): StepArgs {
  const kept = defs.filter((d) => before.some((b) => b.name === d.name && b.kind === d.kind) && args[d.name] !== undefined).map((d) => [d.name, args[d.name]]);
  return { ...startArgs(defs), ...Object.fromEntries(kept) };
}

function StepFields({ step: s, label, onChange, ...shared }: Shared & { step: Step; label: string; onChange: (s: Step, input?: BookInput) => void }) {
  const Icon = STEP_ICON[kindOf(s)];
  const head = (children: ReactNode) => (
    <div className="flex items-center gap-2.5">
      <Icon className={cn('size-4 shrink-0', 'do' in s ? 'text-accent' : 'text-text-muted')} aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[13px] text-text-secondary">{children}</div>
    </div>
  );

  if ('do' in s) {
    const defs = ACTIONS[s.do].args;
    return (
      <>
        {head(<Picker<ActionId> label={`${label}, what to do`} value={s.do} groups={ACTION_GROUPS} labelOf={(id) => ACTIONS[id].label} onChange={(id) => onChange({ ...s, do: id, with: carry(ACTIONS[id].args, defs, s.with) })} />)}
        <Args defs={defs} args={s.with} onChange={(args, input) => onChange({ ...s, with: args }, input)} {...shared} />
        <CheckRow checked={s.onFailure === 'continue'} onChange={(on) => onChange({ ...s, onFailure: on ? 'continue' : 'stop' })}>
          Go on even if this fails
        </CheckRow>
      </>
    );
  }
  if ('check' in s) {
    const defs = CHECKS[s.check].args;
    return (
      <>
        {head(<Picker<CheckId> label={`${label}, what to check`} value={s.check} groups={CHECK_GROUPS} labelOf={(id) => CHECKS[id].label} onChange={(id) => onChange({ ...s, check: id, with: carry(CHECKS[id].args, defs, s.with) })} />)}
        <Args defs={defs} args={s.with} onChange={(args, input) => onChange({ ...s, with: args }, input)} {...shared} />
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-text-secondary">
          If not,
          <select aria-label={`${label}, how long to keep looking`} value={s.within ?? 0} onChange={(e) => onChange({ ...s, within: Number(e.target.value) || undefined })} className={FIELD_INLINE}>
            {[...new Set([0, 1, 2, 5, 10, 15, 30, 60, s.within ?? 0])].sort((a, b) => a - b).map((m) => (
              <option key={m} value={m}>
                {m === 0 ? 'don’t wait' : `look again for ${m} min`}
              </option>
            ))}
          </select>
          and then
          <select aria-label={`${label}, what if not`} value={s.otherwise} onChange={(e) => onChange({ ...s, otherwise: e.target.value as typeof s.otherwise })} className={FIELD_INLINE}>
            <option value="stop">stop, it failed</option>
            <option value="finish">stop, all is well</option>
          </select>
        </div>
      </>
    );
  }
  if ('wait' in s) {
    return head(
      <>
        Wait
        <input type="number" aria-label={`${label}, minutes`} min={1} max={1_440} required value={Number.isFinite(s.wait) ? s.wait : ''} onChange={(e) => onChange({ wait: e.target.valueAsNumber })} className={cn(FIELD_INLINE, 'max-w-20 text-right tabular')} />
        minutes
      </>,
    );
  }
  if ('window' in s) {
    const w = s.window;
    return head(
      <>
        Go on between
        <input type="time" aria-label={`${label}, from`} required value={w.from} onChange={(e) => onChange({ window: { ...w, from: e.target.value } })} className={FIELD_INLINE} />
        and
        <input type="time" aria-label={`${label}, to`} required value={w.to} onChange={(e) => onChange({ window: { ...w, to: e.target.value } })} className={FIELD_INLINE} />
        <span className="text-xs text-text-muted">{w.timeZone} time</span>
      </>,
    );
  }
  return head(<input aria-label={`${label}, question`} value={s.approval} onChange={(e) => onChange({ approval: e.target.value })} required maxLength={300} placeholder="Ask an administrator: All well so far, restart the rest?" className={FIELD} />);
}

function Args({ defs, args, onChange, inputs, hosts, inputFor }: Shared & { defs: ArgDef[]; args: StepArgs; onChange: (args: StepArgs, input?: BookInput) => void }) {
  if (defs.length === 0) return null;
  const set = (name: string, value: string | number | boolean) => onChange({ ...args, [name]: value });
  const ask = (name: string, kind: InputKind) => {
    const input = inputFor(kind);
    onChange({ ...args, [name]: `{{${input.name}}}` }, input);
  };
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      {defs.map((d) => {
        const value = args[d.name] ?? d.start;
        const asked = inputIn(value);
        switch (d.kind) {
          case 'flag':
            return (
              <CheckRow key={d.name} checked={value === true} onChange={(on) => set(d.name, on)}>
                {d.label}
              </CheckRow>
            );
          case 'number':
            return (
              <FormRow key={d.name} label={d.label} hint={d.hint}>
                <span className="flex items-center gap-2 text-[13px] text-text-secondary">
                  {typeof value === 'string' ? (
                    <input value={value} onChange={(e) => set(d.name, /^\d+$/.test(e.target.value) ? Number(e.target.value) : e.target.value)} className={cn(FIELD_INLINE, 'max-w-40')} />
                  ) : (
                    <input type="number" required min={0} step="any" value={Number.isFinite(value) ? Number(value) : ''} onChange={(e) => set(d.name, e.target.valueAsNumber)} className={cn(FIELD_INLINE, 'max-w-32 tabular')} />
                  )}
                  {d.name === 'value' && METRIC_UNIT[args.metric as ThresholdMetric]}
                </span>
              </FormRow>
            );
          case 'metric':
            return (
              <FormRow key={d.name} label={d.label}>
                <select value={String(value)} onChange={(e) => set(d.name, e.target.value)} className={FIELD_INLINE}>
                  {THRESHOLD_METRICS.map((m) => (
                    <option key={m} value={m}>
                      {METRIC_LABEL[m]}
                    </option>
                  ))}
                </select>
              </FormRow>
            );
          case 'op':
            return (
              <FormRow key={d.name} label={d.label}>
                <select value={String(value)} onChange={(e) => set(d.name, e.target.value)} className={FIELD_INLINE}>
                  <option value="below">below</option>
                  <option value="above">above</option>
                </select>
              </FormRow>
            );
          default: {
            const kind = d.kind;
            const input = inputs.find((i) => i.name === asked);
            return (
              <div key={d.name} className="w-full">
              <FormRow label={d.label} group>
                {asked !== null ? (
                  <span className="flex h-8 items-center gap-2 text-[13px] text-text-primary">
                    <MessageCircleQuestion className="size-4 text-text-muted" aria-hidden="true" />
                    {input ? `Asked when it starts: ${input.label || input.name}` : `{{${asked}}} is not among what is asked`}
                    <button type="button" aria-label="Name it here instead" onClick={() => set(d.name, '')} className={ROW_BUTTON}>
                      <X className="size-3.5" />
                    </button>
                  </span>
                ) : (
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 basis-56">
                      <NameField label={d.label} choices={choicesFor(kind, hosts)} value={String(value)} onChange={(v) => set(d.name, v)} />
                    </span>
                    <Button variant="ghost" size="sm" icon={<MessageCircleQuestion />} onClick={() => ask(d.name, kind)}>
                      Ask when it starts
                    </Button>
                  </span>
                )}
              </FormRow>
              </div>
            );
          }
        }
      })}
    </div>
  );
}
