import type { Request, Response, NextFunction } from 'express';
import type { Permission, Role } from './permissions';
import { authenticate, can, optionalAuth, stepUpUntil } from './session';
import { getBoolSetting, getJsonSetting } from './settings';
import { validateCsrf, CSRF_COOKIE, CSRF_HEADER } from './csrf';
import { audit } from './audit';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const WALL_SESSION = '/api/wall/session';

/** Express middleware: requires a valid session. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  authenticate(req, res, next);
}

/** After `requireAuth`: whoever sits there has just proven once more who they are. A program can't. */
export function requireStepUp(req: Request, res: Response, next: NextFunction): void {
  if (req.auth && !req.auth.token && stepUpUntil(req.auth.sessionId) !== null) return next();
  res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
}

/** Express middleware: attaches auth if present (never rejects). */
export function authOptional(req: Request, res: Response, next: NextFunction): void {
  optionalAuth(req, res, next);
}

/** Express middleware factory: require a specific permission. */
export function requirePermission(permission: Permission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    if (!can(req.auth, permission)) {
      audit({
        ts: Date.now(),
        userId: req.auth.user.id,
        username: req.auth.user.username,
        role: req.auth.user.role,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        action: 'permission.denied',
        target: `${req.method} ${req.path}`,
        result: 'denied',
      });
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    next();
  };
}

/** Express middleware factory: require one of several permissions. */
export function requireAnyPermission(permissions: Permission[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    if (!permissions.some((p) => can(req.auth, p))) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    next();
  };
}

/** Express middleware: require exactly one of the given roles. */
export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    if (req.auth.token || !roles.includes(req.auth.user.role)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    next();
  };
}

/** Wallboards read some of the same endpoints without anybody signed in (boards/walls.ts). */
let screenMayRead: (req: Request) => boolean = () => false;

export function allowScreens(check: (req: Request) => boolean): void {
  screenMayRead = check;
}

/**
 * Guest access: allow an unauthenticated request IF guest mode is on AND the
 * guest scope grants the permission. Used on read-only data endpoints.
 */
export function requireAuthOrGuest(_permission: Permission, scopeKey: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    optionalAuth(req, res, () => {
      if (req.auth) {
        if (can(req.auth, _permission)) return next();
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      if (guestScopeIncludes(scopeKey) || screenMayRead(req)) {
        next();
        return;
      }
      res.status(403).json({ error: 'forbidden' });
    });
  };
}

/** Whether anybody may look around without an account. An emergency lock is for them, too. */
export const guestsWelcome = (): boolean => getBoolSetting('access.guest.enabled') && !getBoolSetting('security.emergencyLock');

export function guestScopeIncludes(scopeKey: string): boolean {
  if (!guestsWelcome()) return false;
  const scopes = getJsonSetting<string[]>('access.guest.scopes', []);
  return scopes.includes(scopeKey);
}

/**
 * Global mutation guard. Rejects state-changing requests while any of these
 * protections are active, with a single audit record. Auth endpoints are
 * exempt by design (login/logout/change-password must stay reachable).
 *
 * Read-only and safe mode both leave one escape hatch: a request that turns
 * the active protection OFF (settings PUT setting `security.readOnly=false`,
 * or `POST /api/admin/safe-mode { enabled:false }`). Otherwise a super admin
 * who enabled the mode from the UI could never disable it from the UI.
 * CSRF and the route's own permission checks still apply to that request.
 */
function fullPath(req: Request): string {
  return `${req.baseUrl}${req.path}`;
}

/** Whether a request switches one setting off and changes nothing else. */
function turnsOff(req: Request, key: string): boolean {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') return false;
  const settings = body.settings && typeof body.settings === 'object' ? body.settings : body;
  const value = (settings as Record<string, unknown>)[key];
  return (value === false || value === 'false') && Object.keys(settings).length === 1;
}

export function mutationGuard(req: Request, res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) return next();

  const path = fullPath(req);

  // Login has no CSRF cookie yet by design (SameSite=Lax + rate limiting
  // protect it); logout is harmless. Forgot-password / 2FA challenge helpers
  // also run before a session exists, so they are CSRF-exempt too.
  const csrfExempt =
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/logout') ||
    path.startsWith('/api/auth/recovery') ||
    path.startsWith('/api/auth/2fa/email/send') ||
    // A screen shows the token of its wall and gets a cookie that can only read
    path === WALL_SESSION ||
    path.startsWith('/api/agent/');

  // CSRF double-submit. A browser never sends a token by itself, so requests with one need no further proof.
  if (!req.auth?.token && !csrfExempt && validateCsrf(req.cookies?.[CSRF_COOKIE], req.headers[CSRF_HEADER] as string | undefined) === false) {
    audit({
      ts: Date.now(),
      userId: req.auth?.user.id,
      username: req.auth?.user.username,
      role: req.auth?.user.role,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      action: 'csrf.rejected',
      target: `${req.method} ${path}`,
      result: 'failure',
    });
    res.status(403).json({ error: 'csrf' });
    return;
  }

  const emergencyLock = getBoolSetting('security.emergencyLock');
  const readOnly = getBoolSetting('security.readOnly');
  const safeMode = getBoolSetting('security.safeMode');

  // Emergency lock blocks everything except the (SUPER_ADMIN-protected) unlock
  // path and auth. The requester's role is only known after auth middleware
  // runs, so the unlock route itself enforces SUPER_ADMIN.
  if (emergencyLock && !path.startsWith('/api/admin/unlock') && !path.startsWith('/api/auth/')) {
    audit({
      ts: Date.now(),
      userId: req.auth?.user.id,
      username: req.auth?.user.username,
      role: req.auth?.user.role,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      action: 'mutation.blocked',
      target: `${req.method} ${path}`,
      result: 'denied',
      details: 'emergency lock',
    });
    res.status(423).json({ error: 'emergency_lock' });
    return;
  }

  // Read-only mode blocks everything except login/logout/password changes and
  // the explicit turn-off of read-only mode itself.
  if (readOnly && !isAuthExemptPath(fullPath(req)) && !(req.method === 'PUT' && path === '/api/admin/settings' && turnsOff(req, 'security.readOnly'))) {
    audit({
      ts: Date.now(),
      userId: req.auth?.user.id,
      username: req.auth?.user.username,
      role: req.auth?.user.role,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      action: 'mutation.blocked',
      target: `${req.method} ${fullPath(req)}`,
      result: 'denied',
      details: 'read-only mode',
    });
    res.status(423).json({ error: 'read_only' });
    return;
  }

  // Safe mode: dashboard monitoring stays up, mutations are blocked (except
  // the explicit turn-off of safe mode itself).
  if (safeMode && !isAuthExemptPath(fullPath(req)) && !(fullPath(req) === '/api/admin/safe-mode' && req.body?.enabled === false)) {
    audit({
      ts: Date.now(),
      userId: req.auth?.user.id,
      username: req.auth?.user.username,
      role: req.auth?.user.role,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      action: 'mutation.blocked',
      target: `${req.method} ${fullPath(req)}`,
      result: 'denied',
      details: 'safe mode',
    });
    res.status(423).json({ error: 'safe_mode' });
    return;
  }

  next();
}

/** Paths that must remain writable even in read-only / safe mode. */
function isAuthExemptPath(path: string): boolean {
  return (
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/logout') ||
    path.startsWith('/api/auth/change-password') ||
    path.startsWith('/api/auth/recovery') ||
    path.startsWith('/api/auth/2fa') ||
    path === WALL_SESSION ||
    // Asking changes nothing; suggestions are refused by the tools themselves
    path === '/api/ai/chat' ||
    path.startsWith('/api/admin/unlock')
  );
}
