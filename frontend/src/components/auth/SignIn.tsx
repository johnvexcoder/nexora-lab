import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Loader2, Lock, LogIn, Mail, ShieldCheck, User } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { AuthCard, AuthNote } from '@/components/auth/AuthCard';
import { RecoveryFlow } from '@/components/auth/RecoveryFlow';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/forms';
import { Segmented } from '@/components/ui/primitives';
import { signInProblem, ssoProblem, ssoStart } from '@/lib/signIn';
import { useAuthStore } from '@/store/auth';
import type { TwoFactorMethod } from '@/types/auth';

const ICON = 'pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted';
const LABELS: Record<TwoFactorMethod, string> = { totp: 'Authenticator app', email: 'Email code' };

/** Signing in, with everything that can belong to it. `to`: the page to open afterwards. */
export function SignIn({ to, subtitle }: { to: string; subtitle: string }) {
  const login = useAuthStore((s) => s.login);
  const [params] = useSearchParams();
  const { data: options } = useQuery({ queryKey: ['auth', 'options'], queryFn: endpoints.auth.options, staleTime: 60_000 });
  const { data: health } = useQuery({ queryKey: ['health'], queryFn: endpoints.health, staleTime: 30_000 });

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [second, setSecond] = useState<{ token: string; methods: TwoFactorMethod[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [recovered, setRecovered] = useState(false);
  // Hidden where only super administrators have a password
  const [asked, setAsked] = useState(params.has('local'));

  const sso = options?.sso ?? null;
  const withPassword = asked || !sso || options?.passwords !== 'super_admins';

  async function attempt(run: () => ReturnType<typeof login>) {
    setError(null);
    setBusy(true);
    try {
      const result = await run();
      if (result.twoFactorRequired && result.twoFactorToken) setSecond({ token: result.twoFactorToken, methods: result.twoFactorMethods ?? ['totp'] });
      else if (!result.ok) setError(result.error ?? null);
      return result.ok;
    } finally {
      setBusy(false);
    }
  }

  if (recovering) {
    return (
      <AuthCard subtitle="Get back into your account">
        <RecoveryFlow
          initialUsername={username}
          onExit={() => setRecovering(false)}
          onRecovered={(name) => {
            setUsername(name);
            setPassword('');
            setRecovered(true);
            setRecovering(false);
          }}
        />
      </AuthCard>
    );
  }

  if (second) {
    return (
      <AuthCard subtitle={`One more step for ${username}`}>
        <SecondStep
          {...second}
          busy={busy}
          error={error}
          onError={setError}
          onCode={(code, method) => attempt(() => login(username, password, second.token, code, method))}
          onBack={() => {
            setSecond(null);
            setError(null);
          }}
        />
      </AuthCard>
    );
  }

  const back = ssoProblem(params.get('sso'), sso?.name ?? 'The sign-in provider');
  return (
    <AuthCard subtitle={subtitle} footer={health?.demoCredentials ? 'Demo: admin / homelab-demo' : undefined}>
      <div className="flex flex-col gap-4">
        {recovered && <AuthNote good>Your password is changed. Sign in with the new one.</AuthNote>}
        {back && !error && <AuthNote good={params.get('sso') === 'demo'}>{back}</AuthNote>}
        {sso && (
          <a href={ssoStart(sso.origin, to)} className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-surface-border bg-surface-input px-4 text-sm font-semibold text-text-primary transition-colors hover:border-accent/50 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
            <LogIn className="size-4 text-accent" aria-hidden="true" />
            Sign in with {sso.name}
          </a>
        )}
        {sso && withPassword && (
          <div className="flex items-center gap-3 text-xs text-text-muted" aria-hidden="true">
            <span className="h-px flex-1 bg-surface-border" />
            or with a password
            <span className="h-px flex-1 bg-surface-border" />
          </div>
        )}
        {withPassword ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void attempt(() => login(username, password));
            }}
          >
            <Field label="Username">
              <div className="relative">
                <User className={ICON} />
                <Input className="pl-10" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus={!sso} />
              </div>
            </Field>
            <Field label="Password">
              <div className="relative">
                <Lock className={ICON} />
                <Input className="pl-10" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
              </div>
            </Field>
            {error && <AuthNote>{error}</AuthNote>}
            <Button type="submit" size="lg" disabled={busy} className="w-full">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
            <button type="button" onClick={() => setRecovering(true)} className="cursor-pointer self-center text-xs text-text-muted transition-colors hover:text-text-primary">
              Forgot your password?
            </button>
          </form>
        ) : (
          <button type="button" onClick={() => setAsked(true)} className="cursor-pointer self-center text-xs text-text-muted transition-colors hover:text-text-primary">
            Sign in as a super administrator with a password
          </button>
        )}
      </div>
    </AuthCard>
  );
}

function SecondStep({ token, methods, busy, error, onError, onCode, onBack }: { token: string; methods: TwoFactorMethod[]; busy: boolean; error: string | null; onError: (text: string | null) => void; onCode: (code: string, method: TwoFactorMethod) => Promise<boolean>; onBack: () => void }) {
  const [method, setMethod] = useState<TwoFactorMethod>(methods[0]);
  const [code, setCode] = useState('');
  const [sent, setSent] = useState<'no' | 'sending' | 'yes'>('no');

  async function send() {
    onError(null);
    setSent('sending');
    try {
      await endpoints.auth.twoFactorSendEmail({ twoFactorToken: token });
      setSent('yes');
    } catch (err) {
      onError(signInProblem(err));
      setSent('no');
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!(await onCode(code, method))) setCode('');
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <p className="flex items-center gap-2 rounded-xl border border-info/20 bg-info/10 px-4 py-3 text-sm text-info">
        <ShieldCheck className="h-4 w-4 shrink-0" /> Your password was right.
      </p>
      {methods.length > 1 && (
        <Segmented<TwoFactorMethod>
          label="Confirm with"
          value={method}
          onValueChange={(m) => {
            setMethod(m);
            setCode('');
            onError(null);
          }}
          options={methods.map((m) => ({ value: m, label: LABELS[m] }))}
        />
      )}
      {method === 'email' && (
        <Button type="button" variant="outline" size="sm" onClick={() => void send()} disabled={sent === 'sending'} className="self-start">
          {sent === 'sending' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
          {sent === 'yes' ? 'Send another code' : 'Send me a code'}
        </Button>
      )}
      <Field label={method === 'email' ? 'Code from the email' : 'Code from your authenticator app'} hint={method === 'totp' ? 'Without the app at hand, one of your recovery codes works too.' : sent === 'yes' ? 'It is on its way and works for 10 minutes.' : undefined}>
        <div className="relative">
          <KeyRound className={ICON} />
          <Input key={method} className="pl-10 font-mono tracking-[0.2em]" value={code} onChange={(e) => setCode(e.target.value)} inputMode={method === 'email' ? 'numeric' : 'text'} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required autoFocus />
        </div>
      </Field>
      {error && <AuthNote>{error}</AuthNote>}
      <Button type="submit" size="lg" disabled={busy || code.trim().length < 6} className="w-full">
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        {busy ? 'Checking…' : 'Sign in'}
      </Button>
      <button type="button" onClick={onBack} className="cursor-pointer self-center text-xs text-text-muted transition-colors hover:text-text-primary">
        Back
      </button>
    </form>
  );
}
