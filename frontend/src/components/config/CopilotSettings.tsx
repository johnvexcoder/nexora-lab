import { useEffect, useState } from 'react';
import { Ellipsis, Newspaper, Pencil, Plug, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { MultiPicker, Problem, QuietNote, ROW_BUTTON } from '@/components/alerts/parts';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Field, Input, Select, Toggle } from '@/components/ui/forms';
import { ConfirmModal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/primitives';
import { useCopilotAction, useCopilotSettings } from '@/hooks/useCopilot';
import { useProven } from '@/hooks/useProven';
import { problemText } from '@/hooks/useAlerts';
import { compactCount } from '@/lib/copilot';
import { cn, relativeTime } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { AiConnection, CopilotSettings as Values, CopilotSettingsResponse } from '@/types/ai';
import { ConnectionDialog } from './ConnectionDialog';
import { SaveBar, Section } from './shared';

/** Which AI Nexora asks, what it may see, and the daily digest. */
export function CopilotSettings() {
  const { data, isError, isFetching, refetch } = useCopilotSettings();
  if (isError && !data) return <ErrorState title="Unable to load the copilot settings" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) return <Skeleton className="h-96" />;
  return <Loaded data={data} />;
}

function Loaded({ data }: { data: CopilotSettingsResponse }) {
  const canManage = useAuthStore((s) => s.has)('integrations.manage') && !data.demo;
  const save = useCopilotAction((values: Partial<Values>) => endpoints.ai.saveSettings(values));
  const [saved, setSaved] = useState(false);
  const update = (values: Partial<Values>) =>
    save.mutate(values, {
      onSuccess: () => {
        setSaved(true);
        window.setTimeout(() => setSaved(false), 2_000);
      },
    });
  const bar = <SaveBar busy={save.isPending} saved={saved} error={save.error ? problemText(save.error) : null} />;
  const active = data.connections.find((c) => c.active);
  const local = data.providers.find((p) => p.id === active?.provider)?.kind === 'local';

  return (
    <div className="flex flex-col gap-4">
      {data.demo && (
        <p className="rounded-xl border border-info/25 bg-info/10 px-4 py-3 text-[13px] leading-relaxed text-text-secondary">
          The copilot of this demo answers by a few rules, without an AI. In your own Nexora you connect one here: Claude, ChatGPT, Gemini, Grok and others with an API key, or a model on your own hardware.
        </p>
      )}
      <Connections data={data} canManage={canManage} />

      <Section title="Copilot" subtitle="Answers questions about your lab, at the side of every page" icon={<Sparkles className="h-4 w-4" />} action={bar}>
        <Toggle
          label="Turn the copilot on"
          description={active || data.demo ? 'For everybody from the role Operator up' : 'Connect an AI above first'}
          checked={data.settings.enabled}
          disabled={!canManage || (!active && !data.settings.enabled)}
          onChange={(enabled) => update({ enabled })}
        />
        <div className="grid gap-3 lg:grid-cols-2">
          <Toggle label="May read logs" description={local ? 'Log lines go to the server you entered' : 'Log lines then go to its provider. Passwords and tokens that Nexora recognizes are taken out, but not everything can be recognized.'} checked={data.settings.logs} disabled={!canManage} onChange={(logs) => update({ logs })} />
          <Toggle label="May suggest actions" description="It writes down what it would do. Somebody has to approve each one, and the host has to allow it." checked={data.settings.suggestions} disabled={!canManage} onChange={(suggestions) => update({ suggestions })} />
          <Toggle label="Sum up incidents by itself" description="Writes a few sentences when an incident opens and when it is over" checked={data.settings.incidents} disabled={!canManage} onChange={(incidents) => update({ incidents })} />
          <Limit value={data.settings.questionsPerDay} disabled={!canManage} onSave={(questionsPerDay) => update({ questionsPerDay })} />
        </div>
        <p className="text-xs leading-relaxed text-text-muted">
          It sees what the person asking may see, and it can&rsquo;t change anything by itself. Your own agent, such as Claude Code or Codex, can be connected too:{' '}
          <Link to="/settings?tab=api" className="text-text-secondary underline decoration-text-faint underline-offset-4 hover:text-text-primary">
            API &amp; agents
          </Link>
          .
        </p>
      </Section>

      <Section title="Daily digest" subtitle="Once a day, what the last 24 hours were like. Works without an AI." icon={<Newspaper className="h-4 w-4" />} action={bar}>
        <div className="grid gap-3 lg:grid-cols-2">
          <Toggle label="Write a digest every day" description="Incidents, outages, changes, storage and updates" checked={data.settings.digest} disabled={!canManage} onChange={(digest) => update({ digest })} />
          <Toggle label="Let the AI write the opening" description={active ? 'A few sentences on what matters. It gets the digest to read.' : 'Needs a connected AI'} checked={data.settings.digestAi} disabled={!canManage || (!active && !data.settings.digestAi)} onChange={(digestAi) => update({ digestAi })} />
          <Field label="At" hint={`In the time zone of Nexora, ${data.timeZone}`}>
            <Select value={data.settings.digestHour} disabled={!canManage || !data.settings.digest} onChange={(e) => update({ digestHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-text-secondary">Send it to</span>
            <fieldset disabled={!canManage || !data.settings.digest} className="disabled:opacity-60">
              <MultiPicker
                label="Channels"
                text={channelsText(data)}
                options={data.channels.map((c) => ({ key: c.id, name: c.enabled ? c.name : `${c.name} (off)` }))}
                value={data.settings.digestChannels}
                onChange={(digestChannels) => update({ digestChannels })}
              />
            </fieldset>
            <span className="text-[11px] text-text-muted">
              Channels are set up under{' '}
              <Link to="/alerts?tab=channels" className="underline decoration-text-faint underline-offset-4 hover:text-text-primary">
                Alerts
              </Link>
              . In Nexora it always appears.
            </span>
          </div>
        </div>
        <Link to="/digest" className="self-start rounded-xs text-xs font-medium text-accent hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          Read the latest digest
        </Link>
      </Section>
    </div>
  );
}

function channelsText({ channels, settings }: CopilotSettingsResponse): string {
  if (channels.length === 0) return 'No channels yet';
  const names = channels.filter((c) => settings.digestChannels.includes(c.id)).map((c) => c.name);
  return names.length === 0 ? 'Only in Nexora' : names.length <= 2 ? names.join(' and ') : `${names.length} channels`;
}

function Limit({ value, disabled, onSave }: { value: number; disabled: boolean; onSave: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Math.min(10_000, Math.max(1, Number.parseInt(text, 10) || value));
    setText(String(n));
    if (n !== value) onSave(n);
  };
  return (
    <Field label="Questions per person and day" hint="So that nobody runs up the bill by accident">
      <Input type="number" min={1} max={10_000} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </Field>
  );
}

function Connections({ data, canManage }: { data: CopilotSettingsResponse; canManage: boolean }) {
  const [editing, setEditing] = useState<AiConnection | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AiConnection | null>(null);
  const { proven, dialog } = useProven('Asked before an API key is stored or used');
  const test = useCopilotAction((id: string) => endpoints.ai.testConnection(id));
  const use = useCopilotAction((id: string) => proven(() => endpoints.ai.useConnection(id)));
  const remove = useCopilotAction((id: string) => endpoints.ai.removeConnection(id));
  const nameOf = (c: AiConnection) => data.providers.find((p) => p.id === c.provider)?.label ?? c.provider;

  return (
    <Section
      title="AI"
      subtitle="Nexora asks the one in use. Keys are stored encrypted and never shown again."
      icon={<Plug className="h-4 w-4" />}
      action={
        canManage && (
          <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')}>
            Connect an AI
          </Button>
        )
      }
    >
      {data.connections.length === 0 ? (
        <QuietNote>No AI is connected. Nothing about your lab is sent anywhere.</QuietNote>
      ) : (
        <ul className="divide-y divide-surface-border/70 rounded-xl border border-surface-border">
          {data.connections.map((c) => {
            const usage = data.usage[c.id];
            const testing = test.isPending && test.variables === c.id;
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-text-primary">
                    <span className="wrap-anywhere">{c.name}</span>
                    {c.active && <Badge tone="accent">In use</Badge>}
                  </p>
                  <p className="mt-0.5 text-xs wrap-anywhere text-text-muted">
                    {nameOf(c)}, <span className="font-mono">{c.model}</span>
                    {usage && ` · ${compactCount(usage.requests)} requests and ${compactCount(usage.input + usage.output)} tokens in 30 days`}
                  </p>
                  <p className={cn('mt-0.5 text-xs wrap-anywhere', c.test && !c.test.ok ? 'text-crit' : 'text-text-muted')}>
                    {testing ? 'Testing. This can take a minute…' : c.test ? (c.test.ok ? `Passed its test ${relativeTime(c.test.at)}` : c.test.message) : 'Not tested since it was changed'}
                  </p>
                </div>
                {canManage && (
                  <div className="flex items-center gap-1.5">
                    {!c.active && c.test?.ok && (
                      <Button size="sm" variant="outline" disabled={use.isPending} onClick={() => use.mutate(c.id)}>
                        Use this one
                      </Button>
                    )}
                    <Button size="sm" variant="outline" icon={<RefreshCw className={cn(testing && 'motion-safe:animate-spin')} />} disabled={test.isPending} onClick={() => test.mutate(c.id)}>
                      Test
                    </Button>
                    <Menu>
                      <MenuTrigger asChild>
                        <button type="button" aria-label={`More for ${c.name}`} className={ROW_BUTTON}>
                          <Ellipsis className="size-4" />
                        </button>
                      </MenuTrigger>
                      <MenuContent className="min-w-40">
                        <MenuItem icon={<Pencil />} onSelect={() => setEditing(c)}>
                          Edit
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => setDeleting(c)}>
                          Delete
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Problem error={test.error ?? use.error} />
      {editing && <ConnectionDialog key={editing === 'new' ? 'new' : editing.id} providers={data.providers} connection={editing === 'new' ? null : editing} copilotOn={data.settings.enabled} onClose={() => setEditing(null)} />}
      <ConfirmModal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
        title={`Delete ${deleting?.name ?? 'connection'}?`}
        description={
          <>
            {deleting?.active ? 'The copilot can not answer until another one is in use. ' : ''}Its key is deleted here. It stays valid at the provider until you delete it there.
            <Problem error={remove.error} />
          </>
        }
        confirmLabel="Delete connection"
        busy={remove.isPending}
      />
      {dialog}
    </Section>
  );
}
