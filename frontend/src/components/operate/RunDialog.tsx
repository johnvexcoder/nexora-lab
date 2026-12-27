import { useId, useMemo, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { FlaskConical, Play } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, MultiPicker, Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useOperateAction, useOperateHosts, useServices } from '@/hooks/useOperate';
import { listNames } from '@/lib/alerts';
import { bookOf, choicesFor, type Choice } from '@/lib/operate';
import { useAuthStore } from '@/store/auth';
import type { Book, BookInput, OperateHost } from '@/types/operate';
import { PlanView } from './steps';

const FORM = 'run-form';

/** Say where and with what, look at what would happen, and start it. Without an id it can only be tried. */
export function RunDialog({ book, id, onClose }: { book: Book; id?: string; onClose: () => void }) {
  const { hosts, halted } = useOperateHosts();
  const navigate = useNavigate();
  const canManage = useAuthStore((s) => s.has)('runbooks.manage');
  const [chosen, setChosen] = useState(book.hosts);
  const [inputs, setInputs] = useState<Record<string, string>>(() => Object.fromEntries(book.inputs.map((i) => [i.name, i.default])));
  const plan = useMutation({ mutationFn: () => endpoints.operate.planRunbook(bookOf(book), chosen, inputs) });
  const start = useOperateAction(() => endpoints.operate.startRunbook(id!, chosen, inputs));
  const waits = book.approval === 'required' && !canManage;
  const on = useMemo(() => hosts.filter((h) => chosen.includes(h.key)), [hosts, chosen]);
  const ready = chosen.length > 0 && book.inputs.every((i) => (inputs[i.name] ?? '').trim() || i.default);
  const busy = plan.isPending || start.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    if (!id) return plan.mutate();
    start.mutate(undefined, {
      onSuccess: (r) => {
        onClose();
        navigate(`/runbooks/runs/${r.id}`);
      },
    });
  }

  /** What was planned is no longer what would run. */
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    plan.reset();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={id ? `Run ${book.name}` : `Try ${book.name || 'this runbook'}`}
      subtitle={id ? undefined : 'Looks at the hosts and says what would happen. Changes nothing.'}
      size="lg"
      busy={start.isPending}
      footer={
        <>
          {waits && id && <p className="mr-auto text-xs text-text-muted">An administrator has to approve it first.</p>}
          <Button variant="ghost" onClick={onClose} disabled={start.isPending}>
            {id ? 'Cancel' : 'Close'}
          </Button>
          <Button variant={id ? 'outline' : 'primary'} icon={<FlaskConical />} type={id ? 'button' : 'submit'} form={id ? undefined : FORM} onClick={id ? () => plan.mutate() : undefined} disabled={!ready || busy}>
            {plan.isPending ? 'Looking…' : 'Dry run'}
          </Button>
          {id && (
            <Button type="submit" form={FORM} icon={<Play />} disabled={!ready || busy || halted !== null}>
              {start.isPending ? 'Starting…' : waits ? 'Ask to run' : 'Run'}
            </Button>
          )}
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-5">
        <FormRow label="On" group hint={chosen.length > 1 ? (book.order === 'together' ? 'All of them at the same time.' : 'One after the other. It stops at the first that fails.') : undefined}>
          <MultiPicker
            label="Hosts"
            text={chosen.length === 0 ? 'Choose hosts' : listNames(chosen.map((k) => hosts.find((h) => h.key === k)?.name ?? 'a host that is gone'))}
            options={hosts.filter((h) => h.state !== 'agentless').map((h) => ({ key: h.key, name: h.name }))}
            value={chosen}
            onChange={change(setChosen)}
          />
        </FormRow>
        {book.inputs.map((i) => (
          <FormRow key={i.name} label={i.label || i.name}>
            <InputField input={i} hosts={on} value={inputs[i.name] ?? ''} onChange={change((v: string) => setInputs((all) => ({ ...all, [i.name]: v })))} />
          </FormRow>
        ))}
        {halted && <p className="text-xs text-warn">{halted} Nothing can be started now.</p>}
        <Problem error={start.error ?? plan.error} />
        {plan.data && <PlanView plan={plan.data.stages} />}
      </form>
    </Modal>
  );
}

function InputField({ input, hosts, value, onChange }: { input: BookInput; hosts: OperateHost[]; value: string; onChange: (v: string) => void }) {
  if (input.kind === 'service') return <ServiceField hosts={hosts} value={value} onChange={onChange} placeholder={input.default} />;
  return <NameField choices={choicesFor(input.kind, hosts)} value={value} onChange={onChange} placeholder={input.default} />;
}

/** Only one host is asked for its services; the names tend to be the same. */
function ServiceField({ hosts, ...rest }: { hosts: OperateHost[]; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const first = hosts.find((h) => h.state === 'ready' && h.allow.includes('services'));
  const { data } = useServices(first?.key ?? '', first !== undefined);
  return <NameField {...rest} choices={(data?.services ?? []).filter((s) => s.manage).map((s) => ({ value: s.name, hint: s.description }))} />;
}

/** Type a name or pick one that is known. */
export function NameField({ choices, value, onChange, placeholder, label }: { choices: Choice[]; value: string; onChange: (v: string) => void; placeholder?: string; label?: string }) {
  const id = useId();
  return (
    <>
      <input list={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label} maxLength={300} autoComplete="off" autoCapitalize="off" spellCheck={false} className={FIELD} />
      <datalist id={id}>
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.hint}
          </option>
        ))}
      </datalist>
    </>
  );
}
