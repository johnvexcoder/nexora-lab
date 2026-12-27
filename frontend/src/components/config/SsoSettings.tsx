import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fingerprint, Plus, Trash2 } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { problemText } from '@/hooks/useAlerts';
import { useProven } from '@/hooks/useProven';
import { CopyField } from '@/components/boards/CopyField';
import { Button } from '@/components/ui/Button';
import { Field, Input, Select, Toggle } from '@/components/ui/forms';
import { Badge } from '@/components/ui/Badge';
import { PRESETS, presetOf } from '@/lib/sso';
import type { SsoConfig, SsoRule } from '@/types/auth';
import { SaveBar, Section, useSave } from './shared';

const ROLES: Array<{ value: SsoRule['role']; label: string }> = [
  { value: 'VIEWER', label: 'Viewer' },
  { value: 'OPERATOR', label: 'Operator' },
  { value: 'ADMIN', label: 'Administrator' },
  { value: 'SUPER_ADMIN', label: 'Super administrator' },
];

/** Signing in with a provider the homelab has already. Only super administrators see this: it decides who becomes one. */
export function SsoSettings() {
  const queryClient = useQueryClient();
  const save = useSave();
  const { proven, dialog } = useProven('Whoever changes this decides who can sign in');
  const { data, error } = useQuery({ queryKey: ['auth', 'sso', 'settings'], queryFn: endpoints.auth.sso.settings });
  const [form, setForm] = useState<SsoConfig | null>(null);
  const [secret, setSecret] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    const { hasSecret: _s, callback: _c, demo: _d, ...config } = data;
    setForm({ ...config, origin: config.origin || window.location.origin, name: config.issuer ? config.name : PRESETS[0].name });
    setSecret('');
  }, [data]);

  if (error) return <Section title="Single sign-on" icon={<Fingerprint className="h-4 w-4" />}><p className="text-sm text-text-muted">{problemText(error)}</p></Section>;
  if (!data || !form) return null;

  const set = <K extends keyof SsoConfig>(key: K, value: SsoConfig[K]) => setForm((f) => f && { ...f, [key]: value });
  const setRule = (i: number, patch: Partial<SsoRule>) => set('rules', form.rules.map((r, at) => (at === i ? { ...r, ...patch } : r)));
  const preset = PRESETS.find((p) => p.id === chosen) ?? presetOf(form.issuer, form.name);
  const locked = data.demo || save.busy;

  async function store() {
    await save.run(async () => {
      const saved = await proven(() => endpoints.auth.sso.save({ ...form!, issuer: form!.issuer.trim(), origin: form!.origin.trim().replace(/\/+$/, ''), ...(secret && { clientSecret: secret }) }));
      queryClient.setQueryData(['auth', 'sso', 'settings'], saved);
      void queryClient.invalidateQueries({ queryKey: ['auth', 'options'] });
    });
  }

  return (
    <Section
      title="Single sign-on"
      subtitle="Sign in with a provider you run already, over OpenID Connect"
      icon={<Fingerprint className="h-4 w-4" />}
      action={data.enabled ? <Badge tone="success" dot>on</Badge> : <Badge tone="neutral">off</Badge>}
    >
      {data.demo && <Hint>An example. The demo has one account, so nothing can be changed here. In your own Nexora you enter your provider.</Hint>}
      <fieldset disabled={locked} className="flex min-w-0 flex-col gap-5">
        <Toggle label="Let people sign in with it" description="Nexora first makes sure that the provider can be reached and answers as it should" checked={form.enabled} onChange={(v) => set('enabled', v)} disabled={locked} />

        <Group title="Provider">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Which one" hint={preset.note}>
              <Select value={preset.id} onChange={(e) => {
                const next = PRESETS.find((p) => p.id === e.target.value)!;
                setChosen(next.id);
                setForm((f) => f && { ...f, name: next.name, issuer: next.issuer ?? (PRESETS.some((p) => p.issuer === f.issuer) ? '' : f.issuer), scopes: next.scopes });
              }}>
                {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </Select>
            </Field>
            <Field label="Name on the button" hint={`People see "Sign in with ${form.name || '…'}"`}>
              <Input value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={40} />
            </Field>
            <Field label="Issuer" hint="An https address. Nexora finds everything else from it." className="sm:col-span-2">
              <Input value={form.issuer} onChange={(e) => set('issuer', e.target.value)} placeholder={preset.example} inputMode="url" autoCapitalize="none" spellCheck={false} />
            </Field>
            <Field label="Client ID">
              <Input value={form.clientId} onChange={(e) => set('clientId', e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
            </Field>
            <Field label="Client secret" hint={data.hasSecret ? 'Stored encrypted. Leave empty to keep it.' : 'Stored encrypted, and never shown again.'}>
              <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" placeholder={data.hasSecret ? '••••••••' : ''} />
            </Field>
            <Field label="Address of Nexora" hint="The one people open in their browser. The provider sends them back to it.">
              <Input value={form.origin} onChange={(e) => set('origin', e.target.value)} inputMode="url" autoCapitalize="none" spellCheck={false} />
            </Field>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-text-secondary">Redirect address to enter at the provider</span>
              <CopyField value={`${form.origin.trim().replace(/\/+$/, '')}/api/auth/sso/callback`} label="redirect address" />
            </div>
          </div>
        </Group>

        <Group title="Who gets in" note="When several rules match, the highest role counts. An account made this way gets its role anew at every sign-in.">
          {form.rules.map((rule, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-xl border border-surface-border/70 bg-surface-input p-2 sm:grid-cols-[9rem_1fr_12rem_auto] sm:border-0 sm:bg-transparent sm:p-0">
              <Select aria-label="Goes by" value={rule.by} onChange={(e) => setRule(i, { by: e.target.value as SsoRule['by'] })}>
                <option value="group">In the group</option>
                <option value="email">With the address</option>
              </Select>
              <Input aria-label={rule.by === 'group' ? 'Group' : 'Address'} className="order-3 col-span-2 sm:order-none sm:col-span-1" value={rule.value} onChange={(e) => setRule(i, { value: e.target.value })} placeholder={rule.by === 'group' ? 'homelab-admins' : 'you@example.com or @example.com'} autoCapitalize="none" spellCheck={false} />
              <Select aria-label="Becomes" className="order-4 col-span-2 sm:order-none sm:col-span-1" value={rule.role} onChange={(e) => setRule(i, { role: e.target.value as SsoRule['role'] })}>
                {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </Select>
              <Button variant="ghost" size="sm" aria-label="Remove this rule" onClick={() => set('rules', form.rules.filter((_, at) => at !== i))}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          <Button variant="outline" size="sm" className="self-start" onClick={() => set('rules', [...form.rules, { by: preset.groups ? 'group' : 'email', value: '', role: 'VIEWER' }])}>
            <Plus className="h-3.5 w-3.5" /> Add a rule
          </Button>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Everybody else at the provider" hint="Whoever no rule matches">
              <Select value={form.otherwise ?? ''} onChange={(e) => set('otherwise', (e.target.value || null) as SsoConfig['otherwise'])}>
                <option value="">Stays out</option>
                <option value="VIEWER">Viewer</option>
                <option value="OPERATOR">Operator</option>
              </Select>
            </Field>
            <Field label="Signing in with a password" hint="Super administrators always can. Otherwise nobody could repair this when the provider is down.">
              <Select value={form.passwords} onChange={(e) => set('passwords', e.target.value as SsoConfig['passwords'])}>
                <option value="everybody">Everybody with a password</option>
                <option value="super_admins">Only super administrators</option>
              </Select>
            </Field>
          </div>
          <Toggle label="Make accounts by itself" description="Otherwise people first need an account here, and connect it under Settings, Account" checked={form.createUsers} onChange={(v) => set('createUsers', v)} disabled={locked} />
        </Group>

        <details className="group">
          <summary className="cursor-pointer text-xs font-semibold text-text-muted hover:text-text-primary">Seldom needed</summary>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Scopes" hint="What Nexora asks the provider for">
              <Input value={form.scopes} onChange={(e) => set('scopes', e.target.value)} autoCapitalize="none" spellCheck={false} />
            </Field>
            <Field label="Claim with the groups">
              <Input value={form.groupsClaim} onChange={(e) => set('groupsClaim', e.target.value)} autoCapitalize="none" spellCheck={false} />
            </Field>
          </div>
        </details>

        {!data.demo && (
          <div className="flex flex-wrap items-center justify-end gap-3">
            <SaveBar busy={save.busy} saved={save.saved} error={save.error} />
            <Button onClick={() => void store()}>{form.enabled ? 'Check and save' : 'Save'}</Button>
          </div>
        )}
      </fieldset>
      {dialog}
    </Section>
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3" role="group" aria-label={title}>
      <div>
        <h4 className="text-sm font-medium text-text-primary">{title}</h4>
        {note && <p className="mt-0.5 text-xs text-text-muted">{note}</p>}
      </div>
      {children}
    </div>
  );
}

const Hint = ({ children }: { children: ReactNode }) => <p className="rounded-xl border border-info/20 bg-info/5 px-4 py-3 text-xs text-text-secondary">{children}</p>;
