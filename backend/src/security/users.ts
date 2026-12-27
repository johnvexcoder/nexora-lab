import { randomBytes } from 'node:crypto';
import { getDb } from '../db/database';
import type { Role } from './permissions';
import { createPasswordHash, decryptSecret, encryptSecret, generateRecoveryCodes, generateTotpSecret, hashAnswer, hashRecoveryCode, hashPassword, checkAnswer, verifyPassword, verifyTotp } from './crypto';
import { hit } from './rateLimit';
import { getEncryptionKey } from './secrets';
import { releaseBoards } from '../boards/store';
import { audit } from './audit';

export interface UserRow {
  id: string;
  username: string;
  name: string;
  role: Role;
  password_hash: string;
  password_salt: string;
  password_updated_at: number | null;
  two_factor_enabled: number;
  totp_secret: string | null;
  recovery_codes: string | null;
  email: string | null;
  security_questions: string | null;
  email_otp_enabled: number;
  /** 1: signs in through a provider only. */
  no_password: number;
  disabled: number;
  must_change_password: number;
  created_at: number;
  updated_at: number;
  last_login_at: number | null;
}

export interface PublicUser {
  id: string;
  username: string;
  name: string;
  role: Role;
  twoFactorEnabled: boolean;
  email: string | null;
  emailOtpEnabled: boolean;
  disabled: boolean;
  mustChangePassword: boolean;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number | null;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: row.role,
    twoFactorEnabled: row.two_factor_enabled === 1,
    email: row.email,
    emailOtpEnabled: row.email_otp_enabled === 1,
    disabled: row.disabled === 1,
    mustChangePassword: row.must_change_password === 1,
    hasPassword: row.no_password !== 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
  };
}

export function getUserByUsername(username: string): UserRow | null {
  const row = getDb().prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) as UserRow | undefined;
  return row ?? null;
}

export function getUserById(id: string): UserRow | null {
  const row = getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  return row ?? null;
}

export function listUsers(): PublicUser[] {
  const rows = getDb().prepare('SELECT * FROM users ORDER BY created_at ASC').all() as UserRow[];
  return rows.map(toPublicUser);
}

export function countUsers(): number {
  return (getDb().prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
}

/** How many could repair everything. Somebody who is locked out does not count. */
export function activeSuperAdmins(): number {
  return (getDb().prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'SUPER_ADMIN' AND disabled = 0").get() as { c: number }).c;
}

export function createUser(input: {
  username: string;
  name?: string;
  role: Role;
  /** Null: none, and nobody can guess one. */
  password: string | null;
  mustChangePassword?: boolean;
  email?: string;
}): PublicUser {
  const id = randomBytes(16).toString('hex');
  const { hash, salt } = createPasswordHash(input.password ?? randomBytes(32).toString('hex'));
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO users (id, username, name, role, password_hash, password_salt, password_updated_at, two_factor_enabled, totp_secret, recovery_codes, email, email_otp_enabled, disabled, must_change_password, no_password, created_at, updated_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, 0, ?, ?, ?, ?, NULL)`,
    )
    .run(
      id,
      input.username.trim(),
      input.name?.trim() ?? '',
      input.role,
      hash,
      salt,
      now,
      input.email?.trim().toLowerCase() ?? null,
      input.email ? 1 : 0,
      input.mustChangePassword ? 1 : 0,
      input.password === null ? 1 : 0,
      now,
      now,
    );
  const row = getUserById(id)!;
  return toPublicUser(row);
}

export function updateUser(
  id: string,
  patch: {
    name?: string;
    role?: Role;
    disabled?: boolean;
    password?: string;
    mustChangePassword?: boolean;
    email?: string | null;
    /** For somebody whose authenticator app is gone. */
    withoutTwoFactor?: boolean;
  },
): PublicUser | null {
  const user = getUserById(id);
  if (!user) return null;
  const db = getDb();
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) {
    sets.push('name = ?');
    params.push(patch.name.trim());
  }
  if (patch.role !== undefined) {
    sets.push('role = ?');
    params.push(patch.role);
  }
  if (patch.disabled !== undefined) {
    sets.push('disabled = ?');
    params.push(patch.disabled ? 1 : 0);
  }
  if (patch.email !== undefined) {
    const email = patch.email?.trim().toLowerCase() ?? '';
    if (email) {
      sets.push('email = ?, email_otp_enabled = 1');
      params.push(email);
    } else {
      sets.push('email = NULL, email_otp_enabled = 0');
    }
  }
  if (patch.password !== undefined) {
    const { hash, salt } = createPasswordHash(patch.password);
    sets.push('password_hash = ?, password_salt = ?, password_updated_at = ?, no_password = 0');
    params.push(hash, salt, Date.now());
  }
  // A password somebody else has chosen can be a temporary one
  const mustChange = patch.mustChangePassword ?? (patch.password !== undefined ? false : undefined);
  if (mustChange !== undefined) {
    sets.push('must_change_password = ?');
    params.push(mustChange ? 1 : 0);
  }
  if (patch.withoutTwoFactor) sets.push('recovery_codes = NULL, totp_secret = NULL, two_factor_enabled = 0');
  if (sets.length === 0) return toPublicUser(user);
  sets.push('updated_at = ?');
  params.push(Date.now());
  params.push(id);
  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return toPublicUser(getUserById(id)!);
}

export function deleteUser(id: string): boolean {
  const res = getDb().prepare('DELETE FROM users WHERE id = ?').run(id);
  if (res.changes === 0) return false;
  getDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  getDb().prepare('DELETE FROM sso_identities WHERE user_id = ?').run(id);
  releaseBoards(id);
  return true;
}

export function recordLogin(userId: string): void {
  getDb().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), userId);
}

/** The same password, hashed the way it is done now, unless it was changed in the meantime. */
export function strengthenHash(userId: string, password: string, from: string): void {
  const { hash, salt } = createPasswordHash(password);
  getDb().prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ? AND password_hash = ?').run(hash, salt, userId, from);
}

export function isPasswordReuse(userId: string, candidate: string, maxHistory = 1): boolean {
  if (maxHistory <= 0) return false;
  const user = getUserById(userId);
  if (!user) return false;
  return verifyPassword(candidate, user.password_salt, user.password_hash);
}

// ---- 2FA ----

/** Stored encrypted: with it, anybody can make the codes. */
const SEAL = 'sealed:';
const sealTotp = (secret: string, key = getEncryptionKey()) => SEAL + encryptSecret(secret, key);
const openTotp = (stored: string, key = getEncryptionKey()) => (stored.startsWith(SEAL) ? decryptSecret(stored.slice(SEAL.length), key) : stored);

/** The first half: it counts only after a code from the app has shown that it works. */
export function setupTwoFactor(userId: string): { secret: string; recoveryCodes: string[] } {
  const secret = generateTotpSecret();
  const recoveryCodes = generateRecoveryCodes();
  getDb()
    .prepare('UPDATE users SET totp_secret = ?, recovery_codes = ?, two_factor_enabled = 0, updated_at = ? WHERE id = ?')
    .run(sealTotp(secret), JSON.stringify(recoveryCodes.map(hashRecoveryCode)), Date.now(), userId);
  return { secret, recoveryCodes };
}

export function enableTwoFactor(userId: string, code: string): boolean {
  const user = getUserById(userId);
  const secret = user?.totp_secret ? openTotp(user.totp_secret) : null;
  if (!secret || !verifyTotp(secret, code)) return false;
  getDb().prepare('UPDATE users SET two_factor_enabled = 1, updated_at = ? WHERE id = ?').run(Date.now(), userId);
  return true;
}

export function renewRecoveryCodes(userId: string): string[] {
  const codes = generateRecoveryCodes();
  getDb().prepare('UPDATE users SET recovery_codes = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(codes.map(hashRecoveryCode)), Date.now(), userId);
  return codes;
}

export function disableTwoFactor(userId: string): void {
  updateUser(userId, { withoutTwoFactor: true });
}

export const hasTotp = (user: UserRow): boolean => user.two_factor_enabled === 1 && user.totp_secret !== null;

/** Whether a code from the app is right. Each one works once: somebody may have read it over a shoulder. */
export function acceptTotp(userId: string, code: string): boolean {
  const user = getUserById(userId);
  const secret = user && hasTotp(user) ? openTotp(user.totp_secret!) : null;
  return secret !== null && verifyTotp(secret, code) && hit(`totp:${userId}:${code}`, 1, 3 * 60_000).allowed;
}

/** Secrets an earlier version stored as they were; with keys, all of them under the new one. */
export function sealTotpSecrets(rotate?: { from: Buffer; to: Buffer }): number {
  const db = getDb();
  const rows = db.prepare('SELECT id, totp_secret FROM users WHERE totp_secret IS NOT NULL').all() as Array<{ id: string; totp_secret: string }>;
  const todo = rows.filter((r) => rotate || !r.totp_secret.startsWith(SEAL));
  for (const { id, totp_secret } of todo) {
    const secret = openTotp(totp_secret, rotate?.from);
    if (secret === null) throw new Error(`Cannot decrypt the authenticator secret of user ${id}; rotation aborted`);
    db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(sealTotp(secret, rotate?.to), id);
  }
  return todo.length;
}

/** True when the code was right. It is gone afterwards. */
export function consumeRecoveryCode(userId: string, code: string): boolean {
  const user = getUserById(userId);
  if (!user || !hasTotp(user)) return false;
  const hashes = JSON.parse(user.recovery_codes ?? '[]') as string[];
  const hash = hashRecoveryCode(code.trim().toUpperCase());
  if (!hashes.includes(hash)) return false;
  getDb().prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(hashes.filter((h) => h !== hash)), userId);
  audit({ ts: Date.now(), userId, username: user.username, action: 'twofa.recovery_code_used', result: 'success', details: `${hashes.length - 1} left` });
  return true;
}

// ---- Recovery email + security questions ----

export interface StoredSecurityQuestion {
  q: string;
  a: string;
}

export function setRecoveryEmail(userId: string, email: string): void {
  getDb()
    .prepare('UPDATE users SET email = ?, email_otp_enabled = ?, updated_at = ? WHERE id = ?')
    .run(email.trim().toLowerCase(), 1, Date.now(), userId);
}

export function clearRecoveryEmail(userId: string): void {
  getDb()
    .prepare('UPDATE users SET email_otp_enabled = 0, updated_at = ? WHERE id = ?')
    .run(Date.now(), userId);
}

export function getUserEmail(userId: string): string | null {
  const row = getDb().prepare('SELECT email FROM users WHERE id = ?').get(userId) as { email: string | null } | undefined;
  return row?.email ?? null;
}

export function isEmailOtpEnabled(userId: string): boolean {
  const row = getDb().prepare('SELECT email_otp_enabled FROM users WHERE id = ?').get(userId) as { email_otp_enabled: number } | undefined;
  return row?.email_otp_enabled === 1;
}

/** Stores 3 security questions with hashed answers. */
export function setSecurityQuestions(userId: string, questions: Array<{ question: string; answer: string }>): void {
  if (questions.length !== 3) throw new Error('expected 3 questions');
  const stored: StoredSecurityQuestion[] = questions.map((q) => ({
    q: q.question.trim(),
    a: hashAnswer(q.answer),
  }));
  getDb()
    .prepare('UPDATE users SET security_questions = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(stored), Date.now(), userId);
}

export function clearSecurityQuestions(userId: string): void {
  getDb()
    .prepare('UPDATE users SET security_questions = NULL, updated_at = ? WHERE id = ?')
    .run(Date.now(), userId);
}

/** Question prompts only — answers are hashed and never returned. */
export function getSecurityQuestionPrompts(userId: string): string[] {
  const user = getUserById(userId);
  if (!user?.security_questions) return [];
  try {
    const parsed = JSON.parse(user.security_questions) as StoredSecurityQuestion[];
    return parsed.map((q) => q.q);
  } catch {
    return [];
  }
}

/** Verify the 3 supplied answers against the stored hashes. */
export async function verifySecurityQuestions(userId: string, answers: string[]): Promise<boolean> {
  const user = getUserById(userId);
  if (!user?.security_questions) return false;
  let parsed: StoredSecurityQuestion[];
  try {
    parsed = JSON.parse(user.security_questions) as StoredSecurityQuestion[];
  } catch {
    return false;
  }
  if (parsed.length !== 3 || answers.length !== 3) return false;
  // All three, so that the time doesn't tell which one is wrong
  const right: boolean[] = [];
  for (const [i, q] of parsed.entries()) right.push(await checkAnswer(answers[i], q.a));
  return right.every(Boolean);
}

/** Rehash check helper for the CLI/password-rotation path. */
export { hashPassword, verifyPassword };
