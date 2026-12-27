import { useState, type FormEvent } from 'react';
import { endpoints } from '@/api/endpoints';
import { toLocalInput } from '@/components/mission/CustomWindow';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Segmented } from '@/components/ui/primitives';
import { useAlertAction } from '@/hooks/useAlerts';
import { listNames, scopeHosts, scopeOf, scopeReady, WEEK } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import type { AlertHost, AlertRule, MuteInput } from '@/types/alerts';
import { FIELD, FormRow, HostScope, MultiPicker, Problem } from './parts';

const FORM = 'alert-mute-form';
const HOUR = 3_600_000;
const LENGTHS = [
  { ms: HOUR, label: '1 hour' },
  { ms: 4 * HOUR, label: '4 hours' },
  { ms: 24 * HOUR, label: '1 day' },
  { ms: 7 * 24 * HOUR, label: '1 week' },
];
/** Monday first, as people plan their week. */
const DAYS = [1, 2, 3, 4, 5, 6, 0];

export type MuteStart = Pick<MuteInput, 'kind' | 'name' | 'hosts' | 'rules'>;

export function MuteDialog({ start, hosts, rules, onClose }: { start: MuteStart; hosts: AlertHost[]; rules: AlertRule[]; onClose: () => void }) {
  const [opened] = useState(() => Date.now());
  const [kind, setKind] = useState(start.kind);
  const [name, setName] = useState(start.name);
  const [scope, setScope] = useState(() => scopeOf(start.hosts));
  const [chosen, setChosen] = useState(start.rules);
  const [length, setLength] = useState(LENGTHS[0].ms);
  const [plan, setPlan] = useState<'once' | 'weekly'>('once');
  const [from, setFrom] = useState(() => toLocalInput(opened));
  const [to, setTo] = useState(() => toLocalInput(opened + 2 * HOUR));
  const [days, setDays] = useState([0]);
  const [at, setAt] = useState('03:00');
  const [minutes, setMinutes] = useState(60);
  const [error, setError] = useState<string | null>(null);
  const save = useAlertAction((mute: MuteInput) => endpoints.alerts.createMute(mute));
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!scopeReady(scope)) return setError('Choose at least one host.');
    const mute: MuteInput = { kind, name: name.trim(), hosts: scopeHosts(scope), rules: chosen, endsAt: null, repeat: null };
    if (kind === 'silence') mute.endsAt = Date.now() + length;
    else if (plan === 'weekly') {
      if (days.length === 0) return setError('Choose at least one day.');
      mute.repeat = { days, start: at, minutes, timeZone: zone };
    } else {
      mute.startsAt = new Date(from).getTime();
      mute.endsAt = new Date(to).getTime();
      if (!(mute.endsAt > mute.startsAt)) return setError('The end must be after the start.');
      if (mute.endsAt <= Date.now()) return setError('That is already over.');
    }
    save.mutate(mute, { onSuccess: onClose });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={kind === 'silence' ? 'New silence' : 'Plan maintenance'}
      subtitle="Matching alerts are still recorded, but open no incident and send no message."
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={save.isPending}>
            {kind === 'silence' ? 'Start silence' : 'Save'}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-5">
        <Segmented<MuteInput['kind']>
          label="Kind"
          value={kind}
          onValueChange={setKind}
          options={[
            { value: 'silence', label: 'Quiet from now on' },
            { value: 'maintenance', label: 'Planned maintenance' },
          ]}
          className="self-start"
        />

        <FormRow label="What for">
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoComplete="off" placeholder={kind === 'silence' ? 'Waiting for the new disk' : 'Monthly updates'} className={FIELD} />
        </FormRow>

        {kind === 'silence' ? (
          <FormRow label="For how long" group>
            <Segmented<string> label="For how long" value={String(length)} onValueChange={(v) => setLength(Number(v))} options={LENGTHS.map((l) => ({ value: String(l.ms), label: l.label }))} className="self-start" />
          </FormRow>
        ) : (
          <FormRow label="When" group>
            <Segmented<'once' | 'weekly'> label="How often" value={plan} onValueChange={setPlan} options={[{ value: 'once', label: 'Once' }, { value: 'weekly', label: 'Every week' }]} className="self-start" />
            {plan === 'once' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <FormRow label="From">
                  <input type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} className={FIELD} />
                </FormRow>
                <FormRow label="To">
                  <input type="datetime-local" required value={to} onChange={(e) => setTo(e.target.value)} className={FIELD} />
                </FormRow>
              </div>
            ) : (
              <>
                <div role="group" aria-label="Days" className="flex flex-wrap gap-1.5">
                  {DAYS.map((d) => {
                    const on = days.includes(d);
                    return (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d])}
                        className={cn(
                          'h-8 w-11 rounded-lg border text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
                          on ? 'border-accent/60 bg-accent/10 text-text-primary' : 'border-surface-border text-text-muted hover:bg-surface-hover hover:text-text-primary',
                        )}
                      >
                        {WEEK[d]}
                      </button>
                    );
                  })}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormRow label="Starts at" hint={`${zone} time`}>
                    <input type="time" required value={at} onChange={(e) => setAt(e.target.value)} className={FIELD} />
                  </FormRow>
                  <FormRow label="Lasts">
                    <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={FIELD}>
                      {[15, 30, 60, 120, 180, 240, 360, 480, 720].map((m) => (
                        <option key={m} value={m}>
                          {m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`}
                        </option>
                      ))}
                    </select>
                  </FormRow>
                </div>
              </>
            )}
          </FormRow>
        )}

        <FormRow label="On" group>
          <HostScope hosts={hosts} scope={scope} onChange={setScope} />
        </FormRow>
        <FormRow label="Rules" group>
          <MultiPicker
            label="Rules"
            text={chosen.length === 0 ? 'All rules' : listNames(chosen.map((id) => rules.find((r) => r.id === id)?.name ?? 'a deleted rule'))}
            options={rules.map((r) => ({ key: r.id, name: r.name }))}
            value={chosen}
            onChange={setChosen}
          />
        </FormRow>
        {error && (
          <p role="alert" className="text-xs text-crit">
            {error}
          </p>
        )}
        <Problem error={save.error} />
      </form>
    </Modal>
  );
}
