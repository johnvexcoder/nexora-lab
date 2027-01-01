import { SMTP_TLS } from './smtp';

/**
 * Which settings can be changed on the Settings page, and what each may be.
 * Everything else (modes, features, single sign-on, the copilot) has an address
 * of its own with checks of its own.
 */
interface Rule {
  /** What is stored for this value, or null when it makes no sense. */
  read: (value: unknown) => string | null;
  /** What it has to be, to finish "… must be". */
  what: string;
}

const yesNo: Rule = { what: 'on or off', read: (v) => (v === true || v === 'true' ? 'true' : v === false || v === 'false' ? 'false' : null) };

const whole = (min: number, max: number): Rule => ({
  what: `a whole number from ${min} to ${max}`,
  read: (v) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d{1,9}\s*$/.test(v) ? Number(v) : NaN;
    return Number.isInteger(n) && n >= min && n <= max ? String(n) : null;
  },
});

const text = (max: number): Rule => ({
  what: `one line of at most ${max} characters`,
  // eslint-disable-next-line no-control-regex
  read: (v) => (typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : null),
});

const oneOf = (...options: string[]): Rule => ({ what: `one of ${options.join(', ')}`, read: (v) => (typeof v === 'string' && options.includes(v) ? v : null) });

const names = (max: number): Rule => ({
  what: `a list of at most ${max} names`,
  read: (v) => {
    let list = v;
    if (typeof v === 'string') {
      try {
        list = JSON.parse(v);
      } catch {
        return null;
      }
    }
    return Array.isArray(list) && list.length <= max && list.every((x) => typeof x === 'string' && /^[\w.:-]{1,64}$/.test(x)) ? JSON.stringify(list) : null;
  },
});

export const SETTING_RULES: Record<string, Rule> = {
  'security.readOnly': yesNo,
  'security.sessionTimeoutMinutes': whole(5, 43_200),
  'security.absoluteSessionHours': whole(1, 8_760),
  'security.maxLoginAttempts': whole(2, 20),
  'security.lockoutMinutes': whole(1, 1_440),
  'security.loginRateLimitPerMinute': whole(5, 100),
  'security.passwordPolicyMinLength': whole(8, 128),
  'security.passwordPolicyRequireSymbol': yesNo,
  'security.twoFactorEnabled': yesNo,
  'security.auditEnabled': yesNo,
  'security.auditDays': whole(7, 3_650),
  'security.smtpHost': text(255),
  'security.smtpPort': whole(1, 65_535),
  'security.smtpSecure': yesNo,
  'security.smtpTls': oneOf(...SMTP_TLS),
  'security.smtpUser': text(255),
  'security.smtpPassword': text(1_000),
  'security.smtpFrom': text(255),
  'security.smtpTo': text(1_000),
  'access.guest.enabled': yesNo,
  'access.guest.scopes': names(40),
  'system.tags': names(100),
  'backup.enabled': yesNo,
  'backup.retentionDaily': whole(1, 365),
  'backup.retentionWeekly': whole(1, 520),
  'backup.retentionMonthly': whole(1, 240),
  'backup.hour': whole(0, 23),
  'backup.minute': whole(0, 59),
  'terminal.record': yesNo,
  'terminal.recordingDays': whole(1, 3_650),
  'terminal.idleMinutes': whole(1, 720),
  'updates.autoCheck': yesNo,
};

/** Switching one of these off makes Nexora less safe for everybody. */
const SAFEGUARDS = new Set(['security.auditEnabled', 'security.twoFactorEnabled']);

/**
 * Whether only a super administrator may do this, after saying once more who
 * they are. The mail server is one of them because codes for a forgotten
 * password go through it: whoever chooses it can read them.
 */
export function needsSuperAdmin(key: string, next: string, now: string): boolean {
  if (key === 'security.smtpPassword') return next !== '' && next !== now;
  if (key.startsWith('security.smtp')) return next !== now;
  return SAFEGUARDS.has(key) && next !== 'true' && now === 'true';
}

/** Who gets in, how, and what is written down is not turned back by going back to older settings. */
export const keptOnRestore = (key: string): boolean =>
  key.startsWith('sso.') || key.startsWith('push.') || key.startsWith('copies.') || key === 'heartbeat.url' || key.startsWith('security.smtp') || key === 'security.emergencyLock' || SAFEGUARDS.has(key);
