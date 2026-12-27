import { randomBytes } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config';
import { getDb } from '../db/database';
import { CSRF_COOKIE } from '../security/csrf';
import { checkPassword, generateOtpCode, isWeakHash, safeEqual, sha256, verifyPassword } from '../security/crypto';
import { authOptional, requireAuth } from '../security/middleware';
import { passwordStrength } from '../security/passwordPolicy';
import { clear, clientKey, hit, lockoutRemainingSeconds, recordLoginFailure } from '../security/rateLimit';
import { listSessionsForUser, noteStepUp, revokeAllSessionsForUser, revokeSession, revokeSessionByUser, stepUpUntil } from '../security/session';
import { getBoolSetting, getIntSetting } from '../security/settings';
import { sendOtpEmail, smtpConfigured } from '../security/smtp';
import {
  acceptTotp, clearRecoveryEmail, clearSecurityQuestions, consumeRecoveryCode, disableTwoFactor, enableTwoFactor, getSecurityQuestionPrompts, getUserById,
  getUserByUsername, hasTotp, isPasswordReuse, renewRecoveryCodes, setRecoveryEmail, setSecurityQuestions, setupTwoFactor, strengthenHash, updateUser, type UserRow,
} from '../security/users';
import { createRecoveryRouter, emailReady, maskEmail, needsTotp } from './recovery';
import { confirmed, describeSession, endSession, note, Pending, startSession, wrap } from './signIn';
import { endAccess, inShort } from '../security/access';
import { ssoSettings, stepUpBySso } from './sso';
import { createSsoRouter, signInOptions } from './ssoRoutes';

type Method = 'totp' | 'email';

/** Somebody whose password was right and who now has to show a second thing. */
interface Challenge {
  userId: string;
  emailCode?: { hash: string; expires: number };
}

const challenges = new Pending<Challenge>(5 * 60_000);
/** Wrong codes, for the account and not for the challenge: a new challenge is only a password away. */
const CODE_TRIES = 8;
const CODE_MINUTES = 15;
const codeKey = (userId: string) => `2fa:${userId}`;

const methodsOf = (user: UserRow): Method[] => ['totp' as const, ...(emailReady(user) ? ['email' as const] : [])];

function notInDemo(_req: Request, res: Response, next: NextFunction): void {
  if (!config.mockMode) return next();
  res.status(403).json({ error: 'demo_mode_restricted', message: 'Passwords and other ways to sign in can not be changed in demo mode.' });
}

/** Wrong passwords for one name in an hour, from everywhere together, before only known addresses may go on. */
const GUESSES_PER_HOUR = 60;

/** Whether somebody has a session from this address, or had one lately. */
function wasHere(username: string, ip: string): boolean {
  return ip !== '' && getDb().prepare('SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.username = ? COLLATE NOCASE AND s.ip = ? LIMIT 1').get(username, ip) !== undefined;
}

export function createAuthRouter(): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use('/sso', createSsoRouter(startSession));
  router.use('/recovery', recoveryStatus(), createRecoveryRouter());

  /* ── Signing in and out ─────────────────────────────────────────── */

  router.get('/options', (_req, res) => void res.json(signInOptions()));

  router.post('/login', wrap(async (req, res) => {
    const from = clientKey(req);
    const cap = hit(`login:${from}`, Math.max(5, getIntSetting('security.loginRateLimitPerMinute', 10)));
    if (!cap.allowed) return void res.status(429).json({ error: 'too_many_attempts', retryAfter: cap.retryAfterSeconds });

    if (typeof req.body?.twoFactorToken === 'string' && req.body.twoFactorToken) return secondStep(req, res, req.body.twoFactorToken);

    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!username || !password) return void res.status(400).json({ error: 'missing_credentials' });
    // Hashing takes longer the longer it is
    if (password.length > 1_000) return void res.status(401).json({ error: 'invalid_credentials' });

    // Every answer below is the same for names that exist and names that don't
    const key = `lock:${from}:${username.slice(0, 64).toLowerCase()}`;
    const tries = Math.max(2, getIntSetting('security.maxLoginAttempts', 5));
    const minutes = Math.max(1, getIntSetting('security.lockoutMinutes', 15));
    const locked = () => lockoutRemainingSeconds(key, minutes, tries);
    if (locked() > 0) return void res.status(429).json({ error: 'account_locked', retryAfter: locked() });
    // Guesses from many places. The account stays open from where it was used before, or this would lock its owner out
    const everywhere = `lock-all:${username.slice(0, 64).toLowerCase()}`;
    const wait = lockoutRemainingSeconds(everywhere, 60, GUESSES_PER_HOUR);
    if (wait > 0 && !wasHere(username, req.ip ?? '')) return void res.status(429).json({ error: 'account_locked', retryAfter: wait });

    // Counted before it is checked: many tries at the same moment must not all slip through
    recordLoginFailure(key, minutes * 60_000);
    recordLoginFailure(everywhere, 60 * 60_000);
    const user = getUserByUsername(username);
    const usable = user !== null && user.no_password === 0;
    const right = await checkPassword(password, usable ? { salt: user.password_salt, hash: user.password_hash } : null);
    if (!user || !right || user.disabled === 1) {
      note(req, right ? 'login.blocked' : 'login.failed', right ? 'denied' : 'failure', user ?? { id: '', username: username.slice(0, 64), role: '' }, right ? 'account disabled' : undefined);
      if (locked() > 0) return void res.status(429).json({ error: 'account_locked', retryAfter: locked() });
      return void res.status(401).json({ error: 'invalid_credentials' });
    }

    clear(key);
    clear(everywhere);
    if (isWeakHash(user.password_hash)) strengthenHash(user.id, password, user.password_hash);

    const sso = ssoSettings();
    if (sso.enabled && sso.passwords === 'super_admins' && user.role !== 'SUPER_ADMIN') {
      note(req, 'login.blocked', 'denied', user, 'single sign-on only');
      return void res.status(403).json({ error: 'sso_only', message: `Sign in with ${sso.name}.` });
    }

    if (needsTotp(user)) {
      const twoFactorToken = randomBytes(24).toString('base64url');
      challenges.put(twoFactorToken, { userId: user.id });
      note(req, 'login.password_ok', 'success', user, '2fa required');
      return void res.json({ twoFactorRequired: true, twoFactorToken, username: user.username, twoFactorMethods: methodsOf(user) });
    }
    finish(req, res, user);
  }));

  function secondStep(req: Request, res: Response, token: string): void {
    const challenge = challenges.get(token);
    const user = challenge && getUserById(challenge.userId);
    if (!challenge || !user || user.disabled === 1) return void res.status(400).json({ error: 'challenge_expired' });
    const locked = () => lockoutRemainingSeconds(codeKey(user.id), CODE_MINUTES, CODE_TRIES);
    if (locked() > 0) return void res.status(429).json({ error: 'account_locked', retryAfter: locked() });

    const code = String(req.body?.twoFactorCode ?? '').trim();
    const mailed = challenge.emailCode;
    const right = req.body?.twoFactorMethod === 'email'
      ? mailed !== undefined && mailed.expires > Date.now() && safeEqual(sha256(code), mailed.hash)
      : acceptTotp(user.id, code.replace(/\s/g, '')) || consumeRecoveryCode(user.id, code);
    if (!right) {
      recordLoginFailure(codeKey(user.id), CODE_MINUTES * 60_000);
      note(req, 'login.2fa_failed', 'failure', user);
      if (locked() > 0) return void res.status(429).json({ error: 'account_locked', retryAfter: locked() });
      return void res.status(401).json({ error: 'invalid_2fa', twoFactorToken: token });
    }
    challenges.delete(token);
    clear(codeKey(user.id));
    finish(req, res, user);
  }

  function finish(req: Request, res: Response, user: UserRow): void {
    note(req, 'login.success', 'success', user);
    const csrf = startSession(req, res, user);
    res.json(describeSession(getUserById(user.id)!, { csrf }));
  }

  router.post('/2fa/email/send', (req: Request, res: Response) => {
    const challenge = challenges.get(String(req.body?.twoFactorToken ?? ''));
    const user = challenge && getUserById(challenge.userId);
    if (!challenge || !user) return void res.status(400).json({ error: 'challenge_expired' });
    if (!methodsOf(user).includes('email')) return void res.status(403).json({ error: 'method_unavailable' });
    const limit = hit(`2fa-email:${user.id}`, 5, 60 * 60_000);
    if (!limit.allowed) return void res.status(429).json({ error: 'too_many_requests', retryAfter: limit.retryAfterSeconds });
    const code = generateOtpCode(6);
    sendOtpEmail(user.email!, code)
      .then(() => {
        challenge.emailCode = { hash: sha256(code), expires: Date.now() + 10 * 60_000 };
        note(req, 'login.2fa_email_sent', 'success', user);
        res.json({ ok: true, resentAfterSec: 30 });
      })
      .catch(() => res.status(400).json({ error: 'email_send_failed' }));
  });

  router.post('/logout', authOptional, (req: Request, res: Response) => {
    if (req.auth?.sessionId) revokeSession(req.auth.sessionId);
    endSession(res);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req: Request, res: Response) => {
    const { user, sessionId } = req.auth!;
    res.json(describeSession(getUserById(user.id)!, { id: sessionId, csrf: req.cookies?.[CSRF_COOKIE] }));
  });

  /* ── Password and authenticator app ─────────────────────────────── */

  router.post('/change-password', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res, { needsPassword: true });
    if (!user) return;
    const next = String(req.body?.newPassword ?? '');
    const weak = passwordStrength(next);
    if (weak) return void res.status(400).json({ error: 'weak_password', details: weak, message: weak });
    if (isPasswordReuse(user.id, next)) return void res.status(400).json({ error: 'password_reuse', message: 'That is the password you have now.' });
    updateUser(user.id, { password: next });
    const { sessionId } = req.auth!;
    // Programs that sign in with a token go on, unless the old password may be known to somebody
    const ended = req.body?.everything === true ? inShort(endAccess(user.id, sessionId)) : `sessions revoked: ${revokeAllSessionsForUser(user.id, sessionId)}`;
    note(req, 'password.changed', 'success', user, ended);
    res.json({ ok: true });
  });

  router.post('/2fa/setup', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res);
    if (!user) return;
    if (!getBoolSetting('security.twoFactorEnabled')) return void res.status(403).json({ error: 'feature_disabled' });
    if (hasTotp(user)) return void res.status(409).json({ error: 'already_enabled', message: 'An authenticator app is connected already. Turn it off first to use another one.' });
    const { secret, recoveryCodes } = setupTwoFactor(user.id);
    note(req, '2fa.setup_started', 'success', user);
    res.json({ secret, recoveryCodes, otpauth: `otpauth://totp/Nexora:${encodeURIComponent(user.username)}?secret=${secret}&issuer=Nexora&period=30&digits=6&algorithm=SHA1` });
  });

  router.post('/2fa/verify-setup', requireAuth, notInDemo, (req: Request, res: Response) => {
    const { user, sessionId } = req.auth!;
    if (!hit(`2fa-setup:${user.id}`, 10, 5 * 60_000).allowed) return void res.status(429).json({ error: 'too_many_requests' });
    if (!enableTwoFactor(user.id, String(req.body?.code ?? '').replace(/\s/g, ''))) return void res.status(400).json({ error: 'invalid_2fa' });
    // Sessions from before were opened without the second step
    const revoked = revokeAllSessionsForUser(user.id, sessionId);
    note(req, '2fa.enabled', 'success', user, `sessions revoked: ${revoked}`);
    res.json({ ok: true });
  });

  router.post('/2fa/disable', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res);
    if (!user) return;
    disableTwoFactor(user.id);
    note(req, '2fa.disabled', 'success', user);
    res.json({ ok: true });
  });

  router.post('/2fa/regenerate-recovery', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res);
    if (!user) return;
    if (!hasTotp(user)) return void res.status(400).json({ error: 'not_enabled', message: 'Connect an authenticator app first.' });
    const recoveryCodes = renewRecoveryCodes(user.id);
    note(req, '2fa.recovery_regenerated', 'success', user);
    res.json({ recoveryCodes });
  });

  /* ── Step-up: prove who you are again before something delicate ──── */

  /** The strongest an account has. */
  const stepUpMethod = (user: UserRow) => (hasTotp(user) ? 'totp' : user.no_password === 0 ? 'password' : stepUpBySso(user.id) ? 'sso' : 'none');

  router.get('/step-up', requireAuth, (req: Request, res: Response) => {
    const method = stepUpMethod(getUserById(req.auth!.user.id)!);
    res.json({ method, until: stepUpUntil(req.auth!.sessionId), ...(method === 'sso' && { provider: ssoSettings().name }) });
  });

  router.post('/step-up', requireAuth, (req: Request, res: Response) => {
    const { user: { id }, sessionId } = req.auth!;
    const user = getUserById(id)!;
    const key = `step-up:${id}`;
    const limit = hit(key, 5, 5 * 60_000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      return void res.status(429).json({ error: 'too_many_requests', message: `Too many tries. Wait ${Math.ceil(limit.retryAfterSeconds / 60)} min.` });
    }
    const method = stepUpMethod(user);
    if (method !== 'totp' && method !== 'password') return void res.status(400).json({ error: 'not_possible', message: 'Your account has no password in Nexora.' });
    const code = String(req.body?.code ?? '');
    const right = method === 'totp' ? acceptTotp(id, code.replace(/\s/g, '')) || consumeRecoveryCode(id, code.trim()) : verifyPassword(String(req.body?.password ?? '').slice(0, 1_000), user.password_salt, user.password_hash);
    note(req, 'step_up', right ? 'success' : 'failure', user, method);
    if (!right) {
      return void res.status(400).json(method === 'totp'
        ? { error: 'invalid_2fa', message: 'That code is not right, or was used already. Wait for the next one.' }
        : { error: 'current_password_incorrect', message: 'That password is not right.' });
    }
    clear(key);
    res.json({ until: noteStepUp(sessionId) });
  });

  /* ── Recovery email and security questions ──────────────────────── */

  router.post('/2fa/email/enable', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res, { needsPassword: true });
    if (!user) return;
    const email = String(req.body?.email ?? '').trim();
    if (email.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/.test(email)) return void res.status(400).json({ error: 'invalid_email' });
    setRecoveryEmail(user.id, email);
    note(req, '2fa.email_enabled', 'success', user);
    res.json({ ok: true });
  });

  router.post('/2fa/email/disable', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res, { needsPassword: true });
    if (!user) return;
    clearRecoveryEmail(user.id);
    note(req, '2fa.email_disabled', 'success', user);
    res.json({ ok: true });
  });

  router.post('/security-questions/setup', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res, { needsPassword: true });
    if (!user) return;
    const questions = Array.isArray(req.body?.questions) ? (req.body.questions as Array<{ question?: unknown; answer?: unknown }>) : [];
    const fine = (v: unknown, min: number): v is string => typeof v === 'string' && v.trim().length >= min && v.length <= 200;
    if (questions.length !== 3 || !questions.every((q) => fine(q?.question, 4) && fine(q?.answer, 2))) return void res.status(400).json({ error: 'invalid_questions' });
    setSecurityQuestions(user.id, questions as Array<{ question: string; answer: string }>);
    note(req, 'recovery.questions_set', 'success', user);
    res.json({ ok: true });
  });

  router.post('/security-questions/clear', requireAuth, notInDemo, (req: Request, res: Response) => {
    const user = confirmed(req, res, { needsPassword: true });
    if (!user) return;
    clearSecurityQuestions(user.id);
    note(req, 'recovery.questions_cleared', 'success', user);
    res.json({ ok: true });
  });

  /* ── Sessions ───────────────────────────────────────────────────── */

  router.get('/sessions', requireAuth, (req: Request, res: Response) => {
    res.json({ sessions: listSessionsForUser(req.auth!.user.id, req.auth!.sessionId) });
  });

  router.post('/sessions/:id/terminate', requireAuth, (req: Request, res: Response) => {
    const { user, sessionId } = req.auth!;
    revokeSessionByUser(user.id, req.params.id);
    if (req.params.id === sessionId) endSession(res);
    note(req, 'session.terminated', 'success', user);
    res.json({ ok: true });
  });

  router.post('/sessions/terminate-all', requireAuth, (req: Request, res: Response) => {
    const { user, sessionId } = req.auth!;
    const revoked = revokeAllSessionsForUser(user.id, sessionId);
    note(req, 'sessions.terminated_all', 'success', user, `revoked ${revoked}`);
    res.json({ ok: true, revoked });
  });

  return router;
}

/** For the account page, so it is not counted like the rest of the recovery. */
function recoveryStatus(): Router {
  const router = Router();
  router.get('/status', requireAuth, (req: Request, res: Response) => {
    const user = getUserById(req.auth!.user.id)!;
    res.json({
      questionsConfigured: getSecurityQuestionPrompts(user.id).length === 3,
      email: user.email ? maskEmail(user.email) : null,
      emailOtpEnabled: user.email_otp_enabled === 1,
      smtpConfigured: smtpConfigured(),
      twoFactorAvailable: getBoolSetting('security.twoFactorEnabled'),
    });
  });
  return router;
}
