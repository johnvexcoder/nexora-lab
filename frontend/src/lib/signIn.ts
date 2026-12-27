import { ApiError } from '@/api/client';

const PROBLEMS: Record<string, string> = {
  missing_credentials: 'Enter both a username and a password.',
  invalid_credentials: 'That username and password do not belong together.',
  account_locked: 'Too many wrong tries.',
  too_many_attempts: 'Too many tries.',
  too_many_requests: 'Too many tries.',
  challenge_expired: 'That took too long. Start again.',
  invalid_2fa: 'That code is not right, or was used already. Wait for the next one.',
  two_factor_required: 'Enter a code from your authenticator app, or one of your recovery codes.',
  method_unavailable: 'That way is not available for this account.',
  email_send_failed: 'The email could not be sent.',
  invalid_answers: 'Those answers are not right.',
  invalid_code: 'That code is not right.',
  recovery_locked: 'Too many wrong tries. Try again in an hour, or ask an administrator.',
  current_password_incorrect: 'That is not the password you have now.',
  demo_mode_restricted: 'That is switched off in the demo.',
};

/** What went wrong while signing in, in words. */
export function signInProblem(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Nexora does not answer. Is its server running?';
  // The client adds "(retry in 900s)" when the server says how long
  const [, code, seconds] = /^(\w+)(?: \(retry in (\d+)s\))?$/.exec(error.message) ?? [];
  const said = PROBLEMS[code] ?? error.detail ?? 'That did not work. Try again.';
  if (!seconds) return said;
  const minutes = Math.ceil(Number(seconds) / 60);
  return `${said} Try again in ${minutes <= 1 ? 'a minute' : `${minutes} minutes`}.`;
}

/** What `?sso=` on the way back from a sign-in provider means. */
export function ssoProblem(code: string | null, provider: string): string | null {
  if (!code) return null;
  const said: Record<string, string> = {
    unavailable: `${provider} can not be reached right now. The audit log says why.`,
    expired: 'That took too long, or ended in another browser. Try again.',
    denied: `${provider} did not let you in, or you cancelled.`,
    failed: `Nexora could not trust the answer of ${provider}. The audit log says why.`,
    unknown: 'You have no account in Nexora yet. Ask an administrator for one.',
    no_role: 'Your account may not use Nexora. Ask an administrator.',
    disabled: 'Your account in Nexora is switched off.',
    taken: 'Nexora has an account with your username already. If it is yours, sign in with its password and connect it under Settings, Account.',
    demo: `This is what it looks like. The demo has one account, so ${provider} leads nowhere here.`,
  };
  return said[code] ?? null;
}

/** A page of Nexora to go on to, or the start page for anything else in an address. */
export const localPath = (raw: string | null): string => (raw && /^\/(?![/\\])/.test(raw) && !raw.includes('\\') && !raw.startsWith('/login') ? raw : '/');

/** Where a click on "Sign in with …" leads. It has to begin at the address the provider sends people back to. */
export const ssoStart = (origin: string, to: string): string => `${origin}/api/auth/sso/start?${new URLSearchParams({ to })}`;
