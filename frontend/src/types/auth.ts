export type Role = 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR' | 'VIEWER' | 'GUEST';

export const ROLES: Role[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER', 'GUEST'];

export type Permission = string;

export interface PublicUser {
  id: string;
  username: string;
  name: string;
  role: Role;
  twoFactorEnabled: boolean;
  /** False for somebody who signs in with a provider only. */
  hasPassword: boolean;
  email: string | null;
  emailOtpEnabled: boolean;
  disabled: boolean;
  mustChangePassword: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number | null;
}

export interface Modes {
  readOnly: boolean;
  emergencyLock: boolean;
  safeMode: boolean;
  guest: boolean;
  mockMode?: boolean;
}

export interface SessionInfo {
  id: string;
  csrf?: string;
}

export interface MeResponse {
  user: PublicUser;
  permissions: Permission[];
  modes: Modes;
  session: SessionInfo;
}

export type TwoFactorMethod = 'totp' | 'email';

/** What the sign-in page offers. */
export interface SignInOptions {
  /** `origin`: the address the provider sends people back to. Empty means here. */
  sso: { name: string; origin: string } | null;
  passwords: 'everybody' | 'super_admins';
  /** Whether somebody without an account may look around. */
  guests: boolean;
  /** What they get to see, by the names on the Access page. */
  guestScopes: string[];
}

export interface StepUpState {
  /** `none`: this account has nothing to confirm with. */
  method: 'totp' | 'password' | 'sso' | 'none';
  until: number | null;
  provider?: string;
}

export interface SsoRule {
  by: 'group' | 'email';
  value: string;
  role: Exclude<Role, 'GUEST'>;
}

export interface SsoConfig {
  enabled: boolean;
  name: string;
  issuer: string;
  clientId: string;
  scopes: string;
  origin: string;
  groupsClaim: string;
  rules: SsoRule[];
  otherwise: 'VIEWER' | 'OPERATOR' | null;
  createUsers: boolean;
  passwords: 'everybody' | 'super_admins';
}

export interface SsoSettingsResponse extends SsoConfig {
  hasSecret: boolean;
  callback: string | null;
  demo: boolean;
}

export interface LoginResponse {
  user: PublicUser;
  permissions: Permission[];
  modes: Modes;
  session?: SessionInfo;
  twoFactorRequired?: boolean;
  twoFactorToken?: string;
  twoFactorMethods?: TwoFactorMethod[];
  username?: string;
}

export interface RecoveryStatus {
  questionsConfigured: boolean;
  email: string | null;
  emailOtpEnabled: boolean;
  smtpConfigured: boolean;
  twoFactorAvailable: boolean;
}

export type SettingsMap = Record<string, string>;

export interface SettingsResponse {
  settings: SettingsMap;
  writable: string[];
}

export interface FeatureStatus {
  id: string;
  label: string;
  description: string;
  group: 'infrastructure' | 'integrations' | 'platform';
  enabled: boolean;
  supported: boolean;
}

export interface BackupMeta {
  id: string;
  type: 'manual' | 'daily' | 'weekly' | 'monthly';
  file: string;
  size: number;
  createdAt: number;
  status: 'ok' | 'failed';
  note: string | null;
}

export interface BackupStatus {
  enabled: boolean;
  hour: number;
  minute: number;
  retention: { daily: number; weekly: number; monthly: number };
  lastRun: string | null;
}

export interface SnapshotMeta {
  id: string;
  name: string;
  note: string | null;
  createdAt: number;
  createdBy: string | null;
}

export type IntegrationKind = string;

export interface AuditEntry {
  ts: number;
  user_id?: string | null;
  username?: string | null;
  role?: string | null;
  ip?: string | null;
  user_agent?: string | null;
  action: string;
  target?: string | null;
  result: 'success' | 'failure' | 'denied';
  details?: string | null;
}

export interface AuditResponse {
  items: AuditEntry[];
  total: number;
}

export interface SecurityHealth {
  users: number;
  admins: number;
  sessions: number;
  twoFactorAdoption: number;
  passwordPolicy: { minLength: number; requireSymbol: boolean };
  modes: Modes;
  auditEnabled: boolean;
  guestAccess: boolean;
  lastBackup: { createdAt: number; type: string; status: string } | null;
  features: Record<string, boolean>;
}

export interface UserSession {
  id: string;
  ip: string | null;
  /** Such as 'Chrome on Android'. */
  device: string;
  created_at: number;
  last_active_at: number;
  expires_at: number;
}
