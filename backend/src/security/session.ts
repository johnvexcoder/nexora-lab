import type { Request, Response, NextFunction } from 'express';
import type { Scope } from '../api/catalog';
import { getDb } from '../db/database';
import { createSessionToken, sha256 } from './crypto';
import { roleHasPermission, type Permission, type Role } from './permissions';
import { getIntSetting } from './settings';
import { config } from '../config';
import { deviceLabel } from './device';

export const SESSION_COOKIE = 'homelab_session';

export const SESSION_TTL_MINUTES = 60 * 24 * 7; // absolute cap (7 days)
const MAX_SESSIONS_PER_USER = 12;

export interface SessionUser {
  id: string;
  username: string;
  name: string;
  role: Role;
  twoFactorEnabled: boolean;
  disabled: boolean;
  mustChangePassword: boolean;
}

export interface AuthContext {
  user: SessionUser;
  sessionId: string;
  /** Set when a program signed in with an API token (tokens.ts), and what that token allows. */
  token?: { id: string; name: string; scopes: Scope[]; permissions: ReadonlySet<Permission> };
}

/** Whether someone may do something. Everything that asks goes through here, or a token could do more than it says. */
export function can(auth: AuthContext | null | undefined, permission: Permission): boolean {
  if (!auth || !roleHasPermission(auth.user.role, permission)) return false;
  return !auth.token || auth.token.permissions.has(permission);
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
      cookies?: Record<string, string>;
    }
  }
}

export function createSession(userId: string, req: Request): { token: string; expiresAt: number; maxAgeMs: number } {
  const db = getDb();
  const ttlMinutes = Math.max(5, Math.min(getIntSetting('security.sessionTimeoutMinutes', 60), SESSION_TTL_MINUTES));
  const expiresAt = Date.now() + ttlMinutes * 60_000;
  const token = createSessionToken();
  const id = sha256(token);

  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  db.prepare(
    `INSERT INTO sessions (id, token_hash, user_id, ip, user_agent, created_at, last_active_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, id, userId, req.ip ?? '', (req.headers['user-agent'] ?? '').slice(0, 300), Date.now(), Date.now(), expiresAt);

  // Enforce a sane cap per user (revoke oldest).
  const excess = db
    .prepare('SELECT id FROM sessions WHERE user_id = ? AND revoked = 0 ORDER BY last_active_at ASC')
    .all(userId) as Array<{ id: string }>;
  if (excess.length > MAX_SESSIONS_PER_USER) {
    const toRevoke = excess.slice(0, excess.length - MAX_SESSIONS_PER_USER);
    const revoke = db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?');
    for (const s of toRevoke) revoke.run(s.id);
  }

  return { token, expiresAt, maxAgeMs: ttlMinutes * 60_000 };
}

export function setSessionCookie(res: Response, token: string, maxAgeMs: number): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    maxAge: maxAgeMs,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });
}

export function sessionUser(userId: string): SessionUser | null {
  const row = getDb().prepare('SELECT * FROM users WHERE id = ?').get(userId) as
    | (Omit<SessionUser, 'twoFactorEnabled' | 'disabled' | 'mustChangePassword'> & {
        two_factor_enabled: number;
        disabled: number;
        must_change_password: number;
        password_hash: string;
        password_salt: string;
      })
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: row.role,
    twoFactorEnabled: row.two_factor_enabled === 1,
    disabled: row.disabled === 1,
    mustChangePassword: row.must_change_password === 1,
  };
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    try {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function loadSession(req: Request): AuthContext | null {
  const cookies = req.cookies ?? parseCookies(req.headers.cookie);
  // The pages for signing in, out and changing the password
  return req.originalUrl.startsWith('/api/auth/') ? anySession(cookies) : loadSessionByCookies(cookies);
}

/** Load a session directly from a Cookie header (used by the WS upgrade). */
export function loadSessionByCookieHeader(cookieHeader: string | undefined): AuthContext | null {
  return loadSessionByCookies(parseCookies(cookieHeader));
}

/** Null also for somebody who has to choose a new password first: until then they can do nothing else. */
function loadSessionByCookies(cookies: Record<string, string>): AuthContext | null {
  const auth = anySession(cookies);
  return auth?.user.mustChangePassword ? null : auth;
}

function anySession(cookies: Record<string, string>): AuthContext | null {
  const token = cookies[SESSION_COOKIE];
  if (typeof token !== 'string' || token.length < 32) return null;
  const id = sha256(token);
  const row = getDb().prepare('SELECT * FROM sessions WHERE token_hash = ?').get(id) as
    | { id: string; user_id: string; created_at: number; expires_at: number; revoked: number }
    | undefined;
  if (!row) return null;
  // However busy a session is, some day it ends
  const oldest = Date.now() - Math.max(1, getIntSetting('security.absoluteSessionHours', 168)) * 3_600_000;
  if (row.revoked === 1 || row.expires_at < Date.now() || row.created_at < oldest) {
    getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(id);
    return null;
  }
  const user = sessionUser(row.user_id);
  if (!user || user.disabled) return null;

  // Sliding expiry: refresh last_active and expiry when >1/3 of TTL elapsed.
  const ttlMs = getIntSetting('security.sessionTimeoutMinutes', 60) * 60_000;
  const refreshAfter = row.expires_at - ttlMs * (2 / 3);
  if (Date.now() > refreshAfter) {
    const expiresAt = Date.now() + ttlMs;
    getDb()
      .prepare('UPDATE sessions SET last_active_at = ?, expires_at = ? WHERE id = ?')
      .run(Date.now(), expiresAt, row.id);
  }

  return { user, sessionId: row.id };
}

/** How long a session may do delicate things after its user has proven who they are again. */
const STEP_UP_MS = 10 * 60_000;

export function noteStepUp(sessionId: string, now = Date.now()): number {
  getDb().prepare('UPDATE sessions SET step_up_at = ? WHERE id = ?').run(now, sessionId);
  return now + STEP_UP_MS;
}

/** Until when that lasts; null when it has to be done (again). */
export function stepUpUntil(sessionId: string, now = Date.now()): number | null {
  const row = getDb().prepare('SELECT step_up_at FROM sessions WHERE id = ?').get(sessionId) as { step_up_at: number | null } | undefined;
  const until = (row?.step_up_at ?? 0) + STEP_UP_MS;
  return until > now ? until : null;
}

/** Who is signed in, without an answer when nobody is. */
export const loadSessionQuietly = (req: Request): AuthContext | null => (req.auth?.token ? null : loadSession(req));

export function authenticate(_req: Request, res: Response, next: NextFunction): void {
  if (_req.auth?.token) return next();
  const ctx = loadSession(_req);
  if (!ctx) {
    if (anySession(_req.cookies ?? {})) res.status(403).json({ error: 'password_change_required', message: 'Choose a new password first.' });
    else res.status(401).json({ error: 'unauthorized' });
    return;
  }
  _req.auth = ctx;
  next();
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  if (req.auth?.token) return next();
  req.auth = loadSession(req) ?? undefined;
  next();
}

/** Signing a device out also ends its notifications. A session that just runs out does not. */
export function revokeSession(sessionId: string): void {
  getDb().prepare('DELETE FROM push_devices WHERE session_id = ?').run(sessionId);
  getDb().prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(sessionId);
}

/** Revoke a specific session, but only if it belongs to the given user. */
export function revokeSessionByUser(userId: string, sessionId: string): boolean {
  const res = getDb()
    .prepare('UPDATE sessions SET revoked = 1 WHERE id = ? AND user_id = ?')
    .run(sessionId, userId);
  if (res.changes > 0) getDb().prepare('DELETE FROM push_devices WHERE session_id = ?').run(sessionId);
  return res.changes > 0;
}

export function revokeAllSessionsForUser(userId: string, exceptSessionId?: string): number {
  getDb().prepare('DELETE FROM push_devices WHERE user_id = ? AND session_id != ?').run(userId, exceptSessionId ?? '');
  const res = getDb()
    .prepare('UPDATE sessions SET revoked = 1 WHERE user_id = ? AND revoked = 0 AND id != ?')
    .run(userId, exceptSessionId ?? '');
  return res.changes;
}

/** Emergency lock: revoke every session except the requester's. */
export function revokeAllSessions(exceptSessionId?: string): number {
  getDb().prepare('DELETE FROM push_devices WHERE session_id != ?').run(exceptSessionId ?? '');
  const res = getDb()
    .prepare('UPDATE sessions SET revoked = 1 WHERE revoked = 0 AND id != ?')
    .run(exceptSessionId ?? '');
  return res.changes;
}

/** Where else somebody is signed in right now. */
export function listSessionsForUser(userId: string, exceptSessionId?: string) {
  const rows = getDb()
    .prepare('SELECT id, ip, user_agent, created_at, last_active_at, expires_at FROM sessions WHERE user_id = ? AND id != ? AND revoked = 0 AND expires_at > ? ORDER BY last_active_at DESC')
    .all(userId, exceptSessionId ?? '', Date.now()) as Array<{ id: string; ip: string | null; user_agent: string | null; created_at: number; last_active_at: number; expires_at: number }>;
  return rows.map(({ user_agent, ...session }) => ({ ...session, device: deviceLabel(user_agent ?? undefined) }));
}
