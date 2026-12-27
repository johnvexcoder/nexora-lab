import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SquareTerminal } from 'lucide-react';
import { api } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Field, Input, Toggle } from '@/components/ui/forms';
import { useOperateAction } from '@/hooks/useOperate';
import type { Capability, OperatorInfo } from '@/types/operate';
import { SaveBar, Section, useSave } from './shared';

const CAN: Record<Capability, string> = {
  containers: 'containers',
  services: 'services',
  updates: 'updates',
  power: 'restart and shut down',
  guests: 'VMs and LXC',
  maintenance: 'maintenance',
  scripts: 'scripts',
  terminal: 'terminal',
  'container-terminal': 'terminals in containers',
};

/** What an agent lets Nexora do on its host. Only somebody on the host can change it. */
export function AgentOperator({ agentId, info, canManage, onChanged }: { agentId: string; info: OperatorInfo; canManage: boolean; onChanged: () => void }) {
  const accept = useOperateAction(() => api.post(`/admin/agents/${encodeURIComponent(agentId)}/accept-key`, { fingerprint: info.changedTo }));
  if (info.state === 'offline' && !info.fingerprint) return null;

  if (info.changedTo) {
    return (
      <div className="mt-3 flex flex-col gap-2 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2.5 text-xs leading-relaxed text-text-secondary">
        <p>
          <span className="font-medium text-text-primary">This host shows another identity than before.</span> That is normal after a reinstall. Nothing is done there until you accept it. Run{' '}
          <code className="font-mono text-text-primary">sudo nexora-agent operator status</code> on the host and compare:
        </p>
        <code className="font-mono text-[11px] break-all text-text-primary select-all">{info.changedTo}</code>
        {canManage && (
          <Button variant="warning" size="sm" className="self-start" disabled={accept.isPending} onClick={() => accept.mutate(undefined, { onSettled: onChanged })}>
            It is the same, accept
          </Button>
        )}
        <Problem error={accept.error} />
      </div>
    );
  }

  const allowed = Object.entries(info.allow) as Array<[Capability, string[]]>;
  if (info.state === 'old') return <p className="mt-2 text-[11px] text-text-muted">Update this agent to allow actions and terminals.</p>;
  if (allowed.length === 0 || info.state === 'off') {
    return (
      <p className="mt-2 text-[11px] leading-relaxed text-text-muted">
        Only reports. To allow actions, run <code className="font-mono text-text-secondary select-all">sudo nexora-agent operator allow containers services updates</code> on the host.
      </p>
    );
  }
  return (
    <details className="mt-2 text-[11px] leading-relaxed text-text-muted">
      <summary className="cursor-pointer rounded-xs hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">Allows {allowed.map(([c]) => CAN[c]).join(', ')}</summary>
      <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        {allowed.map(([c, names]) => (
          <div key={c} className="contents">
            <dt>{c}</dt>
            <dd className="font-mono break-all text-text-secondary">{names.length === 0 || (names.length === 1 && names[0] === '*') ? 'all' : names.join(', ')}</dd>
          </div>
        ))}
        {info.terminalUser && (
          <div className="contents">
            <dt>terminals log in as</dt>
            <dd className="font-mono text-text-secondary">{info.terminalUser}</dd>
          </div>
        )}
        {info.fingerprint && (
          <div className="contents">
            <dt>identity</dt>
            <dd className="font-mono break-all text-text-secondary">{info.fingerprint}</dd>
          </div>
        )}
      </dl>
    </details>
  );
}

/** What is kept of terminals, and whether Nexora looks for updates by itself. */
export function OperateSettings() {
  const save = useSave();
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: ['admin', 'settings'], queryFn: endpoints.admin.settings.get });
  const settings = data?.settings;
  const [days, setDays] = useState('30');
  const [idle, setIdle] = useState('15');

  useEffect(() => {
    if (!settings) return;
    setDays(settings['terminal.recordingDays'] ?? '30');
    setIdle(settings['terminal.idleMinutes'] ?? '15');
  }, [settings]);

  const update = (values: Record<string, string | number | boolean>) =>
    save.run(async () => {
      await endpoints.admin.settings.update(values);
      await client.invalidateQueries({ queryKey: ['admin', 'settings'] });
    });
  const whole = (text: string, usual: number, max: number) => Math.min(max, Math.max(1, Number.parseInt(text, 10) || usual));

  return (
    <Section title="Terminals and updates" subtitle="For hosts that allow them" icon={<SquareTerminal className="h-4 w-4" />} action={<SaveBar busy={save.busy} saved={save.saved} error={save.error} />}>
      <div className="grid gap-3 lg:grid-cols-2">
        <Toggle label="Record terminals" description="Keeps what is printed, so it can be watched later. What is typed is not kept." checked={settings?.['terminal.record'] !== 'false'} onChange={(on) => void update({ 'terminal.record': on })} />
        <Toggle label="Look for updates every day" description="Only looks. Nothing is installed without you." checked={settings?.['updates.autoCheck'] !== 'false'} onChange={(on) => void update({ 'updates.autoCheck': on })} />
        <Field label="Keep recordings (days)">
          <Input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <Field label="Close idle terminals (min)" hint="After nothing was typed for this long">
          <Input type="number" min={1} max={720} value={idle} onChange={(e) => setIdle(e.target.value)} />
        </Field>
      </div>
      <Button variant="outline" size="sm" className="self-end" disabled={save.busy} onClick={() => void update({ 'terminal.recordingDays': whole(days, 30, 3_650), 'terminal.idleMinutes': whole(idle, 15, 720) })}>
        Save
      </Button>
    </Section>
  );
}
