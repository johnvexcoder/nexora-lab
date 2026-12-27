import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { getDb } from '../db/database';
import type { Role } from '../security/permissions';
import { safeEqual, sha256 } from '../security/crypto';
import { endAccess } from '../security/access';
import { getJsonSetting, getSetting, SECRET_MASK, setSetting } from '../security/settings';
import { activeSuperAdmins, createUser, getUserById, getUserByUsername, updateUser, type UserRow } from '../security/users';
import { authorizationUrl, discover, GOOGLE, OidcError, redeem, secret, type Claims } from './oidc';

/**
 * Single sign-on: which provider, who gets an account, and with what role.
 *
 * An account is found by what identifies somebody at the provider (issuer and
 * subject), never by a name or an email address: those can be changed there,
 * and then somebody would be let into an account that isn't theirs.
 */

const ROLE = z.enum(['VIEWER', 'OPERATOR', 'ADMIN', 'SUPER_ADMIN']);
const ORDER: Role[] = ['VIEWER', 'OPERATOR', 'ADMIN', 'SUPER_ADMIN'];

const ruleSchema = z
  .object({ by: z.enum(['group', 'email']), value: z.string().trim().min(1, 'every rule needs a group or an address').max(200), role: ROLE })
  .strict()
  .refine((r) => r.by === 'group' || /^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(r.value), 'an address looks like name@example.com, or @example.com for everybody there');

export const ssoSchema = z
  .object({
    enabled: z.boolean(),
    /** On the button of the sign-in page. */
    name: z.string().trim().min(1, 'give it a name').max(40),
    issuer: z.string().trim().max(500),
    clientId: z.string().trim().max(300),
    scopes: z.string().trim().max(300).regex(/^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/, 'scopes are words with spaces in between'),
    /** Where the browser finds Nexora. The provider sends people back here. */
    origin: z.string().trim().max(300),
    /** The claim with the groups. */
    groupsClaim: z.string().trim().min(1).max(100),
    rules: z.array(ruleSchema).max(50),
    /** The role of whoever no rule matches; null keeps them out. */
    otherwise: ROLE.exclude(['ADMIN', 'SUPER_ADMIN']).nullable(),
    /** People get an account when they first sign in. */
    createUsers: z.boolean(),
    /** Who can still sign in with a password. Super administrators always can, or nobody could repair this. */
    passwords: z.enum(['everybody', 'super_admins']),
  })
  .strict();
export type SsoSettings = z.infer<typeof ssoSchema>;

const NONE: SsoSettings = { enabled: false, name: 'Single sign-on', issuer: '', clientId: '', scopes: 'openid profile email', origin: '', groupsClaim: 'groups', rules: [], otherwise: null, createUsers: false, passwords: 'everybody' };

export const ssoSettings = (): SsoSettings => ({ ...NONE, ...getJsonSetting<Partial<SsoSettings>>('sso.config', {}) });
export const ssoOn = (): boolean => ssoSettings().enabled;
export const hasClientSecret = (): boolean => getSetting('sso.clientSecret') !== '';
export const redirectUri = (s: SsoSettings): string => `${s.origin}/api/auth/sso/callback`;

/** Google can't make somebody sign in again, so it proves nothing about who sits there now. */
const canAskAgain = (s: SsoSettings) => s.issuer.replace(/\/+$/, '') !== GOOGLE;

/** What is wrong with settings that are about to be used, in words. */
export function ssoProblem(s: SsoSettings): string | null {
  if (!s.issuer) return 'Enter the issuer.';
  if (!s.clientId) return 'Enter the client ID.';
  let origin: URL;
  try {
    origin = new URL(s.origin);
  } catch {
    return 'Enter the address people open Nexora at.';
  }
  if (!['https:', 'http:'].includes(origin.protocol) || origin.origin !== s.origin) return 'The address of Nexora is only its beginning, like https://nexora.example.com.';
  if (!s.scopes.split(' ').includes('openid')) return 'The scopes have to contain openid.';
  if (!canAskAgain(s) && s.createUsers && s.otherwise !== null) return 'Everybody has a Google account, so everybody could sign in. Keep out whoever no rule matches, and add rules for the addresses you want.';
  return null;
}

export function saveSso(s: SsoSettings, clientSecret: string | undefined): void {
  const given = clientSecret !== undefined && clientSecret !== SECRET_MASK;
  // The secret stays with the provider it was given for
  if (!given && ssoSettings().issuer !== s.issuer) setSetting('sso.clientSecret', '');
  setSetting('sso.config', JSON.stringify(s));
  if (given) setSetting('sso.clientSecret', clientSecret);
}

/* ── On the way ─────────────────────────────────────────────────────── */

export type Purpose =
  | { kind: 'sign-in'; to: string }
  /** Connect the account that is signed in here with one at the provider. */
  | { kind: 'link' | 'step-up'; userId: string; sessionId: string };

interface Trip {
  purpose: Purpose;
  nonce: string;
  verifier: string;
  /** A fingerprint of the cookie, so that only the browser that left can come back. */
  browser: string;
  issuer: string;
  startedAt: number;
}

const TRIP_MS = 10 * 60_000;
const MAX_TRIPS = 5_000;
const trips = new Map<string, Trip>();

/** Where to send the browser. `browser` is the value of its cookie. */
export async function leave(purpose: Purpose, browser: string): Promise<string> {
  const s = ssoSettings();
  if (!s.enabled) throw new OidcError('Single sign-on is switched off.');
  const provider = await discover(s.issuer);
  const now = Date.now();
  for (const [key, t] of trips) {
    if (now - t.startedAt < TRIP_MS && trips.size < MAX_TRIPS) break; // Oldest first
    trips.delete(key);
  }
  const trip: Trip = { purpose, nonce: secret(), verifier: secret(), browser: sha256(browser), issuer: provider.issuer, startedAt: now };
  const state = secret();
  trips.set(sha256(state), trip);
  return authorizationUrl(provider, { clientId: s.clientId, redirectUri: redirectUri(s), scopes: s.scopes, state, nonce: trip.nonce, verifier: trip.verifier, again: purpose.kind === 'step-up' });
}

export interface Arrival {
  purpose: Purpose;
  /** Null when the provider or the person said no. */
  claims: Claims | null;
  startedAt: number;
}

/** The provider has sent somebody back. Null when nobody left from here like this. */
export async function arrive(query: Record<string, unknown>, browser: string | undefined): Promise<Arrival | null> {
  const key = typeof query.state === 'string' ? sha256(query.state) : '';
  const trip = trips.get(key);
  if (!trip || !browser || !safeEqual(trip.browser, sha256(browser))) return null;
  // Each code and state works once
  trips.delete(key);
  if (Date.now() - trip.startedAt > TRIP_MS) return null;
  const { purpose, startedAt } = trip;

  const s = ssoSettings();
  if (!s.enabled) return null;
  const provider = await discover(s.issuer);
  if (provider.issuer !== trip.issuer) return null;
  if (query.iss !== undefined ? query.iss !== provider.issuer : provider.sendsIssuer) throw new OidcError('The answer is from another provider than the one that was asked.');
  if (query.error !== undefined || typeof query.code !== 'string') return { purpose, claims: null, startedAt };
  const claims = await redeem(provider, {
    clientId: s.clientId, clientSecret: getSetting('sso.clientSecret'), redirectUri: redirectUri(s), code: query.code, verifier: trip.verifier, nonce: trip.nonce,
    wants: ['preferred_username', ...(s.rules.some((r) => r.by === 'group') ? [s.groupsClaim] : []), ...(s.rules.some((r) => r.by === 'email') ? ['email', 'email_verified'] : [])],
  });
  return { purpose, claims, startedAt };
}

/* ── Accounts ───────────────────────────────────────────────────────── */

interface Identity {
  issuer: string;
  subject: string;
  user_id: string;
  /** 1 when the account was made by signing in, so that the provider decides about its role. */
  managed: number;
  label: string;
  created_at: number;
  last_login_at: number;
}

const find = (c: Claims) => getDb().prepare('SELECT * FROM sso_identities WHERE issuer = ? AND subject = ?').get(c.iss, c.sub) as Identity | undefined;

export function identityOf(userId: string): { label: string; since: number } | null {
  const row = getDb().prepare('SELECT label, created_at FROM sso_identities WHERE user_id = ? ORDER BY created_at DESC').get(userId) as { label: string; created_at: number } | undefined;
  return row ? { label: row.label, since: row.created_at } : null;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** How somebody is called at the provider, for people to recognize. */
const labelOf = (c: Claims): string => (text(c.preferred_username) || text(c.email) || text(c.name) || c.sub).slice(0, 200);

/** The role the rules give, the highest when several match. Null: none of them, and no other way in. */
export function roleFor(c: Claims, s: SsoSettings): Role | null {
  const raw = c[s.groupsClaim];
  const groups = new Set((Array.isArray(raw) ? raw : [raw]).filter((g): g is string => typeof g === 'string'));
  // An address counts only when the provider has made sure of it
  const email = c.email_verified === true ? text(c.email).toLowerCase() : '';
  const matches = s.rules.filter((r) => (r.by === 'group' ? groups.has(r.value) : email !== '' && (r.value.startsWith('@') ? email.slice(email.lastIndexOf('@')) === r.value.toLowerCase() : email === r.value.toLowerCase())));
  const roles = matches.map((r) => ORDER.indexOf(r.role));
  return roles.length > 0 ? ORDER[Math.max(...roles)] : s.otherwise;
}

export type Refusal = 'unknown' | 'no_role' | 'disabled' | 'taken';

/** Who this is in Nexora. Makes the account when that is wanted, and keeps its role up to date. */
export function resolveUser(c: Claims, now = Date.now()): { user: UserRow; created: boolean } | { refused: Refusal } {
  const s = ssoSettings();
  const db = getDb();
  return db.transaction((): { user: UserRow; created: boolean } | { refused: Refusal } => {
    const known = find(c);
    const user = known && getUserById(known.user_id);
    if (known && user) {
      if (user.disabled === 1) return { refused: 'disabled' };
      if (known.managed === 1) {
        const role = roleFor(c, s);
        if (!role) {
          // The provider no longer lets this person in, so what is still open closes
          if (user.role !== 'SUPER_ADMIN' || activeSuperAdmins() > 1) endAccess(user.id);
          return { refused: 'no_role' };
        }
        const last = user.role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN' && activeSuperAdmins() <= 1;
        if (role !== user.role && !last) updateUser(user.id, { role });
      }
      db.prepare('UPDATE sso_identities SET last_login_at = ?, label = ? WHERE issuer = ? AND subject = ?').run(now, labelOf(c), c.iss, c.sub);
      return { user: getUserById(user.id)!, created: false };
    }

    if (!s.createUsers) return { refused: 'unknown' };
    const role = roleFor(c, s);
    if (!role) return { refused: 'no_role' };
    const username = usernameFrom(c);
    // Never into an account that only happens to be called the same
    if (getUserByUsername(username)) return { refused: 'taken' };
    const made = createUser({ username, name: text(c.name).slice(0, 100), role, password: null });
    remember(c, made.id, true, now);
    return { user: getUserById(made.id)!, created: true };
  })();
}

export function usernameFrom(c: Claims): string {
  for (const raw of [text(c.preferred_username), text(c.email), text(c.name)]) {
    const name = raw.split('@')[0].normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 32);
    if (name.length >= 3) return name;
  }
  return `user-${sha256(`${c.iss} ${c.sub}`).slice(0, 8)}`;
}

function remember(c: Claims, userId: string, managed: boolean, now: number): void {
  getDb().prepare('INSERT INTO sso_identities (issuer, subject, user_id, managed, label, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(c.iss, c.sub, userId, managed ? 1 : 0, labelOf(c), now, now);
}

/** Connects an account that exists. False when somebody else here is connected with this one already. */
export function linkUser(c: Claims, userId: string, now = Date.now()): boolean {
  const db = getDb();
  return db.transaction(() => {
    const known = find(c);
    if (known) return known.user_id === userId;
    db.prepare('DELETE FROM sso_identities WHERE user_id = ?').run(userId);
    remember(c, userId, false, now);
    return true;
  })();
}

export const unlinkUser = (userId: string): boolean => getDb().prepare('DELETE FROM sso_identities WHERE user_id = ?').run(userId).changes > 0;

/** Whether this answer shows that the owner of the account has just signed in once more. */
export function provesPresence(c: Claims, userId: string, startedAt: number): boolean {
  const at = c.auth_time;
  // Providers count in seconds, and clocks differ a little
  return find(c)?.user_id === userId && typeof at === 'number' && at * 1000 >= startedAt - 60_000;
}

/* ── Proving once more who one is ───────────────────────────────────── */

/** For an account without a password and authenticator, the provider has to ask again. Null when it can't. */
export function stepUpBySso(userId: string): boolean {
  const s = ssoSettings();
  return s.enabled && canAskAgain(s) && identityOf(userId) !== null;
}

/** The cookie that ties a browser to the trips it started. */
export const newBrowser = (): string => randomBytes(24).toString('base64url');
