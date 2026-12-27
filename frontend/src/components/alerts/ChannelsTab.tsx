import { useState, type FormEvent } from 'react';
import { Ellipsis, Hash, Mail, MessageSquare, Pencil, Plus, Send, Smartphone, Trash2, Webhook, type LucideIcon } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { ApiError } from '@/api/client';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/Modal';
import { ErrorState, ForbiddenState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/primitives';
import { problemText, useAlertAction, useAlertRules, useChannels } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { CHANNEL_LABEL, describeRoute, formatSpan } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { Channel, ChannelKind } from '@/types/alerts';
import { ChannelDialog } from './ChannelDialog';
import { FIELD, FormRow, Problem, QuietNote, ROW_BUTTON, Switch, useHostNames } from './parts';

const ICON: Record<ChannelKind, LucideIcon> = { ntfy: Smartphone, gotify: Smartphone, discord: MessageSquare, slack: Hash, telegram: Send, email: Mail, webhook: Webhook };

/** Where a channel sends to, as far as that is no secret. */
function target(c: Channel): string {
  const { topic, url, to, chatId } = c.config;
  const host = (() => {
    try {
      return url ? new URL(url).host : '';
    } catch {
      return '';
    }
  })();
  return [CHANNEL_LABEL[c.kind], topic ? `${host}/${topic}` : (to ?? host) || (chatId && `chat ${chatId}`)].filter(Boolean).join(', ');
}

export function ChannelsTab() {
  const now = useClock(10_000).getTime();
  const { data, error, isFetching, refetch } = useChannels();
  const rules = useAlertRules();
  const names = useHostNames();
  const canManage = useAuthStore((s) => s.has)('integrations.manage');
  const [editing, setEditing] = useState<Channel | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Channel | null>(null);
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string } | 'running'>>({});
  const toggle = useAlertAction((c: Channel) => endpoints.alerts.updateChannel(c.id, { name: c.name, kind: c.kind, enabled: !c.enabled, config: c.config, secrets: {}, route: c.route }));
  const remove = useAlertAction((id: string) => endpoints.alerts.removeChannel(id));

  if (error instanceof ApiError && error.status === 403) return <ForbiddenState title="Not for this account" copy="Notification channels are managed by administrators." />;
  if (error && !data) return <ErrorState title="Unable to load the channels" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) return <Skeleton className="h-56" />;

  const canEdit = canManage && !data.demo;

  async function test(c: Channel) {
    setTests((t) => ({ ...t, [c.id]: 'running' }));
    let result: { ok: boolean; text: string };
    try {
      const answer = await endpoints.alerts.testChannel(c.id);
      result = answer.ok ? { ok: true, text: answer.simulated ? 'This is a demo, so nothing was sent.' : 'Test message sent.' } : { ok: false, text: `Not delivered: ${answer.error}.` };
    } catch (err) {
      result = { ok: false, text: problemText(err) };
    }
    setTests((t) => ({ ...t, [c.id]: result }));
  }

  return (
    <>
      {data.demo && (
        <p role="status" className="rounded-lg border border-surface-border bg-surface px-3.5 py-2.5 text-xs text-text-secondary">
          These are examples. The demo never sends a message to anybody. With MOCK_MODE=false you add your own here.
        </p>
      )}
      <Panel
        id="alert-channels"
        title="Channels"
        meta={data.channels.length > 0 ? String(data.channels.length) : undefined}
        flush
        actions={
          canEdit && (
            <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')}>
              Add channel
            </Button>
          )
        }
      >
        <Problem error={toggle.error} />
        {data.channels.length === 0 ? (
          <QuietNote>No channel yet, so incidents only show up here in the dashboard. Add ntfy, Gotify, Discord, Slack, Telegram, email or a webhook to hear about them elsewhere.</QuietNote>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {data.channels.map((c) => {
              const Icon = ICON[c.kind];
              const result = tests[c.id];
              return (
                <li key={c.id} className="flex items-start gap-3 px-4 py-3">
                  <Switch checked={c.enabled} disabled={!canEdit || toggle.isPending} label={`${c.name} on`} onChange={() => toggle.mutate(c)} />
                  <div className={cn('flex min-w-0 flex-1 items-start gap-2.5', !c.enabled && 'opacity-55')}>
                    <Icon className="mt-0.5 size-4 shrink-0 text-text-muted" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-text-primary">
                        {c.name} <span className="font-normal text-text-muted">{target(c)}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-text-muted">{describeRoute(c.route, names)}</p>
                      <Outcome channel={c} now={now} />
                      {result && result !== 'running' && (
                        <p role="status" className={cn('mt-0.5 text-xs', result.ok ? 'text-success' : 'text-crit')}>
                          {result.text}
                        </p>
                      )}
                    </div>
                  </div>
                  {canManage && (
                    <Button variant="outline" size="sm" disabled={result === 'running'} onClick={() => void test(c)}>
                      {result === 'running' ? 'Sending' : 'Test'}
                    </Button>
                  )}
                  {canEdit && (
                    <Menu>
                      <MenuTrigger asChild>
                        <button type="button" aria-label={`Actions for ${c.name}`} className={ROW_BUTTON}>
                          <Ellipsis className="size-4" />
                        </button>
                      </MenuTrigger>
                      <MenuContent className="min-w-44">
                        <MenuItem icon={<Pencil />} onSelect={() => setEditing(c)}>
                          Edit
                        </MenuItem>
                        {!c.builtIn && (
                          <>
                            <MenuSeparator />
                            <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => setDeleting(c)}>
                              Delete
                            </MenuItem>
                          </>
                        )}
                      </MenuContent>
                    </Menu>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Address key={data.baseUrl} value={data.baseUrl} canEdit={canEdit} />

      {editing && <ChannelDialog channel={editing === 'new' ? null : editing} hosts={rules.data?.hosts ?? []} onClose={() => setEditing(null)} />}
      <ConfirmModal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
        title={`Delete ${deleting?.name ?? 'channel'}?`}
        description={
          <>
            Nothing is sent there any more, and its saved token or address is erased. This cannot be undone.
            <Problem error={remove.error} />
          </>
        }
        confirmLabel="Delete channel"
        busy={remove.isPending}
      />
    </>
  );
}

/** How the last message went. Trouble stays visible until one gets through. */
function Outcome({ channel: c, now }: { channel: Channel; now: number }) {
  if (!c.ready) return <p className="mt-0.5 text-xs text-warn">{c.kind === 'email' ? 'Needs a mail server. Set one up in Settings, Security.' : 'Some of its settings are missing. Edit it to add them.'}</p>;
  const failed = c.lastError !== null && (c.lastErrorAt ?? 0) >= (c.lastSuccessAt ?? 0);
  if (failed) {
    return (
      <p className="mt-0.5 text-xs text-crit">
        Last message {formatSpan(now - c.lastErrorAt!)} ago: {c.lastError}
        {c.pending > 0 && `. ${c.pending} waiting, trying again.`}
      </p>
    );
  }
  if (c.lastSuccessAt) return <p className="mt-0.5 text-xs text-text-muted">Last delivered {formatSpan(now - c.lastSuccessAt)} ago</p>;
  return null;
}

/** Without it messages can't link back here: the Core doesn't know its address. */
function Address({ value, canEdit }: { value: string; canEdit: boolean }) {
  const [text, setText] = useState(value);
  const save = useAlertAction((baseUrl: string) => endpoints.alerts.saveSettings({ baseUrl }));

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate(text.trim());
  }

  return (
    <Panel id="alert-address" title="Address of this dashboard">
      <form onSubmit={submit} className="flex max-w-xl flex-col gap-3">
        <FormRow label="Link in messages" hint="Messages link to their incident at this address. Leave it empty to send them without a link.">
          <span className="flex gap-2">
            <input type="url" value={text} onChange={(e) => setText(e.target.value)} disabled={!canEdit} placeholder={window.location.origin} className={cn(FIELD, 'disabled:opacity-60')} />
            {canEdit && text.trim() === '' && (
              <Button variant="ghost" onClick={() => setText(window.location.origin)}>
                Use this one
              </Button>
            )}
            <Button type="submit" variant="outline" disabled={!canEdit || save.isPending || text.trim() === value}>
              Save
            </Button>
          </span>
        </FormRow>
        <Problem error={save.error} />
      </form>
    </Panel>
  );
}
