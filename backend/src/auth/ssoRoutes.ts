import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { getJsonSetting } from '../security/settings';
import { audit } from '../security/audit';
import { guestsWelcome, requireAuth, requireRole } from '../security/middleware';
import { clientKey, hit } from '../security/rateLimit';
import { loadSessionQuietly, noteStepUp, stepUpUntil } from '../security/session';
import { getUserById, type UserRow } from '../security/users';
import { discover, forgetProvider, OidcError } from './oidc';
import { arrive, hasClientSecret, identityOf, leave, linkUser, newBrowser, provesPresence, redirectUri, resolveUser, saveSso, ssoProblem, ssoSchema, ssoSettings, stepUpBySso, unlinkUser, type Purpose, type SsoSettings } from './sso';

const COOKIE = 'nexora_sso';
const PATH = '/api/auth/sso';

/** A page of Nexora, or the start page for anything else that may come in here. */
export const localPath = (raw: unknown): string => (typeof raw === 'string' && raw.length <= 500 && /^\/(?![/\\])[\x21-\x7e]*$/.test(raw) && !raw.includes('\\') && !raw.startsWith('/api/') ? raw : '/');

/** What the demo shows. Nobody can sign in with it: a demo has one account. */
const DEMO: SsoSettings = {
  enabled: true, name: 'Authentik', issuer: 'https://auth.example.com/application/o/nexora/', clientId: 'nexora', scopes: 'openid profile email', origin: 'https://nexora.example.com', groupsClaim: 'groups',
  rules: [{ by: 'group', value: 'homelab-admins', role: 'ADMIN' }, { by: 'group', value: 'family', role: 'VIEWER' }], otherwise: null, createUsers: true, passwords: 'everybody',
};
const settingsNow = (): SsoSettings => (config.mockMode ? DEMO : ssoSettings());

const saveSchema = ssoSchema.extend({ clientSecret: z.string().max(1_000).optional() });

/** What the sign-in page has to know. */
export function signInOptions(): { sso: { name: string; origin: string } | null; passwords: 'everybody' | 'super_admins'; guests: boolean; guestScopes: string[] } {
  const s = settingsNow();
  const guests = guestsWelcome();
  const guestScopes = guests ? getJsonSetting<string[]>('access.guest.scopes', []) : [];
  return s.enabled ? { sso: { name: s.name, origin: config.mockMode ? '' : s.origin }, passwords: s.passwords, guests, guestScopes } : { sso: null, passwords: 'everybody', guests, guestScopes };
}

/** `/api/auth/sso/*`: signing in with an OpenID Connect provider, and its settings. */
export function createSsoRouter(startSession: (req: Request, res: Response, user: UserRow) => void): Router {
  const router = Router();

  const record = (req: Request, action: string, result: 'success' | 'failure' | 'denied', details: string, user?: { id: string; username: string; role: string }) =>
    audit({ ts: Date.now(), userId: user?.id, username: user?.username, role: user?.role, ip: req.ip, userAgent: req.headers['user-agent'], action, result, details });

  const busy = (req: Request, res: Response): boolean => {
    const limit = hit(`sso:${clientKey(req)}`, 30);
    if (limit.allowed) return false;
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    res.status(429).json({ error: 'too_many_requests', message: 'Too many tries. Wait a minute.' });
    return true;
  };

  async function depart(req: Request, res: Response, purpose: Purpose): Promise<string> {
    // The same cookie for several tabs, so that they don't lose each other
    const known = req.cookies?.[COOKIE];
    const browser = known && /^[\w-]{32}$/.test(known) ? known : newBrowser();
    const url = await leave(purpose, browser);
    // Lax: the way back begins on the provider's site
    res.cookie(COOKIE, browser, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure || ssoSettings().origin.startsWith('https:'), path: PATH, maxAge: 10 * 60_000 });
    return url;
  }

  router.get('/start', (req, res, next) => {
    if (config.mockMode) return res.redirect(302, '/login?sso=demo');
    if (busy(req, res)) return;
    depart(req, res, { kind: 'sign-in', to: localPath(req.query.to) })
      .then((url) => res.redirect(302, url))
      .catch((err: unknown) => {
        if (!(err instanceof OidcError)) return next(err);
        record(req, 'sso.failed', 'failure', err.message);
        res.redirect(302, '/login?sso=unavailable');
      });
  });

  // These change something for whoever is signed in, so a link from somewhere else must not start them
  const signedIn = (kind: 'link' | 'step-up') => (req: Request, res: Response, next: (err: unknown) => void) => {
    if (config.mockMode) return void res.status(403).json({ error: 'demo_mode_restricted', message: 'The demo has one account. Single sign-on works in your own Nexora.' });
    if (busy(req, res)) return;
    const { user, sessionId } = req.auth!;
    if (kind === 'step-up' && !stepUpBySso(user.id)) return void res.status(400).json({ error: 'not_possible', message: 'Your sign-in provider can not confirm this. Ask an administrator for a password in Nexora.' });
    if (kind === 'link' && stepUpUntil(sessionId) === null) return void res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
    depart(req, res, { kind, userId: user.id, sessionId })
      .then((url) => res.json({ url }))
      .catch((err: unknown) => (err instanceof OidcError ? void res.status(502).json({ error: 'sso_unavailable', message: err.message }) : next(err)));
  };
  router.post('/link', requireAuth, signedIn('link'));
  router.post('/step-up', requireAuth, signedIn('step-up'));

  router.get('/callback', (req, res, next) => {
    if (busy(req, res)) return;
    res.setHeader('Cache-Control', 'no-store');
    void (async () => {
      const back = await arrive(req.query as Record<string, unknown>, req.cookies?.[COOKIE]);
      if (!back) return res.redirect(302, '/login?sso=expired');
      const { purpose, claims, startedAt } = back;

      if (purpose.kind === 'sign-in') {
        if (!claims) return res.redirect(302, '/login?sso=denied');
        const found = resolveUser(claims);
        if ('refused' in found) {
          record(req, 'sso.failed', 'denied', `${found.refused}: ${String(claims.preferred_username ?? claims.email ?? claims.sub).slice(0, 200)}`);
          return res.redirect(302, `/login?sso=${found.refused}`);
        }
        if (found.created) record(req, 'user.created', 'success', `by single sign-on, role=${found.user.role}`, found.user);
        record(req, 'login.sso', 'success', '', found.user);
        startSession(req, res, found.user);
        return res.redirect(302, purpose.to);
      }

      // Whoever left has to be the one who comes back
      const now = loadSessionQuietly(req);
      const user = now && getUserById(now.user.id);
      if (!now || !user || now.sessionId !== purpose.sessionId || user.id !== purpose.userId) return res.redirect(302, '/login?sso=expired');
      if (purpose.kind === 'link') {
        const linked = claims !== null && linkUser(claims, user.id);
        record(req, 'sso.linked', linked ? 'success' : 'failure', claims ? String(claims.preferred_username ?? claims.sub).slice(0, 200) : 'refused by the provider', user);
        return res.redirect(302, `/settings?tab=account&sso=${linked ? 'linked' : claims ? 'elsewhere' : 'denied'}`);
      }
      const proven = claims !== null && provesPresence(claims, user.id, startedAt);
      record(req, 'step_up', proven ? 'success' : 'failure', 'sso', user);
      if (proven) noteStepUp(now.sessionId);
      return res.redirect(302, `/confirmed${proven ? '' : '?failed'}`);
    })().catch((err: unknown) => {
      if (!(err instanceof OidcError)) return next(err);
      record(req, 'sso.failed', 'failure', err.message);
      res.redirect(302, '/login?sso=failed');
    });
  });

  router.delete('/link', requireAuth, (req, res) => {
    const user = getUserById(req.auth!.user.id)!;
    if (user.no_password === 1) return void res.status(400).json({ error: 'no_password', message: 'Without it you could not sign in any more. An administrator can give your account a password first.' });
    if (stepUpUntil(req.auth!.sessionId) === null) return void res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
    if (unlinkUser(user.id)) record(req, 'sso.unlinked', 'success', '', user);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req, res) => void res.json({ ...signInOptions(), identity: identityOf(req.auth!.user.id) }));

  /* ── Settings: whoever changes them decides who is an administrator ── */

  const only = [requireAuth, requireRole('SUPER_ADMIN')];
  const answer = () => {
    const s = settingsNow();
    return { ...s, hasSecret: config.mockMode || hasClientSecret(), callback: s.origin ? redirectUri(s) : null, demo: config.mockMode };
  };

  router.get('/settings', only, (_req: Request, res: Response) => void res.json(answer()));

  router.put('/settings', only, (req: Request, res: Response, next: (err: unknown) => void) => {
    if (config.mockMode) return void res.status(403).json({ error: 'demo_mode_restricted', message: 'The demo has one account. Single sign-on works in your own Nexora.' });
    const body = saveSchema.safeParse(req.body ?? {});
    if (!body.success) return void res.status(400).json({ error: 'invalid_request', message: `${body.error.issues.map((i) => i.message).join('; ')}.` });
    const { clientSecret, ...s } = body.data;
    if (stepUpUntil(req.auth!.sessionId) === null) return void res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
    const problem = s.enabled ? ssoProblem(s) : null;
    if (problem) return void res.status(400).json({ error: 'invalid_request', message: problem });
    void (async () => {
      forgetProvider();
      // It is switched on only when the provider can be reached and answers as it should
      if (s.enabled) await discover(s.issuer, true);
      saveSso(s, clientSecret);
      record(req, 'sso.settings', 'success', JSON.stringify({ ...s, clientSecret: clientSecret === undefined ? undefined : 'changed' }), req.auth!.user);
      res.json(answer());
    })().catch((err: unknown) => (err instanceof OidcError ? void res.status(400).json({ error: 'sso_unavailable', message: err.message }) : next(err)));
  });

  return router;
}
