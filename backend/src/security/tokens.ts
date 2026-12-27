import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { routeFor, SCOPE_IDS, SCOPES, type Scope } from '../api/catalog';
import { getDb } from '../db/database';
import { audit } from './audit';
import { sha256 } from './crypto';
import type { Permission } from './permissions';
import { hit } from './rateLimit';
import { sessionUser, type AuthContext } from './session';
import { getBoolSetting } from './settings';

/**
 * API tokens. Each belongs to a person and can do what its scopes say, never
 * more than that person may, and only on the routes in api/catalog.ts.
 */

export const TOKEN_PREFIX = 'nxr_';
const MAX_PER_USER = 25;
const PER_MINUTE = 600;
/** Writing down every use would be a write per request. */
const NOTE_USE_MS = 60_000;

interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  hash: string;
  scopes: string;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  last_ip: string | null;
}

const scopesOf = (row: Pick<TokenRow, 'scopes'>) => (JSON.parse(row.scopes) as string[]).filter((s): s is Scope => (SCOPE_IDS as string[]).includes(s));

const show = (row: TokenRow & { username?: string }) => ({
  id: row.id, name: row.name, prefix: row.prefix, scopes: scopesOf(row), owner: row.username ?? '', createdAt: row.created_at,
  expiresAt: row.expires_at, lastUsedAt: row.last_used_at, lastIp: row.last_ip,
});
export type ShownToken = ReturnType<typeof show>;

/** The tokens of one person, or everybody's. */
export function listTokens(userId?: string): ShownToken[] {
  const sql = `SELECT t.*, u.username FROM api_tokens t JOIN users u ON u.id = t.user_id ${userId ? 'WHERE t.user_id = ?' : ''} ORDER BY t.created_at DESC`;
  return (getDb().prepare(sql).all(...(userId ? [userId] : [])) as Array<TokenRow & { username: string }>).map(show);
}

/** The token itself is returned once and only its hash is kept. Null when there are too many. */
export function createToken(userId: string, o: { name: string; scopes: Scope[]; days: number | null }, now = Date.now()): { token: string; id: string } | null {
  const db = getDb();
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?').get(userId) as { n: number };
  if (n >= MAX_PER_USER) return null;
  const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO api_tokens (id, user_id, name, prefix, hash, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, o.name, token.slice(0, TOKEN_PREFIX.length + 5), sha256(token), JSON.stringify([...new Set(o.scopes)]), now, o.days === null ? null : now + o.days * 86_400_000);
  return { token, id };
}

/** Delete a token, if it is this person's; without a person, whoever's it is. */
export function deleteToken(id: string, userId?: string): ShownToken | null {
  const found = listTokens(userId).find((t) => t.id === id);
  if (found) getDb().prepare('DELETE FROM api_tokens WHERE id = ?').run(id);
  return found ?? null;
}

const bearerOf = (header: string | undefined) => /^Bearer +(\S+)$/i.exec(header ?? '')?.[1] ?? null;

/** Who a token speaks for, or null. Nothing gets in with one while Nexora is locked. */
export function authenticateToken(token: string, ip = '', now = Date.now()): AuthContext | null {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 100) return null;
  const row = getDb().prepare('SELECT * FROM api_tokens WHERE hash = ?').get(sha256(token)) as TokenRow | undefined;
  if (!row || (row.expires_at !== null && row.expires_at <= now) || getBoolSetting('security.emergencyLock')) return null;
  const user = sessionUser(row.user_id);
  // With a password somebody else has chosen, a person has to come and pick their own first
  if (!user || user.disabled || user.mustChangePassword) return null;
  if (now - (row.last_used_at ?? 0) > NOTE_USE_MS || row.last_ip !== ip) getDb().prepare('UPDATE api_tokens SET last_used_at = ?, last_ip = ? WHERE id = ?').run(now, ip, row.id);
  const scopes = scopesOf(row);
  return {
    // So that whatever is written down says that it wasn't the person themselves
    user: { ...user, username: `${user.username} (${row.name})` },
    sessionId: `token:${row.id}`,
    token: { id: row.id, name: row.name, scopes, permissions: new Set<Permission>(scopes.flatMap((s) => SCOPES[s].permissions)) },
  };
}

/** For the WebSocket, which has no Express around it. */
export function authenticateHeader(header: string | undefined, ip = ''): AuthContext | null {
  const token = bearerOf(header);
  const auth = token ? authenticateToken(token, ip) : null;
  return auth?.token!.scopes.includes('read') ? auth : null;
}

/**
 * Requests with a token. Runs before everything that looks at cookies: a
 * request that carries both counts as the token only.
 */
export function tokenAuth(req: Request, res: Response, next: NextFunction): void {
  const token = bearerOf(req.headers.authorization);
  // Agents have tokens of their own kind
  if (!token || req.path.startsWith('/agent/')) return next();
  const refuse = (status: number, error: string, message: string) => void res.status(status).json({ error, message });

  const auth = authenticateToken(token, req.ip ?? '');
  if (!auth) {
    const limit = hit(`token-refused:${req.ip ?? 'unknown'}`, 30);
    if (!limit.allowed) res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    res.setHeader('WWW-Authenticate', 'Bearer');
    return refuse(limit.allowed ? 401 : 429, limit.allowed ? 'unauthorized' : 'too_many_requests', limit.allowed ? 'This token is not valid. It may have expired or been deleted.' : 'Too many attempts. Wait a minute.');
  }
  const limit = hit(`token:${auth.token!.id}`, PER_MINUTE);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    return refuse(429, 'too_many_requests', `A token may make ${PER_MINUTE} requests a minute.`);
  }

  const denied = (message: string) => {
    audit({ ts: Date.now(), userId: auth.user.id, username: auth.user.username, role: auth.user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'permission.denied', target: `${req.method} /api${req.path}`, result: 'denied' });
    refuse(403, 'forbidden', message);
  };
  const route = routeFor(req.method, `/api${req.path}`);
  if (!route) return denied('This is not part of the public API. See Settings → API & agents.');
  if (!auth.token!.scopes.includes(route.scope)) return denied(`This token lacks the scope "${route.scope}".`);
  req.auth = auth;
  req.cookies = {};
  next();
}
