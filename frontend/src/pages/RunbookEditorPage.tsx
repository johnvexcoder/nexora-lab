import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeft, FlaskConical, Trash2 } from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { CheckRow, FIELD, FIELD_AREA, FIELD_INLINE, FormRow, MultiPicker, Problem, ROW_BUTTON } from '@/components/alerts/parts';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { RunDialog } from '@/components/operate/RunDialog';
import { StepsEditor } from '@/components/operate/StepEditor';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/Modal';
import { EmptyState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useAlertRules } from '@/hooks/useAlerts';
import { useOperateAction, useOperateHosts, useRunbooks } from '@/hooks/useOperate';
import { listNames } from '@/lib/alerts';
import { bookOf, dayLabel, hereZone, newBook, PLANNED_DAYS } from '@/lib/operate';
import { bookToYaml, yamlToBook } from '@/lib/runbookYaml';
import { cn } from '@/lib/utils';
import type { Book, BookInput, InputKind } from '@/types/operate';

/** New, a copy of another one, or a change to one that exists. */
export default function RunbookEditorPage() {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const from = params.get('from');
  const { data } = useRunbooks();
  if ((id || from) && !data) return <Skeleton className="mx-auto h-96 w-full max-w-[900px]" />;
  const source = data?.runbooks.find((b) => b.id === (id ?? from));
  if (id && !source) return <EmptyState title="This runbook is gone" copy="Somebody has deleted it." />;
  const start = source ? bookOf(source) : newBook();
  if (!id && source) start.name = `${source.name} (copy)`.slice(0, 80);
  // What others change meanwhile must not replace what is being written
  return <Editor key={id ?? from ?? 'new'} id={id ?? null} start={start} />;
}

const FORM = 'runbook-form';

function Editor({ id, start }: { id: string | null; start: Book }) {
  const navigate = useNavigate();
  const [first] = useState(start);
  const [book, setBook] = useState(start);
  const [mode, setMode] = useState<'form' | 'yaml'>('form');
  const [yaml, setYaml] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [trying, setTrying] = useState<Book | null>(null);
  const [leaving, setLeaving] = useState(false);
  const save = useOperateAction((b: Book) => (id ? endpoints.operate.updateRunbook(id, b) : endpoints.operate.createRunbook(b)));
  const [firstYaml] = useState(() => bookToYaml(start));
  const dirty = mode === 'yaml' ? yaml !== firstYaml : JSON.stringify(book) !== JSON.stringify(first);
  const back = id ? `/runbooks/${encodeURIComponent(id)}` : '/runbooks';

  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [dirty]);

  /** The book as it is written right now, or null after saying what is wrong. */
  function current(): Book | null {
    if (mode === 'form') return book;
    const read = yamlToBook(yaml);
    if ('problem' in read) {
      setProblem(read.problem);
      return null;
    }
    setProblem(null);
    return read.book;
  }

  function show(next: 'form' | 'yaml') {
    if (next === mode) return;
    if (next === 'yaml') setYaml(bookToYaml(book));
    else {
      const b = current();
      if (!b) return;
      setBook(b);
    }
    setProblem(null);
    save.reset();
    setMode(next);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const b = current();
    if (b) save.mutate(b, { onSuccess: ({ runbook }) => navigate(`/runbooks/${encodeURIComponent(runbook.id)}`, { replace: true }) });
  }

  return (
    <form id={FORM} onSubmit={submit} className="mx-auto flex w-full max-w-[900px] flex-col gap-4">
      <button type="button" onClick={() => (dirty ? setLeaving(true) : navigate(back))} className="inline-flex items-center gap-1.5 self-start rounded-xs text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        {id ? 'Back to the runbook' : 'Runbooks'}
      </button>
      <PageHeader
        title={id ? 'Edit runbook' : 'New runbook'}
        actions={
          <>
            <Segmented<'form' | 'yaml'> label="Write it as" value={mode} onValueChange={show} options={[{ value: 'form', label: 'Steps' }, { value: 'yaml', label: 'YAML' }]} />
            <Button variant="outline" icon={<FlaskConical />} onClick={() => setTrying(current())}>
              Dry run
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        Check, act, check again: a step that fails ends the run on that host.
      </PageHeader>
      {(problem || save.error) && (
        <div role="alert" className="rounded-lg border border-crit/30 bg-crit/5 px-3 py-2.5 text-[13px] wrap-anywhere text-text-secondary">
          {problem ?? (save.error instanceof ApiError && save.error.detail ? sentence(save.error.detail) : <Problem error={save.error} />)}
        </div>
      )}
      {mode === 'yaml' ? (
        <textarea
          value={yaml}
          onChange={(e) => setYaml(e.target.value)}
          aria-label="Runbook as YAML"
          spellCheck={false}
          autoCapitalize="off"
          rows={Math.max(24, yaml.split('\n').length + 2)}
          className={cn(FIELD_AREA, 'resize-y bg-surface-input px-4 py-3 font-mono text-[12.5px]')}
        />
      ) : (
        <Fields book={book} onChange={setBook} />
      )}
      {trying && <RunDialog book={trying} onClose={() => setTrying(null)} />}
      <ConfirmModal open={leaving} onClose={() => setLeaving(false)} onConfirm={() => navigate(back)} title="Leave without saving?" description="What you changed is lost." confirmLabel="Leave" cancelLabel="Stay" tone="warning" />
    </form>
  );
}

const sentence = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`;

function Fields({ book: b, onChange }: { book: Book; onChange: (book: Book) => void }) {
  const { hosts } = useOperateHosts();
  const rules = useAlertRules();
  const set = <K extends keyof Book>(key: K, value: Book[K]) => onChange({ ...b, [key]: value });
  const on = useMemo(() => (b.hosts.length > 0 ? hosts.filter((h) => b.hosts.includes(h.key)) : hosts), [hosts, b.hosts]);

  function inputFor(kind: InputKind): BookInput {
    const known = b.inputs.find((i) => i.kind === kind);
    if (known) return known;
    let name: string = kind;
    for (let n = 2; b.inputs.some((i) => i.name === name); n++) name = `${kind}${n}`;
    return { name, label: `${kind[0].toUpperCase()}${kind.slice(1)}`, kind, default: '' };
  }

  return (
    <>
      <Panel id="about" title="What it is for" bodyClassName="flex flex-col gap-4 p-4">
        <FormRow label="Name">
          <input value={b.name} onChange={(e) => set('name', e.target.value)} required maxLength={80} autoComplete="off" className={FIELD} />
        </FormRow>
        <FormRow label="Description">
          <textarea value={b.description} onChange={(e) => set('description', e.target.value)} maxLength={500} rows={2} className={FIELD_AREA} />
        </FormRow>
      </Panel>

      <Panel id="steps" title="Steps">
        <StepsEditor steps={b.steps} inputs={b.inputs} hosts={on} inputFor={inputFor} onChange={(steps, input) => onChange({ ...b, steps, inputs: input && !b.inputs.includes(input) ? [...b.inputs, input] : b.inputs })} />
      </Panel>

      {b.inputs.length > 0 && (
        <Panel id="inputs" title="Asked when it starts">
          <ul className="flex flex-col gap-3">
            {b.inputs.map((input, i) => (
              <li key={i} className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                <FormRow label={`Name of the ${input.kind === 'text' ? 'value' : input.kind}, as {{${input.name}}}`}>
                  <input value={input.label} onChange={(e) => set('inputs', b.inputs.map((x, n) => (n === i ? { ...x, label: e.target.value } : x)))} maxLength={80} placeholder={input.name} autoComplete="off" className={FIELD} />
                </FormRow>
                <FormRow label="If nothing is filled in">
                  <input value={input.default} onChange={(e) => set('inputs', b.inputs.map((x, n) => (n === i ? { ...x, default: e.target.value } : x)))} maxLength={300} placeholder="It has to be" autoComplete="off" className={FIELD} />
                </FormRow>
                <button type="button" aria-label={`Do not ask for ${input.label || input.name}`} onClick={() => set('inputs', b.inputs.filter((_, n) => n !== i))} className={ROW_BUTTON}>
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel id="where" title="Where" bodyClassName="flex flex-col gap-4 p-4">
        <FormRow label="Hosts" group hint={b.hosts.length === 0 ? 'Leave it open to pick them each time, or to use the host of the alert.' : undefined}>
          <MultiPicker
            label="Hosts"
            text={b.hosts.length === 0 ? 'Picked when it starts' : listNames(b.hosts.map((k) => hosts.find((h) => h.key === k)?.name ?? 'a host that is gone'), 6)}
            options={hosts.filter((h) => h.state !== 'agentless').map((h) => ({ key: h.key, name: h.name }))}
            value={b.hosts}
            onChange={(v) => set('hosts', v)}
          />
        </FormRow>
        <FormRow label="Several hosts" group>
          <Segmented<Book['order']> label="Several hosts" value={b.order} onValueChange={(v) => set('order', v)} options={[{ value: 'one-by-one', label: 'One after the other' }, { value: 'together', label: 'All at once' }]} className="self-start" />
        </FormRow>
      </Panel>

      <Panel id="when" title="When" bodyClassName="flex flex-col gap-4 p-4">
        <CheckRow checked={b.schedule !== null} onChange={(yes) => set('schedule', yes ? { days: ['sun'], at: '04:00', timeZone: hereZone(), monthly: false } : null)}>
          On a schedule
        </CheckRow>
        {b.schedule && <ScheduleFields schedule={b.schedule} onChange={(s) => set('schedule', s)} />}
        <CheckRow checked={b.alert !== null} onChange={(yes) => set('alert', yes ? { rules: [], cooldown: 30 } : null)} hint="Runs on the host the alert is about. A container is filled in from the alert, too.">
          When an alert fires
        </CheckRow>
        {b.alert && (
          <div className="flex flex-col gap-3 pl-6.5">
            <FormRow label="Rules" group>
              <MultiPicker
                label="Rules"
                text={b.alert.rules.length === 0 ? 'Choose rules' : listNames(b.alert.rules.map((r) => rules.data?.rules.find((x) => x.id === r)?.name ?? 'a deleted rule'), 6)}
                options={(rules.data?.rules ?? []).map((r) => ({ key: r.id, name: r.name }))}
                value={b.alert.rules}
                onChange={(v) => set('alert', { ...b.alert!, rules: v })}
              />
            </FormRow>
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-text-secondary">
              For the same host and container not again within
              <input type="number" aria-label="Minutes before it may start again" required min={1} max={1_440} value={Number.isFinite(b.alert.cooldown) ? b.alert.cooldown : ''} onChange={(e) => set('alert', { ...b.alert!, cooldown: e.target.valueAsNumber })} className={cn(FIELD_INLINE, 'max-w-20 text-right tabular')} />
              minutes
            </div>
          </div>
        )}
        <CheckRow checked={b.approval === 'required'} onChange={(yes) => set('approval', yes ? 'required' : 'none')} hint="Also when it starts by itself. Administrators who start it by hand don't need to be asked.">
          An administrator has to approve each run
        </CheckRow>
      </Panel>
    </>
  );
}

function ScheduleFields({ schedule: s, onChange }: { schedule: NonNullable<Book['schedule']>; onChange: (s: NonNullable<Book['schedule']>) => void }) {
  return (
    <div className="flex flex-col gap-3 pl-6.5">
      <div role="group" aria-label="Days" className="flex flex-wrap gap-1.5">
        {PLANNED_DAYS.map((d) => {
          const yes = s.days.includes(d);
          return (
            <button
              key={d}
              type="button"
              aria-pressed={yes}
              onClick={() => onChange({ ...s, days: yes ? s.days.filter((x) => x !== d) : [...s.days, d] })}
              className={cn(
                'h-8 w-11 rounded-lg border text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
                yes ? 'border-accent/60 bg-accent/10 text-text-primary' : 'border-surface-border text-text-muted hover:bg-surface-hover hover:text-text-primary',
              )}
            >
              {dayLabel(d)}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-text-secondary">
        at
        <input type="time" aria-label="Time" required value={s.at} onChange={(e) => onChange({ ...s, at: e.target.value })} className={FIELD_INLINE} />
        <span className="text-xs text-text-muted">{s.timeZone} time</span>
      </div>
      <CheckRow checked={s.monthly} onChange={(monthly) => onChange({ ...s, monthly })}>
        Only in the first seven days of a month
      </CheckRow>
    </div>
  );
}
