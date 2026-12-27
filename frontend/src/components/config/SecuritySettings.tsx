import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fingerprint, Mail, Shield, ShieldCheck, Timer } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { SsoSettings } from './SsoSettings';
import { Section, SaveBar, useSave } from './shared';
import { Toggle, Input, Field, Select } from '@/components/ui/forms';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useProven } from '@/hooks/useProven';
import { useAuthStore } from '@/store/auth';
import { relativeTime } from '@/lib/utils';

interface SecurityForm {
  sessionTimeoutMinutes: string;
  absoluteSessionHours: string;
  maxLoginAttempts: string;
  lockoutMinutes: string;
  loginRateLimitPerMinute: string;
  passwordPolicyMinLength: string;
  auditDays: string;
}

interface SmtpForm {
  host: string;
  port: string;
  user: string;
  password: string;
  from: string;
  to: string;
  secure: boolean;
  tls: string;
}

const TLS_HINT: Record<string, string> = {
  verify: 'The safe choice, and right for every public mail service.',
  any: 'For your own server with a certificate it made itself. Somebody in your network could pretend to be it and read the password.',
  none: 'Everything, the password too, can be read on the way. Only for a server on the same machine.',
};

export function SecuritySettings() {
  const save = useSave();
  const queryClient = useQueryClient();
  const superAdmin = useAuthStore((s) => s.user?.role === 'SUPER_ADMIN');
  const { proven, dialog } = useProven('This decides how safe Nexora is for everybody');

  const { data } = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: endpoints.admin.settings.get,
  });

  const { data: health } = useQuery({
    queryKey: ['admin', 'securityHealth'],
    queryFn: endpoints.admin.securityHealth,
    refetchInterval: 30_000,
  });

  const settings = data?.settings;

  const [form, setForm] = useState<SecurityForm>({
    sessionTimeoutMinutes: '60',
    absoluteSessionHours: '168',
    maxLoginAttempts: '5',
    lockoutMinutes: '15',
    loginRateLimitPerMinute: '10',
    passwordPolicyMinLength: '10',
    auditDays: '365',
  });

  const [smtp, setSmtp] = useState<SmtpForm>({
    host: '',
    port: '587',
    user: '',
    password: '',
    from: '',
    to: '',
    secure: false,
    tls: 'verify',
  });

  useEffect(() => {
    if (!settings) return;
    setForm({
      sessionTimeoutMinutes: settings['security.sessionTimeoutMinutes'] ?? '60',
      absoluteSessionHours: settings['security.absoluteSessionHours'] ?? '168',
      maxLoginAttempts: settings['security.maxLoginAttempts'] ?? '5',
      lockoutMinutes: settings['security.lockoutMinutes'] ?? '15',
      loginRateLimitPerMinute: settings['security.loginRateLimitPerMinute'] ?? '10',
      passwordPolicyMinLength: settings['security.passwordPolicyMinLength'] ?? '10',
      auditDays: settings['security.auditDays'] ?? '365',
    });
    setSmtp({
      host: settings['security.smtpHost'] ?? '',
      port: settings['security.smtpPort'] ?? '587',
      user: settings['security.smtpUser'] ?? '',
      password: '',
      from: settings['security.smtpFrom'] ?? '',
      to: settings['security.smtpTo'] ?? '',
      secure: settings['security.smtpSecure'] === 'true',
      tls: settings['security.smtpTls'] || 'verify',
    });
  }, [settings]);

  function num(key: keyof SecurityForm): number {
    const parsed = Number.parseInt(form[key], 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  const requireSymbol = settings?.['security.passwordPolicyRequireSymbol'] === 'true';
  const twoFactorEnabled = settings?.['security.twoFactorEnabled'] === 'true';
  const auditEnabled = settings?.['security.auditEnabled'] === 'true';

  async function saveAll() {
    await save.run(async () => {
      await endpoints.admin.settings.update({
        'security.sessionTimeoutMinutes': num('sessionTimeoutMinutes'),
        'security.absoluteSessionHours': num('absoluteSessionHours'),
        'security.maxLoginAttempts': num('maxLoginAttempts'),
        'security.lockoutMinutes': num('lockoutMinutes'),
        'security.loginRateLimitPerMinute': num('loginRateLimitPerMinute'),
        'security.passwordPolicyMinLength': num('passwordPolicyMinLength'),
        'security.auditDays': num('auditDays'),
      });
    });
  }

  async function saveSmtp() {
    await save.run(async () => {
      const payload: Record<string, string | number | boolean> = {
        'security.smtpHost': smtp.host,
        'security.smtpPort': Number(smtp.port) || 587,
        'security.smtpUser': smtp.user,
        'security.smtpFrom': smtp.from,
        'security.smtpTo': smtp.to,
        'security.smtpSecure': smtp.secure,
        'security.smtpTls': smtp.tls,
      };
      if (smtp.password) payload['security.smtpPassword'] = smtp.password;
      await proven(() => endpoints.admin.settings.update(payload));
      await queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] });
    });
  }

  async function toggle(key: string, next: boolean) {
    await save.run(async () => {
      await proven(() => endpoints.admin.settings.update({ [key]: next }));
      await queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] });
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Section
          title="Sessions & login"
          subtitle="Timeouts, attempts and rate limiting"
          icon={<Timer className="h-4 w-4" />}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="Session timeout (min)" hint="Idle timeout per session">
              <Input
                type="number"
                min={5}
                value={form.sessionTimeoutMinutes}
                onChange={(e) => setForm((f) => ({ ...f, sessionTimeoutMinutes: e.target.value }))}
              />
            </Field>
            <Field label="Absolute max (hrs)" hint="Hard session expiry">
              <Input
                type="number"
                min={1}
                value={form.absoluteSessionHours}
                onChange={(e) => setForm((f) => ({ ...f, absoluteSessionHours: e.target.value }))}
              />
            </Field>
            <Field label="Max login attempts" hint="Before account lockout">
              <Input
                type="number"
                min={2}
                value={form.maxLoginAttempts}
                onChange={(e) => setForm((f) => ({ ...f, maxLoginAttempts: e.target.value }))}
              />
            </Field>
            <Field label="Lockout (min)" hint="Lockout duration">
              <Input
                type="number"
                min={1}
                value={form.lockoutMinutes}
                onChange={(e) => setForm((f) => ({ ...f, lockoutMinutes: e.target.value }))}
              />
            </Field>
            <Field label="Login rate (per min)" hint="Per-IP login cap" className="col-span-2">
              <Input
                type="number"
                min={5}
                value={form.loginRateLimitPerMinute}
                onChange={(e) => setForm((f) => ({ ...f, loginRateLimitPerMinute: e.target.value }))}
              />
            </Field>
          </div>
        </Section>

        <Section
          title="Password policy"
          subtitle="Requirements for new passwords"
          icon={<Shield className="h-4 w-4" />}
        >
          <Field label="Minimum length" hint="Enforced on creation and change">
            <Input
              type="number"
              min={8}
              value={form.passwordPolicyMinLength}
              onChange={(e) => setForm((f) => ({ ...f, passwordPolicyMinLength: e.target.value }))}
            />
          </Field>
          <Toggle
            label="Require a symbol"
            description="Passwords must contain at least one special character"
            checked={requireSymbol}
            onChange={(next) => void toggle('security.passwordPolicyRequireSymbol', next)}
          />
        </Section>

        <Section
          title="Security toggles"
          subtitle="System-wide security switches"
          icon={<ShieldCheck className="h-4 w-4" />}
        >
          <Toggle
            label="Two-factor auth"
            description="Whoever has connected an authenticator app enters a code when signing in. Everybody connects theirs under Account."
            disabled={twoFactorEnabled && !superAdmin}
            checked={twoFactorEnabled}
            onChange={(next) => void toggle('security.twoFactorEnabled', next)}
          />
          <Toggle
            label="Audit log"
            description="Write down who changed what, and who signed in"
            disabled={auditEnabled && !superAdmin}
            checked={auditEnabled}
            onChange={(next) => void toggle('security.auditEnabled', next)}
          />
          <Field label="Keep the audit log (days)" hint="Older entries are deleted every night">
            <Input type="number" min={7} max={3650} value={form.auditDays} onChange={(e) => setForm((f) => ({ ...f, auditDays: e.target.value }))} />
          </Field>
        </Section>
      </div>

      <Section
        title="SMTP Email"
        subtitle="Outbound email for alerts, recovery codes and notifications"
        icon={<Mail className="h-4 w-4" />}
        action={
          <div className="flex items-center gap-2">
            <SaveBar busy={save.busy} saved={save.saved} error={save.error} />
            <Button variant="outline" size="sm" onClick={() => void saveSmtp()} disabled={save.busy || !superAdmin}>
              Save SMTP
            </Button>
          </div>
        }
      >
        {!superAdmin && <p className="text-xs text-text-muted">Only a super administrator can change the mail server, because codes for forgotten passwords go through it.</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="SMTP Host" hint="e.g. smtp.gmail.com">
            <Input value={smtp.host} onChange={(e) => setSmtp((f) => ({ ...f, host: e.target.value }))} placeholder="smtp.gmail.com" />
          </Field>
          <Field label="SMTP Port" hint="587 for STARTTLS, 465 for TLS">
            <Input type="number" value={smtp.port} onChange={(e) => setSmtp((f) => ({ ...f, port: e.target.value }))} placeholder="587" />
          </Field>
          <Field label="From Address" hint="Sender email address">
            <Input type="email" value={smtp.from} onChange={(e) => setSmtp((f) => ({ ...f, from: e.target.value }))} placeholder="alerts@yourdomain.com" />
          </Field>
          <Field label="Recipient Address" hint="Where alert emails are sent">
            <Input type="email" value={smtp.to} onChange={(e) => setSmtp((f) => ({ ...f, to: e.target.value }))} placeholder="admin@yourdomain.com" />
          </Field>
          <Field label="Username" hint="SMTP auth username (leave blank if none)">
            <Input value={smtp.user} onChange={(e) => setSmtp((f) => ({ ...f, user: e.target.value }))} placeholder="SMTP username" autoComplete="off" />
          </Field>
          <Field label="Password" hint={!settings?.['security.smtpPassword'] ? 'If the server wants one' : smtp.host !== settings['security.smtpHost'] ? 'Enter it again: it is only kept for the server it belongs to' : 'Stored encrypted. Leave empty to keep it.'}>
            <Input type="password" value={smtp.password} onChange={(e) => setSmtp((f) => ({ ...f, password: e.target.value }))} placeholder="••••••••" autoComplete="off" />
          </Field>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Encryption" hint={TLS_HINT[smtp.tls]}>
            <Select value={smtp.tls} onChange={(e) => setSmtp((f) => ({ ...f, tls: e.target.value }))}>
              <option value="verify">Only with a trusted certificate</option>
              <option value="any">Accept any certificate</option>
              <option value="none">Encrypt only if possible</option>
            </Select>
          </Field>
          <Toggle
            label="Encrypted from the start"
            description="On for port 465. Off for port 587, where it begins with STARTTLS."
            checked={smtp.secure}
            onChange={(next) => setSmtp((f) => ({ ...f, secure: next }))}
          />
        </div>
      </Section>

      <div className="flex items-center justify-end gap-3">
        <SaveBar busy={save.busy} saved={save.saved} error={save.error} />
        <Button onClick={() => void saveAll()} disabled={save.busy}>
          Save session & policy
        </Button>
      </div>

      {superAdmin && <SsoSettings />}

      {health && (
        <Section
          title="Security health"
          subtitle="Current posture at a glance"
          icon={<ShieldCheck className="h-4 w-4" />}
        >
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { label: 'Users', value: String(health.users) },
              { label: 'Admins', value: String(health.admins) },
              { label: 'Active sessions', value: String(health.sessions) },
              { label: '2FA adoption', value: `${health.twoFactorAdoption}%` },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-surface-border/70 bg-surface-input px-4 py-3">
                <div className="text-[11px] uppercase tracking-wider text-text-muted">{item.label}</div>
                <div className="mt-1 font-display text-xl font-bold tabular text-text-primary">{item.value}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
            <span>
              Guest access: <b className={health.guestAccess ? 'text-accent' : ''}>{health.guestAccess ? 'enabled' : 'disabled'}</b>
            </span>
            <span className="h-3 w-px bg-surface-border" />
            <span>
              Last backup: <b>{health.lastBackup ? relativeTime(health.lastBackup.createdAt) : 'never'}</b>
            </span>
            <span className="h-3 w-px bg-surface-border" />
            <Badge tone={health.modes.readOnly ? 'warn' : 'success'}>
              {health.modes.readOnly ? 'read-only' : 'writable'}
            </Badge>
          </div>
        </Section>
      )}

      {dialog}

      <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
        <Fingerprint className="h-3.5 w-3.5" />
        Passwords are hashed with scrypt; sessions are revocable server-side.
      </div>
    </div>
  );
}
