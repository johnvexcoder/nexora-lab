import { useState, type FormEvent } from 'react';
import { endpoints } from '@/api/endpoints';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useAlertAction } from '@/hooks/useAlerts';
import { CHANNEL_LABEL, formatMinutes, REPEAT_CHOICES, scopeHosts, scopeOf, scopeReady } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import type { AlertHost, AlertSeverity, Channel, ChannelInput, ChannelKind } from '@/types/alerts';
import { CheckRow, FIELD, FormRow, HostScope, Problem } from './parts';

const FORM = 'alert-channel-form';

interface FieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
  hint?: string;
  initial?: string;
}

const FIELDS: Record<ChannelKind, FieldSpec[]> = {
  ntfy: [
    { key: 'topic', label: 'Topic', placeholder: 'homelab-7f3k', hint: 'On a public server, anybody who knows the topic can read it. Pick one that is hard to guess.' },
    { key: 'url', label: 'Server', initial: 'https://ntfy.sh' },
    { key: 'token', label: 'Access token', secret: true, optional: true, placeholder: 'tk_…' },
  ],
  gotify: [
    { key: 'url', label: 'Server', placeholder: 'https://gotify.lan' },
    { key: 'token', label: 'Application token', secret: true, hint: 'In Gotify: Apps, Create application.' },
  ],
  discord: [{ key: 'url', label: 'Webhook address', secret: true, placeholder: 'https://discord.com/api/webhooks/…', hint: 'In Discord: Edit channel, Integrations, Webhooks.' }],
  slack: [{ key: 'url', label: 'Webhook address', secret: true, placeholder: 'https://hooks.slack.com/services/…', hint: 'Mattermost and Rocket.Chat webhooks work too.' }],
  telegram: [
    { key: 'botToken', label: 'Bot token', secret: true, hint: 'From @BotFather. Send your bot a message first, or it may not write to you.' },
    { key: 'chatId', label: 'Chat ID', placeholder: '123456789' },
  ],
  email: [{ key: 'to', label: 'To', placeholder: 'me@example.com, partner@example.com', hint: 'Sent through the mail server in Settings, Security.' }],
  webhook: [
    { key: 'url', label: 'Address', placeholder: 'https://n8n.lan/webhook/nexora', hint: 'Gets a POST with the message and the incident as JSON.' },
    { key: 'signingKey', label: 'Signing key', secret: true, optional: true, hint: 'Adds an X-Nexora-Signature header, an HMAC-SHA256 of the body.' },
    { key: 'authorization', label: 'Authorization header', secret: true, optional: true, placeholder: 'Bearer …' },
  ],
};

export function ChannelDialog({ channel, hosts, onClose }: { channel: Channel | null; hosts: AlertHost[]; onClose: () => void }) {
  const [kind, setKind] = useState<ChannelKind>(channel?.kind ?? 'ntfy');
  const [name, setName] = useState(channel?.name ?? '');
  // Only what was typed; a stored secret is never shown
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(channel?.config ?? {}).map(([k, v]) => [k, String(v)])));
  const [dropped, setDropped] = useState<string[]>([]);
  const [route, setRoute] = useState(channel?.route ?? { minSeverity: 'warning' as AlertSeverity, hosts: [], resolved: true, system: false, repeatMinutes: 0 });
  const [scope, setScope] = useState(() => scopeOf(route.hosts));
  const save = useAlertAction((input: ChannelInput) => (channel ? endpoints.alerts.updateChannel(channel.id, input) : endpoints.alerts.createChannel(input)));
  const builtIn = channel?.builtIn ?? false;
  const valueOf = (f: FieldSpec) => values[f.key] ?? (channel ? '' : (f.initial ?? ''));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!scopeReady(scope)) return;
    const config: Record<string, string> = {};
    const secrets: Record<string, string> = {};
    for (const f of FIELDS[kind]) {
      const value = valueOf(f).trim();
      if (value) (f.secret ? secrets : config)[f.key] = value;
      else if (f.secret && dropped.includes(f.key)) secrets[f.key] = '';
    }
    // Settings this form doesn't show stay as they are
    const kept = Object.fromEntries(Object.entries(channel?.config ?? {}).filter(([k]) => !FIELDS[kind].some((f) => f.key === k)));
    save.mutate(
      { name: name.trim() || CHANNEL_LABEL[kind], kind, enabled: channel?.enabled ?? true, config: { ...kept, ...config }, secrets, route: { ...route, hosts: scopeHosts(scope) } },
      { onSuccess: onClose },
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={channel ? `Edit ${channel.name}` : 'Add a channel'}
      size="lg"
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={save.isPending || !scopeReady(scope)}>
            {channel ? 'Save channel' : 'Add channel'}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-5" autoComplete="off">
        {builtIn ? (
          <p className="text-[13px] text-text-secondary">This channel uses the mail server and recipient from Settings, Security. Here you choose what it hears about.</p>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormRow label="Service">
                <select value={kind} disabled={channel !== null} onChange={(e) => setKind(e.target.value as ChannelKind)} className={cn(FIELD, 'disabled:opacity-60')}>
                  {(Object.keys(FIELDS) as ChannelKind[]).map((k) => (
                    <option key={k} value={k}>
                      {CHANNEL_LABEL[k]}
                    </option>
                  ))}
                </select>
              </FormRow>
              <FormRow label="Name">
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={CHANNEL_LABEL[kind]} className={FIELD} />
              </FormRow>
            </div>
            <div className="flex flex-col gap-4">
              {FIELDS[kind].map((f) => {
                const stored = f.secret && channel?.secretFields.includes(f.key) && !dropped.includes(f.key);
                return (
                  <div key={`${kind}-${f.key}`} className="flex flex-col gap-1">
                    <FormRow label={f.optional ? `${f.label} (optional)` : f.label} hint={f.hint}>
                      <input
                        type={f.secret ? 'password' : 'text'}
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
                    {stored && f.optional && (
                      <button type="button" onClick={() => setDropped([...dropped, f.key])} className="self-start rounded-xs text-xs text-text-muted underline decoration-text-faint underline-offset-4 hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                        Remove the saved one
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        <div className="flex flex-col gap-4 border-t border-surface-border pt-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormRow label="Send">
              <select value={route.minSeverity} onChange={(e) => setRoute({ ...route, minSeverity: e.target.value as AlertSeverity })} className={FIELD}>
                <option value="critical">Critical incidents only</option>
                <option value="warning">Critical and warning incidents</option>
                <option value="info">All incidents</option>
              </select>
            </FormRow>
            <FormRow label="Remind">
              <select value={route.repeatMinutes} onChange={(e) => setRoute({ ...route, repeatMinutes: Number(e.target.value) })} className={FIELD}>
                {[...new Set([...REPEAT_CHOICES, route.repeatMinutes])].sort((a, b) => a - b).map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? 'Never' : `Every ${m === 60 ? 'hour' : formatMinutes(m)}, until acknowledged`}
                  </option>
                ))}
              </select>
            </FormRow>
          </div>
          <FormRow label="On" group>
            <HostScope hosts={hosts} scope={scope} onChange={setScope} />
          </FormRow>
          <CheckRow checked={route.resolved} onChange={(resolved) => setRoute({ ...route, resolved })}>
            Say when it is over
          </CheckRow>
          <CheckRow checked={route.system} onChange={(system) => setRoute({ ...route, system })} hint="Logins, changed settings, failed backups.">
            News about Nexora itself
          </CheckRow>
        </div>
        <Problem error={save.error} />
      </form>
    </Modal>
  );
}
