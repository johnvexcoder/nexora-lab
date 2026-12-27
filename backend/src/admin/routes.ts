import { Router, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import {
  requireAuth,
  requirePermission,
  requireRole,
  requireAnyPermission,
  requireStepUp,
} from '../security/middleware';
import { getDb } from '../db/database';
import { SECRET_MASK,
  getAllSettings,
  getSetting,
  setSetting,
  getBoolSetting,
  getIntSetting,
  publicFeatureStatus,
  FEATURES,
  getFeaturesMap,
} from '../security/settings';
import { audit, listAudit, auditActions } from '../security/audit';
import { activeSuperAdmins, listUsers, getUserById, createUser, updateUser, deleteUser } from '../security/users';
import { ROLES, type Role } from '../security/permissions';
import { createBackup, listBackups, deleteBackup } from '../services/backups';
import { backupStatus } from '../services/backupScheduler';
import { operatorInfo } from '../operate/hosts';
import { acceptKey } from '../operate/operators';
import { captureSnapshot, listSnapshots, getSnapshot, deleteSnapshot, restoreSnapshot } from '../services/snapshots';
import {
  listIntegrations,
  createIntegration,
  updateIntegration,
  deleteIntegration,
  testIntegration,
  getIntegration,
  INTEGRATION_SECRET_FIELDS,
  secretsToReenter,
  type IntegrationInput,
  type IntegrationKind,
} from '../services/integrations';
import { revokeAllSessions, revokeAllSessionsForUser, stepUpUntil } from '../security/session';
import { refusedPlaces } from '../providers/places';
import { endAccess } from '../security/access';
import { needsSuperAdmin, SETTING_RULES } from '../security/settingRules';
import { sha256, randomBytes } from '../security/crypto';
import { confirmed } from '../auth/signIn';
import { assertSensitiveAllowed } from '../security/rateLimit';
import { passwordStrength } from '../security/passwordPolicy';
import { notifyDispatcher } from '../services/notifyDispatch';
import { config } from '../config';
import { listQuickActions, saveQuickActions } from '../services/quickActions';
import { agentStreams } from '../services/agentStream';
import {
  createEnrollmentToken,
  listEnrollmentTokens,
  revokeEnrollmentToken,
  TOKEN_MAX_USES,
  TOKEN_TTL_MAX_MINUTES,
  TOKEN_TTL_MIN_MINUTES,
} from '../services/agentEnrollment';
import { getAgentCa, mtlsAdvert, CLIENT_CERT_DAYS } from '../security/agentPki';

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

function checkDemoRestriction(_req: Request, res: Response, next: () => void): void {
  if (config.mockMode) {
    res.status(403).json({
      error: 'demo_mode_restricted',
      message: 'Configuration, user, and credential changes are disabled in Demo Mode.',
    });
    return;
  }
  next();
}

export function createAdminRouter(): Router {
  const router = Router();

  // --- Public mode status (used by UI for badges, safe for guests) ---
  router.get('/mode', (_req: Request, res: Response) => {
    res.json({
      readOnly: getBoolSetting('security.readOnly'),
      emergencyLock: getBoolSetting('security.emergencyLock'),
      safeMode: getBoolSetting('security.safeMode'),
      guest: getBoolSetting('access.guest.enabled'),
    });
  });

  // --- Settings ---
  router.get('/settings', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    res.json({ settings: getAllSettings(), writable: Object.keys(SETTING_RULES) });
  });

  router.put('/settings', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!assertSensitiveAllowed(req)) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    const body = req.body?.settings;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    // First all of it is checked, then all of it is stored
    const next: Array<[key: string, value: string]> = [];
    const invalid: string[] = [];
    for (const [key, value] of Object.entries(body)) {
      const rule = Object.hasOwn(SETTING_RULES, key) ? SETTING_RULES[key] : null;
      if (!rule) {
        invalid.push(key);
        continue;
      }
      const read = rule.read(value);
      if (read === null) {
        res.status(400).json({ error: 'invalid_setting', key, message: `${key.split('.').at(-1)!.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())} must be ${rule.what}.` });
        return;
      }
      next.push([key, read]);
    }
    if (next.some(([key, value]) => needsSuperAdmin(key, value, getSetting(key)))) {
      if (user.role !== 'SUPER_ADMIN') {
        res.status(403).json({ error: 'forbidden', message: 'Only a super administrator can change this.' });
        return;
      }
      if (stepUpUntil(req.auth!.sessionId) === null) {
        res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
        return;
      }
    }
    const applied = next.map(([key]) => key);
    // Written down before the log may be switched off
    if (applied.length > 0) audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'settings.updated', target: applied.join(','), result: 'success' });
    // The password stays with the server it was given for
    const host = next.find(([key]) => key === 'security.smtpHost');
    if (host && host[1] !== getSetting(host[0]) && !next.some(([key, value]) => key === 'security.smtpPassword' && value && value !== SECRET_MASK)) setSetting('security.smtpPassword', '');
    for (const [key, value] of next) setSetting(key, value);

    // Guest master switch ↔ feature flag sync.
    if (applied.includes('access.guest.enabled')) {
      setSetting('feature.guest_mode', getBoolSetting('access.guest.enabled'));
    }

    if (applied.length > 0) {
      captureSnapshot('auto: settings change', user.username, `keys: ${applied.join(', ')}`);
      notifyDispatcher.notifySettingsChange(user.username, 'updated settings', `Changed: ${applied.join(', ')}`);
    }
    res.json({ ok: true, applied, invalid });
  });

  // --- Feature flags ---
  router.get('/features', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    res.json({ features: publicFeatureStatus() });
  });

  router.put('/features/:id', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const feature = FEATURES.find((f) => f.id === req.params.id);
    if (!feature) {
      res.status(404).json({ error: 'feature not found' });
      return;
    }
    const enabled = Boolean(req.body?.enabled);
    if (enabled && !feature.supported) {
      res.status(400).json({ error: 'feature unsupported' });
      return;
    }
    setSetting(`feature.${feature.id}`, String(enabled));
    if (feature.id === 'guest_mode') setSetting('access.guest.enabled', String(enabled));
    captureSnapshot('auto: feature flag change', user.username, `feature ${feature.id} → ${enabled}`);
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'feature.updated', target: feature.id, result: 'success', details: `enabled=${enabled}` });
    notifyDispatcher.notifyConfigChange(user.username, `feature "${feature.label}"`, `Set to ${enabled ? 'ENABLED' : 'DISABLED'}`);
    res.json({ ok: true, feature: { id: feature.id, enabled } });
  });

  // --- Users ---
  router.get('/users', requireAuth, requirePermission('users.view'), (_req: Request, res: Response) => {
    res.json({ users: listUsers(), roles: ROLES });
  });

  router.post('/users', requireAuth, checkDemoRestriction, requirePermission('users.manage'), requireStepUp, (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!assertSensitiveAllowed(req)) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const role = String(req.body?.role ?? 'VIEWER') as Role;
    if (!username || !/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
      res.status(400).json({ error: 'invalid_username' });
      return;
    }
    if (!ROLES.includes(role)) {
      res.status(400).json({ error: 'invalid_role' });
      return;
    }
    if (role === 'GUEST') {
      res.status(400).json({ error: 'guest_is_not_a_user_role' });
      return;
    }
    if (role === 'SUPER_ADMIN' && user.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'forbidden', message: 'Only a super administrator can make another one.' });
      return;
    }
    const policyError = passwordStrength(password);
    if (policyError) {
      res.status(400).json({ error: 'weak_password', details: policyError });
      return;
    }
    const email = req.body?.email !== undefined && req.body?.email !== '' ? String(req.body.email).trim() : undefined;
    if (email !== undefined && !isValidEmail(email)) {
      res.status(400).json({ error: 'invalid_email' });
      return;
    }
    try {
      const created = createUser({ username, name: String(req.body?.name ?? ''), role, password, mustChangePassword: Boolean(req.body?.mustChangePassword), email });
      audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'user.created', target: created.username, result: 'success', details: `role=${role}${email ? ', email set' : ''}` });
      notifyDispatcher.notifyConfigChange(user.username, `user "${created.username}"`, `Created with role ${role}`);
      res.json({ user: created });
    } catch (err) {
      res.status(409).json({ error: 'username_taken' });
      void err;
    }
  });

  router.put('/users/:id', requireAuth, checkDemoRestriction, requirePermission('users.manage'), requireStepUp, (req: Request, res: Response) => {
    const actor = req.auth!.user;
    const target = getUserById(req.params.id);
    if (!target) {
      res.status(404).json({ error: 'user not found' });
      return;
    }
    if (target.id === actor.id) {
      res.status(400).json({ error: 'cannot_modify_self' });
      return;
    }
    // Otherwise an administrator could give a super administrator a new password, and sign in as them
    if (actor.role !== 'SUPER_ADMIN' && (target.role === 'SUPER_ADMIN' || req.body?.role === 'SUPER_ADMIN')) {
      res.status(403).json({ error: 'forbidden', message: 'Only a super administrator can change this account.' });
      return;
    }
    const patch: Parameters<typeof updateUser>[1] = {};
    if (req.body?.name !== undefined) patch.name = String(req.body.name);
    if (req.body?.role !== undefined) {
      const role = req.body.role as Role;
      if (!ROLES.includes(role) || role === 'GUEST') {
        res.status(400).json({ error: 'invalid_role' });
        return;
      }
      if (role !== 'SUPER_ADMIN' && target.role === 'SUPER_ADMIN' && target.disabled === 0 && activeSuperAdmins() <= 1) {
        res.status(400).json({ error: 'last_super_admin' });
        return;
      }
      patch.role = role;
    }
    if (req.body?.disabled !== undefined) {
      const disabled = Boolean(req.body.disabled);
      if (disabled && target.role === 'SUPER_ADMIN' && target.disabled === 0 && activeSuperAdmins() <= 1) {
        res.status(400).json({ error: 'last_super_admin' });
        return;
      }
      patch.disabled = disabled;
    }
    if (req.body?.password) {
      const policyError = passwordStrength(String(req.body.password));
      if (policyError) {
        res.status(400).json({ error: 'weak_password', details: policyError });
        return;
      }
      patch.password = String(req.body.password);
      patch.mustChangePassword = true;
    }
    if (req.body?.mustChangePassword !== undefined) patch.mustChangePassword = Boolean(req.body.mustChangePassword);
    if (req.body?.email !== undefined) {
      const email = req.body.email === null ? null : String(req.body.email).trim();
      if (email !== null && !isValidEmail(email)) {
        res.status(400).json({ error: 'invalid_email' });
        return;
      }
      patch.email = email;
    }

    if (req.body?.withoutTwoFactor === true) patch.withoutTwoFactor = true;

    const updated = updateUser(target.id, patch);
    // Whoever knew the old password, or may no longer come in, is out at once
    if (patch.password !== undefined || patch.disabled || patch.withoutTwoFactor) endAccess(target.id);
    audit({ ts: Date.now(), userId: actor.id, username: actor.username, role: actor.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'user.updated', target: target.username, result: 'success', details: Object.keys(patch).join(',') });
    notifyDispatcher.notifySettingsChange(actor.username, `updated user "${target.username}"`, `Changed: ${Object.keys(patch).join(', ')}`);
    res.json({ user: updated });
  });

  router.delete('/users/:id', requireAuth, checkDemoRestriction, requirePermission('users.manage'), requireStepUp, (req: Request, res: Response) => {
    const actor = req.auth!.user;
    const target = getUserById(req.params.id);
    if (!target) {
      res.status(404).json({ error: 'user not found' });
      return;
    }
    if (target.id === actor.id) {
      res.status(400).json({ error: 'cannot_delete_self' });
      return;
    }
    if (target.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'forbidden', message: 'Only a super administrator can delete this account.' });
      return;
    }
    if (target.role === 'SUPER_ADMIN' && target.disabled === 0 && activeSuperAdmins() <= 1) {
      res.status(400).json({ error: 'last_super_admin' });
      return;
    }
    deleteUser(target.id);
    audit({ ts: Date.now(), userId: actor.id, username: actor.username, role: actor.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'user.deleted', target: target.username, result: 'success' });
    res.json({ ok: true });
  });

  // --- Audit log ---
  router.get('/audit', requireAuth, requirePermission('audit.view'), (req: Request, res: Response) => {
    res.json(
      listAudit({
        page: Number.parseInt(String(req.query.page ?? '1'), 10) || 1,
        perPage: Number.parseInt(String(req.query.perPage ?? '50'), 10) || 50,
        search: req.query.search ? String(req.query.search) : undefined,
        action: req.query.action ? String(req.query.action) : undefined,
        result: req.query.result ? String(req.query.result) : undefined,
      }),
    );
  });

  router.get('/audit/actions', requireAuth, requirePermission('audit.view'), (_req: Request, res: Response) => {
    res.json({ actions: auditActions() });
  });

  // --- Security health ---
  router.get('/security-health', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    const db = getDb();
    const sessions = (db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE revoked = 0').get() as { c: number }).c;
    const users = listUsers();
    const admins = users.filter((u) => ['SUPER_ADMIN', 'ADMIN'].includes(u.role));
    const with2fa = users.filter((u) => u.twoFactorEnabled).length;
    const lastBackup = listBackups(1)[0] ?? null;
    res.json({
      users: users.length,
      admins: admins.length,
      sessions,
      twoFactorAdoption: users.length ? Math.round((with2fa / users.length) * 100) : 0,
      passwordPolicy: {
        minLength: getIntSetting('security.passwordPolicyMinLength', 10),
        requireSymbol: getBoolSetting('security.passwordPolicyRequireSymbol'),
      },
      modes: {
        readOnly: getBoolSetting('security.readOnly'),
        safeMode: getBoolSetting('security.safeMode'),
        emergencyLock: getBoolSetting('security.emergencyLock'),
      },
      auditEnabled: getBoolSetting('security.auditEnabled'),
      guestAccess: getBoolSetting('access.guest.enabled'),
      lastBackup: lastBackup ? { createdAt: lastBackup.createdAt, type: lastBackup.type, status: lastBackup.status } : null,
      features: getFeaturesMap(),
    });
  });

  // --- Config snapshots ---
  router.get('/snapshots', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    res.json({ snapshots: listSnapshots() });
  });

  router.post('/snapshots', requireAuth, checkDemoRestriction, requireAnyPermission(['settings.manage', 'recovery.manage']), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const meta = captureSnapshot(String(req.body?.name ?? `manual-${Date.now()}`).slice(0, 120), user.username, req.body?.note ? String(req.body.note) : undefined);
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'snapshot.created', target: meta.name, result: 'success' });
    res.json({ snapshot: meta });
  });

  router.get('/snapshots/:id', requireAuth, requirePermission('settings.view'), (req: Request, res: Response) => {
    const data = getSnapshot(req.params.id);
    if (!data) {
      res.status(404).json({ error: 'snapshot not found' });
      return;
    }
    res.json({ snapshot: data });
  });

  router.post('/snapshots/:id/restore', requireAuth, checkDemoRestriction, requirePermission('recovery.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const result = restoreSnapshot(req.params.id, user.username);
    if (!result.restored) {
      res.status(404).json({ error: 'snapshot not found' });
      return;
    }
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'snapshot.restored', target: req.params.id, result: 'success' });
    res.json({ ok: true, integrationsRestored: result.integrationCount });
  });

  router.delete('/snapshots/:id', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!deleteSnapshot(req.params.id)) {
      res.status(404).json({ error: 'snapshot not found' });
      return;
    }
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'snapshot.deleted', target: req.params.id, result: 'success' });
    res.json({ ok: true });
  });

  // --- Integrations ---
  router.get('/integrations', requireAuth, requirePermission('integrations.view'), (_req: Request, res: Response) => {
    res.json({
      integrations: listIntegrations(),
      kinds: Object.fromEntries(Object.entries(INTEGRATION_SECRET_FIELDS).map(([kind, fields]) => [kind, { secretFields: fields }])),
      featureMap: {
        uptime_kuma_integration: getBoolSetting('feature.uptime_kuma_integration'),
        prometheus_integration: getBoolSetting('feature.prometheus_integration'),
      },
    });
  });

  router.post('/integrations', requireAuth, checkDemoRestriction, requirePermission('integrations.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const kind = String(req.body?.kind ?? '') as IntegrationKind;
    if (!Object.hasOwn(INTEGRATION_SECRET_FIELDS, kind)) {
      res.status(400).json({ error: 'invalid_kind' });
      return;
    }
    const integration = createIntegration({
      name: String(req.body?.name ?? ''),
      kind,
      enabled: Boolean(req.body?.enabled),
      config: req.body?.config && typeof req.body.config === 'object' ? req.body.config : {},
      secrets: req.body?.secrets && typeof req.body.secrets === 'object' ? req.body.secrets : {},
    });
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'integration.created', target: integration.name, result: 'success' });
    notifyDispatcher.notifyConfigChange(user.username, `integration "${integration.name}"`, `Created ${integration.kind} integration`);
    res.json({ integration });
  });

  router.put('/integrations/:id', requireAuth, checkDemoRestriction, requirePermission('integrations.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const existing = getIntegration(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'integration not found' });
      return;
    }
    if (req.body?.kind !== undefined && !Object.hasOwn(INTEGRATION_SECRET_FIELDS, String(req.body.kind))) {
      res.status(400).json({ error: 'invalid_kind' });
      return;
    }
    const patch: Partial<IntegrationInput> = {
      name: req.body?.name !== undefined ? String(req.body.name) : undefined,
      kind: req.body?.kind !== undefined ? (String(req.body.kind) as IntegrationKind) : undefined,
      enabled: req.body?.enabled !== undefined ? Boolean(req.body.enabled) : undefined,
      config: req.body?.config !== undefined && typeof req.body.config === 'object' ? req.body.config : undefined,
      secrets: req.body?.secrets !== undefined && typeof req.body.secrets === 'object' ? req.body.secrets : undefined,
    };
    if (secretsToReenter(req.params.id, patch).length > 0) {
      res.status(400).json({ error: 'secret_needed', message: 'The address has changed. Enter the token for it again, or remove it.' });
      return;
    }
    const integration = updateIntegration(req.params.id, patch);
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'integration.updated', target: integration?.name ?? req.params.id, result: 'success' });
    notifyDispatcher.notifyConfigChange(user.username, `integration "${integration?.name ?? req.params.id}"`, `Updated`);
    res.json({ integration });
  });

  router.delete('/integrations/:id', requireAuth, checkDemoRestriction, requirePermission('integrations.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!deleteIntegration(req.params.id)) {
      res.status(404).json({ error: 'integration not found' });
      return;
    }
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'integration.deleted', target: req.params.id, result: 'success' });
    res.json({ ok: true });
  });

  router.post('/integrations/:id/test', requireAuth, requirePermission('integrations.manage'), async (req: Request, res: Response, next) => {
    try {
    const user = req.auth!.user;
    const result = await testIntegration(req.params.id);
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'integration.test', target: req.params.id, result: result.ok ? 'success' : 'failure', details: result.error });
    if (!result.ok && result.error) {
      res.json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, latencyMs: result.latencyMs });
    } catch (err) { next(err); }
  });

  // --- Backups ---
  router.get('/backups', requireAuth, requirePermission('backups.view'), (_req: Request, res: Response) => {
    res.json({ backups: listBackups(), status: backupStatus() });
  });

  router.post('/backups', requireAuth, checkDemoRestriction, requirePermission('backups.manage'), async (req: Request, res: Response) => {
    const user = req.auth!.user;
    try {
      const backup = await createBackup('manual', req.body?.note ? String(req.body.note) : undefined, user.username);
      audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'backup.created', target: backup.file, result: 'success', details: 'manual' });
      res.json({ backup });
    } catch (err) {
      audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'backup.created', result: 'failure', details: String(err) });
      res.status(500).json({ error: 'backup_failed' });
    }
  });

  router.delete('/backups/:id', requireAuth, checkDemoRestriction, requirePermission('backups.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!deleteBackup(req.params.id)) {
      res.status(404).json({ error: 'backup not found' });
      return;
    }
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'backup.deleted', target: req.params.id, result: 'success' });
    res.json({ ok: true });
  });

  router.post('/backups/:id/restore', requireAuth, checkDemoRestriction, requirePermission('recovery.manage'), (_req: Request, res: Response) => {
    res.status(409).json({ error: 'offline_restore_required', message: 'Stop the backend and restore with dashboardctl as documented in PRODUCTION.md. Live database replacement is unsafe.' });
  });

  // --- Emergency controls ---
  router.post('/lock', requireAuth, checkDemoRestriction, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('recovery.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    setSetting('security.emergencyLock', 'true');
    const revoked = revokeAllSessions(req.auth!.sessionId);
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'emergency_lock.enabled', result: 'success', details: `sessions revoked: ${revoked}` });
    res.json({ ok: true, revoked });
  });

  router.post('/unlock', requireAuth, checkDemoRestriction, requireRole('SUPER_ADMIN'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!confirmed(req, res)) return;
    setSetting('security.emergencyLock', 'false');
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'emergency_lock.disabled', result: 'success' });
    res.json({ ok: true });
  });

  router.post('/safe-mode', requireAuth, checkDemoRestriction, requirePermission('system.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const enabled = Boolean(req.body?.enabled);
    setSetting('security.safeMode', String(enabled));
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'safe_mode.updated', result: 'success', details: `enabled=${enabled}` });
    res.json({ ok: true, enabled });
  });

  // --- Quick Actions (configurable one-click buttons) ---
  router.get('/quick-actions', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    res.json(listQuickActions());
  });

  router.put('/quick-actions', requireAuth, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const result = saveQuickActions(req.body?.actions);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'quick_actions.updated', result: 'success', details: `count=${result.actions.length}` });
    res.json({ ok: true, actions: result.actions });
  });

  // --- Agents ---
  router.get('/agents', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM agents ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    // The key hash stays server-side: nothing in the UI needs it.
    res.json({ agents: rows.map(({ api_key_hash: _hash, ...r }) => ({ ...r, stream: agentStreams.status(String(r.id)), operator: operatorInfo(String(r.id)), claims: refusedPlaces.get(String(r.id)) ?? null })) });
  });

  // Agent PKI facts for the enrollment UI (the CA fingerprint lets an
  // operator check what an agent pinned).
  router.get('/agents/pki', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    const ca = getAgentCa();
    res.json({ caFingerprint: ca.fingerprint, caExpiresAt: ca.expiresAt, clientCertDays: CLIENT_CERT_DAYS, ...mtlsAdvert(), mtlsEnabled: config.agentTls.enabled });
  });

  router.get('/agents/enrollment-tokens', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    res.json({ tokens: listEnrollmentTokens() });
  });

  router.post('/agents/enrollment-tokens', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ttlMinutes = Number(body.ttlMinutes ?? 60);
    const maxUses = Number(body.maxUses ?? 1);
    const label = String(body.label ?? '').trim();
    if (!Number.isInteger(ttlMinutes) || ttlMinutes < TOKEN_TTL_MIN_MINUTES || ttlMinutes > TOKEN_TTL_MAX_MINUTES) {
      res.status(400).json({ error: `ttlMinutes must be an integer from ${TOKEN_TTL_MIN_MINUTES} to ${TOKEN_TTL_MAX_MINUTES}` });
      return;
    }
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > TOKEN_MAX_USES) {
      res.status(400).json({ error: `maxUses must be an integer from 1 to ${TOKEN_MAX_USES}` });
      return;
    }
    if (label.length > 80 || [...label].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
      res.status(400).json({ error: 'label must be at most 80 printable characters' });
      return;
    }
    const { token, row } = createEnrollmentToken({ label, ttlMinutes, maxUses, createdBy: user.username });
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'agent.enrollment_token_created', target: row.id, result: 'success', details: JSON.stringify({ label, ttlMinutes, maxUses }) });
    res.json({ token, ...row, status: 'active' });
  });

  router.delete('/agents/enrollment-tokens/:id', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!revokeEnrollmentToken(String(req.params.id))) {
      res.status(404).json({ error: 'Token not found or already revoked' });
      return;
    }
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'agent.enrollment_token_revoked', target: String(req.params.id), result: 'success' });
    res.json({ ok: true });
  });

  // The host shows another identity than the first time, and somebody has
  // compared the new one with what `nexora-agent operator status` says there.
  router.post('/agents/:id/accept-key', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    if (!acceptKey(String(req.params.id), String(req.body?.fingerprint ?? ''), req.auth!.user)) {
      res.status(409).json({ error: 'wrong_state', message: 'The host shows yet another identity now. Reload and compare again.' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/agents/:id/rotate-certificate', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const db = getDb();
    const agent = db.prepare('SELECT id, host_id, cert_fingerprint FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }
    if (!agent.cert_fingerprint) {
      res.status(409).json({ error: 'agent_has_no_certificate', message: 'This agent authenticates with an API key only. Enroll it, or update it to an agent that requests a certificate.' });
      return;
    }
    db.prepare('UPDATE agents SET rotate_requested_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), agent.id);
    const delivered = agentStreams.requestRotation(String(agent.id));
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'agent.certificate_rotation_requested', target: String(agent.host_id), result: 'success', details: JSON.stringify({ delivered }) });
    res.json({ ok: true, delivered });
  });

  router.put('/agents/:id/require-mtls', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const required = (req.body as Record<string, unknown> | undefined)?.required;
    if (typeof required !== 'boolean') {
      res.status(400).json({ error: 'required must be true or false' });
      return;
    }
    const db = getDb();
    const agent = db.prepare('SELECT id, host_id, cert_fingerprint FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }
    if (required && !agent.cert_fingerprint) {
      res.status(409).json({ error: 'agent_has_no_certificate', message: 'The agent has no client certificate yet, so requiring mTLS would lock it out.' });
      return;
    }
    db.prepare('UPDATE agents SET require_mtls = ?, updated_at = ? WHERE id = ?').run(required ? 1 : 0, Date.now(), agent.id);
    agentStreams.revalidate(String(agent.id));
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: required ? 'agent.mtls_required' : 'agent.mtls_optional', target: String(agent.host_id), result: 'success' });
    res.json({ ok: true, required });
  });

  router.post('/agents', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const body = req.body as Record<string, unknown>;
    const hostId = String(body.hostId ?? '').trim();
    const hostName = String(body.hostName ?? '').trim();

    if (!hostId || !hostName) {
      res.status(400).json({ error: 'hostId and hostName are required' });
      return;
    }

    const db = getDb();
    const existing = db.prepare('SELECT id FROM agents WHERE host_id = ?').get(hostId);
    if (existing) {
      res.status(409).json({ error: 'agent with this hostId already exists' });
      return;
    }

    const plain = `hl_${randomBytes(32)}`;
    const prefix = plain.slice(0, 12);
    const hash = sha256(plain);
    const now = Date.now();
    const id = crypto.randomUUID();

    db.prepare(`
      INSERT INTO agents (id, host_id, host_name, api_key_prefix, api_key_hash, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(id, hostId, hostName, prefix, hash, now, now);

    audit({ ts: now, userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'agent.created', target: hostId, result: 'success', details: JSON.stringify({ hostName }) });
    res.json({ agentId: id, hostId, hostName, apiKey: plain });
  });

  router.delete('/agents/:id', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const db = getDb();
    const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    db.prepare('DELETE FROM agents WHERE id = ?').run(req.params.id);
    agentStreams.revalidate(String(req.params.id));
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'agent.deleted', target: String(agent.host_id), result: 'success' });
    res.json({ ok: true });
  });

  router.post('/agents/:id/rotate-key', requireAuth, checkDemoRestriction, requirePermission('settings.manage'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const db = getDb();
    const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    const plain = `hl_${randomBytes(32)}`;
    const prefix = plain.slice(0, 12);
    const hash = sha256(plain);
    // A certificate obtained with the API key alone falls with the key:
    // otherwise whoever leaked the key would keep access through it. The
    // agent requests a new one with its new key. Enrolled lineages stay.
    const certificateRevoked = Boolean(agent.cert_fingerprint) && agent.cert_origin !== 'enroll';
    db.transaction(() => {
      db.prepare('UPDATE agents SET api_key_prefix = ?, api_key_hash = ?, updated_at = ? WHERE id = ?')
        .run(prefix, hash, Date.now(), req.params.id);
      if (certificateRevoked) {
        db.prepare(
          `UPDATE agents SET cert_fingerprint = '', cert_fingerprint_prev = '', cert_expires_at = NULL, cert_origin = '',
             require_mtls = 0, rotate_requested_at = NULL WHERE id = ?`,
        ).run(req.params.id);
      }
    })();
    agentStreams.revalidate(String(req.params.id));

    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'agent.key_rotated', target: String(agent.host_id), result: 'success', details: JSON.stringify({ certificateRevoked }) });
    res.json({ apiKey: plain, certificateRevoked });
  });

  return router;
}
