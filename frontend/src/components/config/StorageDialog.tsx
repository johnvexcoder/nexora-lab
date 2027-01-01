import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { DEFAULT_PLAN, estimate, formatSize, inUnit, STORAGE_LABEL, tooOften, UNITS } from '@/lib/copies';
import { cn } from '@/lib/utils';
import type { CopyPlan, CopySizes, CopyStorage, StorageInput, StorageKind } from '@/types/copies';
import { Snippet } from './ApiAccess';

const FORM = 'copy-storage-form';

interface FieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  number?: boolean;
  placeholder?: string;
  hint?: string;
  initial?: string;
}

const FIELDS: Record<StorageKind, FieldSpec[]> = {
  folder: [{ key: 'path', label: 'Folder', placeholder: '/copies', hint: "As Nexora sees it. In Docker, mount the NAS or disk on the machine and pass it on to the backend container first: the guide shows how." }],
  s3: [
    { key: 'endpoint', label: 'Address', placeholder: 'https://s3.eu-central-1.amazonaws.com', hint: 'Google Cloud, with an HMAC key: https://storage.googleapis.com. Cloudflare R2: https://ACCOUNT_ID.r2.cloudflarestorage.com. Backblaze B2: https://s3.REGION.backblazeb2.com.' },
    { key: 'bucket', label: 'Bucket', placeholder: 'my-nexora-copies' },
    { key: 'region', label: 'Region', initial: 'auto', hint: 'Like eu-central-1. For Google Cloud and Cloudflare R2, auto.' },
    { key: 'folder', label: 'Folder in the bucket', optional: true },
    { key: 'accessKeyId', label: 'Access key ID' },
    { key: 'secretAccessKey', label: 'Secret access key', secret: true },
  ],
  webdav: [
    { key: 'url', label: 'Address of the folder', placeholder: 'https://nas.lan:5006/backups' },
    { key: 'username', label: 'User name' },
    { key: 'password', label: 'Password', secret: true, hint: 'With Nextcloud, make an app password for Nexora.' },
  ],
  sftp: [
    { key: 'host', label: 'Machine', placeholder: 'nas.lan' },
    { key: 'port', label: 'Port', initial: '22', number: true },
    { key: 'username', label: 'User name', placeholder: 'nexora' },
    { key: 'folder', label: 'Folder', placeholder: '/volume1/backups', hint: 'It has to be there already.' },
  ],
};

export function StorageDialog({ storage, sizes, onSave, onClose }: { storage: CopyStorage | null; sizes: CopySizes | null; onSave: (input: StorageInput) => Promise<void>; onClose: () => void }) {
  const [kind, setKind] = useState<StorageKind>(storage?.kind ?? 'folder');
  const [name, setName] = useState(storage?.name ?? '');
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(storage?.config ?? {}).map(([k, v]) => [k, String(v)])));
  const [plan, setPlan] = useState<CopyPlan>(storage?.plan ?? DEFAULT_PLAN);
  const save = useMutation({ mutationFn: onSave, onSuccess: onClose });
  const valueOf = (f: FieldSpec) => values[f.key] ?? (storage ? '' : (f.initial ?? ''));
  const keep = (change: Partial<CopyPlan['keep']>) => setPlan({ ...plan, keep: { ...plan.keep, ...change } });

  function submit(e: FormEvent) {
    e.preventDefault();
    const config: StorageInput['config'] = {};
    const secrets: Record<string, string> = {};
    for (const f of FIELDS[kind]) {
      const value = f.secret ? valueOf(f) : valueOf(f).trim();
      if (value === '') continue;
      if (f.secret) secrets[f.key] = value;
      else config[f.key] = f.number ? Number(value) : value;
    }
    save.mutate({ name: name.trim() || STORAGE_LABEL[kind], kind, enabled: storage?.enabled ?? true, config, secrets, plan });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={storage ? `Edit ${storage.name}` : 'Add a storage'}
      size="lg"
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={save.isPending}>
            {save.isPending ? 'Trying it out…' : storage ? 'Save' : 'Add storage'}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-5" autoComplete="off">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow label="Kind">
            <select value={kind} disabled={storage !== null} onChange={(e) => (save.reset(), setKind(e.target.value as StorageKind))} className={cn(FIELD, 'disabled:opacity-60')}>
              {(Object.keys(FIELDS) as StorageKind[]).map((k) => (
                <option key={k} value={k}>
                  {STORAGE_LABEL[k]}
                </option>
              ))}
            </select>
          </FormRow>
          <FormRow label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="NAS in the hallway" className={FIELD} />
          </FormRow>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {FIELDS[kind].map((f) => {
            const stored = f.secret && storage?.secretFields.includes(f.key);
            return (
              <div key={`${kind}-${f.key}`} className={cn((f.key === 'path' || f.key === 'endpoint' || f.key === 'url') && 'sm:col-span-2')}>
                <FormRow label={f.optional ? `${f.label} (optional)` : f.label} hint={f.hint}>
                  <input
                    type={f.secret ? 'password' : f.number ? 'number' : 'text'}
                    // Password managers would offer to fill in a login here
                    autoComplete={f.secret ? 'new-password' : 'off'}
                    spellCheck={false}
                    required={!f.optional && !stored}
                    value={valueOf(f)}
                    onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                    placeholder={stored ? 'Saved. Type to replace it.' : f.placeholder}
                    className={FIELD}
                  />
                </FormRow>
              </div>
            );
          })}
        </div>
        {kind === 'sftp' && <SshKey hostKey={storage?.hostKey} />}

        <div className="flex flex-col gap-4 border-t border-surface-border pt-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormRow label="Make a copy every" group>
              <Duration label="How often" seconds={plan.everySeconds} min={30} max={7 * 86_400} onChange={(everySeconds) => setPlan({ ...plan, everySeconds })} />
            </FormRow>
            <FormRow label="Keep all of them for" group>
              <Duration label="How long to keep all" seconds={plan.keep.allHours * 3_600} units={[3_600, 86_400]} min={0} max={365 * 86_400} onChange={(s) => keep({ allHours: s / 3_600 })} />
            </FormRow>
            <Amount label="Then one a day, for" unit="days" value={plan.keep.days} max={3_650} onChange={(days) => keep({ days })} />
            <Amount label="But never more than" unit="copies" value={plan.keep.most} max={100_000} onChange={(most) => keep({ most })} hint="0 for no limit." />
            <Amount label="Test restoring every" unit="days" value={plan.testDays} max={365} onChange={(testDays) => setPlan({ ...plan, testDays })} hint="Nexora fetches a copy and checks it. 0 for never." />
          </div>
          <Outlook plan={plan} sizes={sizes} />
        </div>
        <Problem error={save.error} />
      </form>
    </Modal>
  );
}

function Outlook({ plan, sizes }: { plan: CopyPlan; sizes: CopySizes | null }) {
  const lost = plan.everySeconds % 60 === 0 ? inUnit(plan.everySeconds) : { amount: plan.everySeconds, unit: 1 };
  const unit = UNITS.find((u) => u.seconds === lost.unit)!;
  const lose = `If this machine dies, you lose at most the last ${lost.amount === 1 ? unit.one : `${lost.amount} ${unit.many}`}.`;
  if (!sizes) return <p className="text-xs leading-relaxed text-text-muted">{lose} How much space it takes shows after the first copy. Nexora deletes old copies by itself.</p>;
  const { count, bytes } = estimate(plan, sizes);
  return (
    <div className="flex flex-col gap-1.5 text-xs leading-relaxed text-text-muted">
      <p>
        {lose} With your database of {formatSize(sizes.database)}, this comes to about {count === 1 ? 'one copy' : `${count} copies`} and {formatSize(bytes)}. Nexora deletes old copies by itself.
      </p>
      {tooOften(plan, sizes) && (
        <p role="status" className="text-warn">
          Making a copy takes {Math.round(sizes.tookMs / 1_000)} seconds here. This often, Nexora would be busy with little else. Every {Math.ceil((sizes.tookMs * 4) / 60_000)} minutes or more is a better fit.
        </p>
      )}
    </div>
  );
}

function SshKey({ hostKey }: { hostKey?: string }) {
  const { data, error } = useQuery({ queryKey: ['copies', 'ssh-key'], queryFn: endpoints.copies.sshKey, staleTime: Infinity, retry: false });
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs leading-relaxed text-text-secondary">
        Nexora signs in with this key. Add the line to <code className="font-mono">~/.ssh/authorized_keys</code> of that user first.
      </p>
      {data ? <Snippet code={data.publicKey} /> : error ? <Problem error={error} /> : <Skeleton className="h-10" />}
      <p className="text-xs leading-relaxed text-text-muted">
        {hostKey ? (
          <>
            The server has shown the key <code className="font-mono wrap-anywhere">{hostKey}</code>. If it ever shows another one, Nexora sends nothing.
          </>
        ) : (
          'Nexora remembers the key the server shows the first time, and sends nothing if it ever changes.'
        )}
      </p>
    </div>
  );
}

/** A number and its unit. The unit stays as it was chosen, also when a larger one would do. */
function Duration({ label, seconds, units = [1, 60, 3_600, 86_400], min, max, onChange }: { label: string; seconds: number; units?: number[]; min: number; max: number; onChange: (seconds: number) => void }) {
  const [unit, setUnit] = useState(() => (units.includes(inUnit(seconds).unit) ? inUnit(seconds).unit : units[0]));
  return (
    <div className="flex gap-2">
      <NumberField label={label} value={seconds / unit} min={Math.ceil(min / unit)} max={Math.floor(max / unit)} onChange={(n) => onChange(n * unit)} />
      <select
        aria-label={`${label}: unit`}
        value={unit}
        onChange={(e) => {
          const next = Number(e.target.value);
          setUnit(next);
          onChange(Math.min(max, Math.max(min, Math.round(seconds / unit) * next)));
        }}
        className={cn(FIELD, 'w-32! shrink-0')}
      >
        {UNITS.filter((u) => units.includes(u.seconds)).map((u) => (
          <option key={u.seconds} value={u.seconds}>
            {u.many}
          </option>
        ))}
      </select>
    </div>
  );
}

function Amount({ label, unit, value, max, hint, onChange }: { label: string; unit: string; value: number; max: number; hint?: ReactNode; onChange: (n: number) => void }) {
  return (
    <FormRow label={label} hint={hint} group>
      <div className="flex items-center gap-2 text-[13px] text-text-secondary">
        <NumberField label={label} value={value} min={0} max={max} onChange={onChange} />
        <span className="w-32 shrink-0">{unit}</span>
      </div>
    </FormRow>
  );
}

/** Lets one empty it while typing. */
function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      type="number"
      aria-label={label}
      required
      step={1}
      min={min}
      max={max}
      value={typed ?? value}
      onChange={(e) => {
        setTyped(e.target.value);
        const n = e.target.valueAsNumber;
        if (Number.isInteger(n) && n >= min && n <= max) onChange(n);
      }}
      onBlur={(e) => {
        if (e.target.validity.valid) setTyped(null);
      }}
      className={FIELD}
    />
  );
}
