import { useMemo, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, Check, CircleCheck, CircleX, ExternalLink, LoaderCircle } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useCopilotAction } from '@/hooks/useCopilot';
import { useProven } from '@/hooks/useProven';
import { cn } from '@/lib/utils';
import type { AiConnection, AiProvider, ConnectionInput } from '@/types/ai';

const FORM = 'ai-connection';

/** Connect an AI: pick one, say how to reach it, and see it pass a real test before it is used. */
export function ConnectionDialog({ providers, connection, copilotOn, onClose }: { providers: AiProvider[]; connection: AiConnection | null; copilotOn: boolean; onClose: () => void }) {
  const [id, setId] = useState(connection?.id ?? null);
  const [picked, setPicked] = useState<AiProvider | null>(() => providers.find((p) => p.id === connection?.provider) ?? null);
  const [url, setUrl] = useState(connection?.url ?? '');
  const [key, setKey] = useState('');
  const [model, setModel] = useState(connection?.model ?? '');
  const [name, setName] = useState(connection?.name ?? '');
  const [test, setTest] = useState<AiConnection['test']>(null);
  const { proven, dialog } = useProven('Asked before an API key is stored or used');
  const [stored, setStored] = useState(connection?.hasKey ?? false);

  const input = (): ConnectionInput => ({ provider: picked!.id, name: name.trim(), model: model.trim(), ...(picked!.ownUrl && { url: url.trim() }), ...((key || !id) && { key: key.trim() }) });
  const models = useMutation({
    mutationFn: () => {
      const { name: _name, model: _model, ...at } = input();
      return proven(() => endpoints.ai.models({ ...at, ...(id && { id }) }));
    },
  });
  const save = useCopilotAction(async () => {
    setTest(null);
    const { connection: made } = await proven(() => (id ? endpoints.ai.updateConnection(id, input()) : endpoints.ai.createConnection(input())));
    setId(made.id);
    setStored(made.hasKey);
    setKey('');
    const { test: result } = await endpoints.ai.testConnection(made.id);
    setTest(result);
  });
  const use = useCopilotAction(async () => {
    await proven(() => endpoints.ai.useConnection(id!));
    if (!copilotOn) await endpoints.ai.saveSettings({ enabled: true });
  });

  function pick(p: AiProvider) {
    setPicked(p);
    setUrl(p.ownUrl ? p.url : '');
    setModel(p.model ?? '');
    models.reset();
  }
  /** What was tested is not what is in the form any more. */
  function change(set: (v: string) => void) {
    return (e: { target: { value: string } }) => {
      set(e.target.value);
      setTest(null);
    };
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (test?.ok) use.mutate(undefined, { onSuccess: onClose });
    else if (!save.isPending) save.mutate(undefined);
  }

  if (!picked) {
    return (
      <Modal open onClose={onClose} title="Connect an AI" subtitle="Everything here can be connected today; Nexora tests it before it is used" size="lg">
        <div className="flex flex-col gap-5">
          <Choice title="With an API key" providers={providers.filter((p) => p.kind === 'cloud')} onPick={pick} />
          <Choice title="On your own hardware, or anywhere else" providers={providers.filter((p) => p.kind === 'local')} onPick={pick} />
        </div>
      </Modal>
    );
  }

  const busy = save.isPending || use.isPending;
  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={connection ? `Edit ${connection.name}` : `Connect ${picked.label}`}
        subtitle={picked.about}
        busy={busy}
        footer={
          <>
            {!connection && !id && (
              <Button variant="ghost" icon={<ArrowLeft />} className="mr-auto" onClick={() => setPicked(null)}>
                All
              </Button>
            )}
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              {id && !connection ? 'Close' : 'Cancel'}
            </Button>
            <Button type="submit" form={FORM} disabled={busy || !model.trim() || (picked.ownUrl && !url.trim())}>
              {save.isPending ? 'Testing…' : test?.ok ? (copilotOn ? 'Use this AI' : 'Use it and turn the copilot on') : 'Save and test'}
            </Button>
          </>
        }
      >
        <form id={FORM} onSubmit={submit} className="flex flex-col gap-4" autoComplete="off">
          {(picked.free || picked.hint) && (
            <div className="flex flex-col gap-1.5 rounded-lg bg-surface-input px-3 py-2.5 text-xs leading-relaxed text-text-secondary">
              {picked.free && <p className="font-medium text-text-primary">{picked.free}</p>}
              {picked.hint && <p>{picked.hint}</p>}
            </div>
          )}
          {picked.ownUrl && (
            <FormRow label="Address" hint="As the machine that Nexora runs on reaches it. From a container, localhost is the container itself.">
              <input value={url} onChange={change(setUrl)} required inputMode="url" autoCapitalize="off" spellCheck={false} placeholder={picked.url || 'https://ai.example.com/v1'} className={cn(FIELD, 'font-mono text-xs!')} />
            </FormRow>
          )}
          <FormRow
            label={picked.key === 'required' ? 'API key' : 'API key, if it needs one'}
            hint={
              picked.keyUrl && (
                <a href={picked.keyUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-text-secondary underline decoration-text-faint underline-offset-4 hover:text-text-primary">
                  Get a key <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              )
            }
          >
            <input type="password" autoComplete="new-password" value={key} onChange={change(setKey)} required={picked.key === 'required' && !stored} spellCheck={false} placeholder={stored ? 'Saved. Type to replace it.' : undefined} className={FIELD} />
          </FormRow>
          <ModelField value={model} onChange={(v) => change(setModel)({ target: { value: v } })} models={models.data?.models ?? null} loading={models.isPending} canLoad={(picked.key !== 'required' || key !== '' || stored) && (!picked.ownUrl || url.trim() !== '')} onLoad={() => models.mutate()} />
          <Problem error={models.error} />
          <FormRow label="Name (optional)">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={picked.label} className={FIELD} />
          </FormRow>
          {save.isPending && (
            <p role="status" className="flex items-center gap-2 text-xs text-text-muted">
              <LoaderCircle className="size-3.5 text-accent motion-safe:animate-spin" aria-hidden="true" />
              It has to use a tool and read the answer. A model on your own hardware can take a minute or two.
            </p>
          )}
          {test && <TestResult test={test} />}
          <Problem error={save.error ?? use.error} />
        </form>
      </Modal>
      {dialog}
    </>
  );
}

export function TestResult({ test }: { test: NonNullable<AiConnection['test']> }) {
  const Icon = test.ok ? CircleCheck : CircleX;
  return (
    <p role="status" className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed text-text-secondary', test.ok ? 'border-success/30 bg-success/5' : 'border-crit/30 bg-crit/5')}>
      <Icon className={cn('mt-px size-4 shrink-0', test.ok ? 'text-success' : 'text-crit')} aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">{test.message}</span>
    </p>
  );
}

function Choice({ title, providers, onPick }: { title: string; providers: AiProvider[]; onPick: (p: AiProvider) => void }) {
  return (
    <section>
      <h4 className="mb-2 text-xs font-medium text-text-secondary">{title}</h4>
      <ul className="grid gap-2 sm:grid-cols-2">
        {providers.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)} className="flex h-full w-full flex-col items-start gap-0.5 rounded-lg border border-surface-border bg-surface-input px-3 py-2.5 text-left transition-colors hover:border-text-faint hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
              <span className="flex w-full items-center gap-2 text-[13px] font-medium text-text-primary">
                {p.label}
                {p.free && (
                  <Badge tone="success" size="sm" className="ml-auto">
                    {p.kind === 'local' ? 'Free' : 'Free tier'}
                  </Badge>
                )}
              </span>
              <span className="text-xs leading-relaxed text-text-muted">{p.about}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ModelField({ value, onChange, models, loading, canLoad, onLoad }: { value: string; onChange: (v: string) => void; models: Array<{ id: string; name?: string; free?: boolean }> | null; loading: boolean; canLoad: boolean; onLoad: () => void }) {
  // After picking one the whole list stays, until somebody types again
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => {
    const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (models ?? []).filter((m) => words.every((w) => `${m.id} ${m.name ?? ''} ${m.free ? 'free' : ''}`.toLowerCase().includes(w)));
  }, [models, filter]);
  return (
    <div className="flex flex-col gap-1.5">
      <FormRow label="Model">
        <span className="flex gap-2">
          <input
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              setFilter(e.target.value);
            }}
            required
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Type its name, or pick from the list"
            className={cn(FIELD, 'min-w-0 flex-1 font-mono text-xs!')}
          />
          <Button variant="outline" disabled={!canLoad || loading} onClick={() => (setFilter(''), onLoad())}>
            {loading ? 'Asking…' : 'Show the list'}
          </Button>
        </span>
      </FormRow>
      {models && (
        <ul aria-label="Models" className="max-h-48 overflow-y-auto rounded-lg border border-surface-border bg-surface-input p-1">
          {shown.slice(0, 200).map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onChange(m.id)} aria-pressed={m.id === value} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                <span className="min-w-0 flex-1 truncate font-mono">{m.id}</span>
                {m.free && (
                  <Badge tone="success" size="sm">
                    Free
                  </Badge>
                )}
                {m.id === value && <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" />}
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="px-2 py-3 text-center text-xs text-text-muted">{models.length === 0 ? 'It names no models. Type the name yourself.' : 'None by that name. It can still be right.'}</li>}
          {shown.length > 200 && <li className="px-2 py-1.5 text-xs text-text-muted">{shown.length - 200} more. Type to narrow it down.</li>}
        </ul>
      )}
    </div>
  );
}
