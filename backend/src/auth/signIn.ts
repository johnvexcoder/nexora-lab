import type { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { audit } from '../security/audit';
import { clearSessionCookie, createSession, setSessionCookie } from '../security/session';
import { CSRF_COOKIE, setCsrfCookie } from '../security/csrf';
import { guestPermissionsFor, permissionsForRole } from '../security/permissions';
import { TooBusy } from '../security/crypto';
import { clear, hit } from '../security/rateLimit';
import { getBoolSetting, getJsonSetting } from '../security/settings';
import { stepUpUntil } from '../security/session';
import { getUserById, hasTotp, recordLogin, toPublicUser, verifyPassword, type UserRow } from '../security/users';
import { notifyDispatcher } from '../services/notifyDispatch';

/** What signing in with a password, with a provider and after a recovery have in common. */

/** Whoever this is has proven it. Gives the CSRF token of the new session. */
export function startSession(req: Request, res: Response, user: UserRow): string {
  recordLogin(user.id);
  const { token, maxAgeMs } = createSession(user.id, req);
  setSessionCookie(res, token, maxAgeMs);
  const csrf = setCsrfCookie(res, maxAgeMs);
  notifyDispatcher.notifyLogin(user.username, req.ip ?? '', user.role);
  return csrf;
}

export function endSession(res: Response): void {
  clearSessionCookie(res);
  res.clearCookie(CSRF_COOKIE, { sameSite: 'lax', secure: config.cookieSecure, path: '/' });
}

/** What the page needs to know about whoever is signed in. */
export function describeSession(user: UserRow, session: { id?: string; csrf?: string }) {
  return {
    user: toPublicUser(user),
    permissions: user.role === 'GUEST' ? guestPermissionsFor(getJsonSetting<string[]>('access.guest.scopes', [])) : permissionsForRole(user.role),
    modes: {
      readOnly: getBoolSetting('security.readOnly'),
      emergencyLock: getBoolSetting('security.emergencyLock'),
      safeMode: getBoolSetting('security.safeMode'),
      guest: getBoolSetting('access.guest.enabled'),
      mockMode: config.mockMode,
    },
    session,
  };
}

export function note(req: Request, action: string, result: 'success' | 'failure' | 'denied', user?: { id: string; username: string; role: string }, details?: string): void {
  audit({ ts: Date.now(), userId: user?.id, username: user?.username, role: user?.role, ip: req.ip, userAgent: req.headers['user-agent'], action, result, details });
}

/** While too many passwords are being checked, nobody waits in line for minutes. */
export const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch((err: unknown) => {
    if (!(err instanceof TooBusy)) return next(err);
    res.setHeader('Retry-After', '5');
    res.status(503).json({ error: 'too_busy', message: 'Many people are signing in right now. Try again in a few seconds.' });
  });
};

/** Answers with a refusal, for functions that give null then. */
export function deny(res: Response, status: number, body: Record<string, unknown>): null {
  res.status(status).json(body);
  return null;
}

/**
 * Before the way somebody signs in changes, they prove who they are: with the
 * password, or for an account without one, by having signed in at the provider
 * again. With an authenticator app that is asked for too, or an open session and
 * a password would be enough to get rid of it. Answers itself and gives null
 * when that is not so.
 */
export function confirmed(req: Request, res: Response, o: { needsPassword?: boolean } = {}): UserRow | null {
  const { user: { id }, sessionId } = req.auth!;
  const user = getUserById(id)!;
  if (user.no_password === 1) {
    if (o.needsPassword) return deny(res, 400, { error: 'no_password', message: 'Your account has no password here. An administrator can give it one.' });
    if (stepUpUntil(sessionId) !== null) return user;
    return deny(res, 403, { error: 'step_up_required', message: 'Confirm that it is you first.' });
  }
  // Somebody at an open session must not find out the password by trying
  const limit = hit(`confirm:${id}`, 8, 5 * 60_000);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    return deny(res, 429, { error: 'too_many_requests', message: `Too many tries. Wait ${Math.ceil(limit.retryAfterSeconds / 60)} min.` });
  }
  if (verifyPassword(String(req.body?.currentPassword ?? req.body?.password ?? '').slice(0, 1_000), user.password_salt, user.password_hash)) {
    clear(`confirm:${id}`);
    // With a temporary password there is nothing to protect yet, and no page to ask on
    if (hasTotp(user) && user.must_change_password !== 1 && stepUpUntil(sessionId) === null) return deny(res, 403, { error: 'step_up_required', message: 'Confirm that it is you first.' });
    return user;
  }
  note(req, 'password.confirm_failed', 'failure', user);
  return deny(res, 400, { error: 'current_password_incorrect' });
}

/** Things somebody has begun and has to finish soon, by a key only they know. */
export class Pending<T> {
  private readonly entries = new Map<string, { value: T; expires: number }>();
  constructor(private readonly ttlMs: number) {}

  put(key: string, value: T): void {
    const now = Date.now();
    for (const [k, e] of this.entries) {
      if (e.expires > now && this.entries.size < 10_000) break; // Oldest first
      this.entries.delete(k);
    }
    this.entries.set(key, { value, expires: now + this.ttlMs });
  }

  get(key: string): T | null {
    const e = this.entries.get(key);
    return e && e.expires > Date.now() ? e.value : null;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}
