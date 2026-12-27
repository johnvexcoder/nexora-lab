import { useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Download, Send, Smartphone, Trash2 } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Field, Select, Toggle } from '@/components/ui/forms';
import { canInstall, currentSubscription, install, installed, markOf, pushProblem, subscribe, unsubscribe, watchInstall } from '@/lib/push';
import { relativeTime } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { AlertSeverity } from '@/types/alerts';
import type { PushDevice, PushWishes } from '@/types/push';
import { Row, Section, useSave } from './shared';

const LEVELS: Array<{ value: AlertSeverity; label: string }> = [
  { value: 'critical', label: 'Critical incidents only' },
  { value: 'warning', label: 'Warnings and critical' },
  { value: 'info', label: 'Every incident' },
];

/** Nexora as an app, and the notifications this browser gets. */
export function DevicePanel() {
  const client = useQueryClient();
  const save = useSave();
  const mayApprove = useAuthStore((s) => s.has('runbooks.manage'));
  const offered = useSyncExternalStore(watchInstall, canInstall);
  const [tested, setTested] = useState<string | null>(null);
  const { data } = useQuery({ queryKey: ['push'], queryFn: endpoints.push.list });
  const { data: mark = null } = useQuery({ queryKey: ['push', 'here'], queryFn: async () => { const s = await currentSubscription(); return s ? markOf(s.endpoint) : null; } });
  const here = data?.devices.find((d) => d.mark === mark);
  const others = data?.devices.filter((d) => d !== here) ?? [];
  const problem = data?.demo ? 'The demo sends no notifications. Your own Nexora sends incidents to your phone or computer, even when it is closed.' : pushProblem();
  const refresh = () => client.invalidateQueries({ queryKey: ['push'] });

  const turn = (on: boolean) =>
    save.run(async () => {
      setTested(null);
      if (on) await subscribe(data!.key!);
      else {
        if (here) await endpoints.push.remove(here.id);
        await unsubscribe();
      }
      await refresh();
    });
  const wish = (device: PushDevice, change: Partial<PushWishes>) => save.run(async () => void (await subscribe(data!.key!, { ...device.wishes, ...change }), await refresh()));
  const test = (device: PushDevice) =>
    save.run(async () => {
      setTested(null);
      await endpoints.push.test(device.id).finally(refresh);
      setTested('On its way. If nothing appears within a minute, look whether your phone or computer allows your browser to show notifications.');
    });
  const remove = (device: PushDevice) => save.run(async () => void (await endpoints.push.remove(device.id), await refresh()));

  return (
    <Section title="App and notifications" subtitle="Nexora on your home screen, and incidents on your phone" icon={<Smartphone className="h-4 w-4" />}>
      {!installed() && (offered || problem === null) && (
        <Row label="Install Nexora as an app" description={offered ? 'It opens in its own window, and from your home screen or dock.' : 'In the menu of your browser, choose "Install" or "Add to home screen".'}>
          {offered && (
            <Button size="sm" onClick={() => void install()}>
              <Download className="h-3.5 w-3.5" /> Install
            </Button>
          )}
        </Row>
      )}
      {problem ? (
        <Row label="Notifications on this device" description={problem} />
      ) : (
        <Toggle label="Notifications on this device" description="Also while Nexora is closed. They are encrypted, so the push service of your browser can not read them." checked={here !== undefined} onChange={(on) => void turn(on)} disabled={!data || save.busy} />
      )}
      {here && !problem && (
        <div className="flex flex-col gap-3 rounded-xl border border-surface-border/70 bg-surface-input p-4">
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]">
            <Field label="Tell me about">
              <Select value={here.wishes.minSeverity} onChange={(e) => void wish(here, { minSeverity: e.target.value as AlertSeverity })} disabled={save.busy}>
                {LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </Select>
            </Field>
            <Button variant="outline" onClick={() => void test(here)} disabled={save.busy}>
              <Send className="h-3.5 w-3.5" /> Send a test
            </Button>
          </div>
          {mayApprove && <Toggle label="Also when something waits for my approval" description="Runbooks that ask first, and suggestions of the copilot or an AI agent" checked={here.wishes.approvals} onChange={(approvals) => void wish(here, { approvals })} disabled={save.busy} />}
          {here.error && !tested && !save.error && <p className="text-xs text-warn">The last one did not arrive: {here.error}</p>}
          {tested && <p role="status" className="text-xs text-text-secondary">{tested}</p>}
        </div>
      )}
      {save.error && <p role="alert" className="text-xs text-crit">{save.error}</p>}
      {others.map((d) => (
        <Row key={d.id} label={d.label} description={[`Since ${relativeTime(d.createdAt)}`, d.lastSentAt && `last told ${relativeTime(d.lastSentAt)}`, d.error].filter(Boolean).join(' · ')}>
          <Badge tone="neutral"><BellRing className="size-3" /> gets notifications</Badge>
          <Button variant="ghost" size="sm" aria-label={`Stop notifications on ${d.label}`} onClick={() => void remove(d)} disabled={save.busy}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </Row>
      ))}
    </Section>
  );
}
