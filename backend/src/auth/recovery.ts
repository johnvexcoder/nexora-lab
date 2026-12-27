import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { config } from '../config';
import { generateOtpCode, sha256, safeEqual } from '../security/crypto';
import { passwordStrength } from '../security/passwordPolicy';
import { clear, clientKey, hit, lockoutRemainingSeconds, recordLoginFailure } from '../security/rateLimit';
import { endAccess, inShort } from '../security/access';
import { getBoolSetting } from '../security/settings';
import { sendOtpEmail, smtpConfigured } from '../security/smtp';
import { acceptTotp, consumeRecoveryCode, getSecurityQuestionPrompts, getUserById, getUserByUsername, hasTotp, updateUser, verifySecurityQuestions, type UserRow } from '../security/users';
import { deny, note, Pending, wrap } from './signIn';

/**
 * A forgotten password. Answers or a code by email stand in for the password
 * only: with an authenticator app, that is still asked for. Otherwise whoever
 * gets into a mailbox would get into the lab.
 */

type Method = 'questions' | 'email';
interface Trip {
  userId: string;
  emailCode?: { hash: string; expires: number };
}

const TRIES = 5;
const HOUR = 60 * 60_000;
const trips = new Pending<Trip>(10 * 60_000);
const resets = new Pending<string>(10 * 60_000);

export const emailReady = (user: UserRow): boolean => user.email_otp_enabled === 1 && user.email !== null && smtpConfigured();
export const maskEmail = (email: string): string => `${email.slice(0, 1)}***@${email.split('@')[1] ?? ''}`;
/** For somebody who may be a stranger: enough to know where to look. */
const hintAt = (email: string): string => `${email.slice(0, 1)}***@${(email.split('@')[1] ?? '').slice(0, 1)}***`;

const methodsOf = (user: UserRow): Method[] => [...(getSecurityQuestionPrompts(user.id).length === 3 ? ['questions' as const] : []), ...(emailReady(user) ? ['email' as const] : [])];

/** Somebody who could use this: an account without a password has none to forget. */
function accountOf(name: unknown): UserRow | null {
  const user = typeof name === 'string' && name.trim() ? getUserByUsername(name.trim()) : null;
  return user && user.disabled === 0 && user.no_password === 0 ? user : null;
}

export const needsTotp = (user: UserRow): boolean => hasTotp(user) && getBoolSetting('security.twoFactorEnabled');

/** Answers that were wrong count for the account, wherever they come from. */
const guesses = (userId: string) => `recovery:${userId}`;
const locked = (userId: string) => lockoutRemainingSeconds(guesses(userId), 60, TRIES * 2) > 0;

export function createRecoveryRouter(): Router {
  const router = Router();

  router.use((req: Request, res: Response, next) => {
    const limit = hit(`recovery-ip:${clientKey(req)}`, 30, 15 * 60_000);
    if (limit.allowed) return next();
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    res.status(429).json({ error: 'too_many_attempts', retryAfter: limit.retryAfterSeconds });
  });

  const tripOf = (req: Request, res: Response): { key: string; trip: Trip; user: UserRow } | null => {
    const key = String(req.body?.recoveryToken ?? '');
    const trip = trips.get(key);
    const user = trip && getUserById(trip.userId);
    if (!trip || !user || user.disabled === 1) return deny(res, 400, { error: 'challenge_expired' });
    if (locked(user.id)) return deny(res, 429, { error: 'recovery_locked' });
    return { key, trip, user };
  };

  /** What follows an answer. Each has been counted before it was checked. */
  function settle(req: Request, res: Response, at: { key: string; user: UserRow }, ok: boolean, how: Method, error: string): void {
    note(req, `recovery.${how}_${ok ? 'ok' : 'failed'}`, ok ? 'success' : 'failure', at.user);
    if (!ok) {
      if (locked(at.user.id)) return void res.status(429).json({ error: 'recovery_locked' });
      return void res.status(400).json({ error });
    }
    trips.delete(at.key);
    const resetToken = randomBytes(24).toString('base64url');
    resets.put(resetToken, at.user.id);
    res.json({ resetToken, twoFactorRequired: needsTotp(at.user) });
  }

  router.post('/start', (req, res) => {
    const user = accountOf(req.body?.username);
    const methods = user ? methodsOf(user) : [];
    if (!user || methods.length === 0) return void res.json({ methods: [] });
    const recoveryToken = randomBytes(24).toString('base64url');
    trips.put(recoveryToken, { userId: user.id });
    note(req, 'recovery.started', 'success', user);
    res.json({ recoveryToken, methods, questions: methods.includes('questions') ? getSecurityQuestionPrompts(user.id) : [], emailMasked: methods.includes('email') ? hintAt(user.email!) : null });
  });

  router.post('/questions', wrap(async (req, res) => {
    const at = tripOf(req, res);
    if (!at) return;
    if (!methodsOf(at.user).includes('questions')) return void res.status(403).json({ error: 'method_unavailable' });
    const answers = Array.isArray(req.body?.answers) ? (req.body.answers as unknown[]).slice(0, 3).map((a) => String(a ?? '').slice(0, 200)) : [];
    // Counted before they are checked: many tries at the same moment must not all slip through
    recordLoginFailure(guesses(at.user.id), HOUR);
    settle(req, res, at, await verifySecurityQuestions(at.user.id, answers), 'questions', 'invalid_answers');
  }));

  router.post('/email', (req, res) => {
    const at = tripOf(req, res);
    if (!at) return;
    if (!emailReady(at.user)) return void res.status(403).json({ error: 'method_unavailable' });
    const limit = hit(`recovery-email:${at.user.id}`, 5, HOUR);
    if (!limit.allowed) return void res.status(429).json({ error: 'too_many_requests', retryAfter: limit.retryAfterSeconds });
    const code = generateOtpCode(6);
    sendOtpEmail(at.user.email!, code)
      .then(() => {
        at.trip.emailCode = { hash: sha256(code), expires: Date.now() + 10 * 60_000 };
        res.json({ ok: true, resentAfterSec: 30 });
      })
      .catch(() => res.status(400).json({ error: 'email_send_failed' }));
  });

  router.post('/email-verify', (req, res) => {
    const at = tripOf(req, res);
    if (!at) return;
    const sent = at.trip.emailCode;
    recordLoginFailure(guesses(at.user.id), HOUR);
    settle(req, res, at, sent !== undefined && sent.expires > Date.now() && safeEqual(sha256(String(req.body?.code ?? '').trim()), sent.hash), 'email', 'invalid_code');
  });

  router.post('/reset', (req, res) => {
    const key = String(req.body?.resetToken ?? '');
    const id = resets.get(key);
    const user = id ? getUserById(id) : null;
    if (!user || user.disabled === 1) return void res.status(400).json({ error: 'challenge_expired' });
    if (config.mockMode) return void res.status(403).json({ error: 'demo_mode_restricted' });
    const password = String(req.body?.newPassword ?? '');
    const weak = passwordStrength(password);
    if (weak) return void res.status(400).json({ error: 'weak_password', message: weak });
    if (needsTotp(user)) {
      if (locked(user.id)) return void res.status(429).json({ error: 'recovery_locked' });
      const code = String(req.body?.code ?? '').trim();
      if (!acceptTotp(user.id, code) && !consumeRecoveryCode(user.id, code)) {
        if (code) recordLoginFailure(guesses(user.id), HOUR);
        note(req, 'recovery.2fa_failed', 'failure', user);
        return void res.status(400).json({ error: code ? 'invalid_2fa' : 'two_factor_required' });
      }
    }
    resets.delete(key);
    clear(guesses(user.id));
    updateUser(user.id, { password });
    note(req, 'recovery.password_reset', 'success', user, inShort(endAccess(user.id)));
    res.json({ ok: true });
  });

  return router;
}
