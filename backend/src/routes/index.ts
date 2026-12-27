import { Router, type Request, type Response } from 'express';
import type { MetricsProvider } from '../providers/types';
import { MockNotificationsProvider } from '../providers/mockNotificationsProvider';
import { isHistoryRange } from '../metrics/grid';
import { fleetHistory, hostHistory } from '../metrics/history';
import { victoriaEnabled, victoriaStatus } from '../metrics/victoria';
import type { ServerRuntime } from '../types';
import { config } from '../config';
import { NETWORK_NODE_ICONS } from '../mock-data/network';
import { requireAuth, requirePermission, requireAuthOrGuest } from '../security/middleware';
import { featureEnabled, applySensorFlags } from '../security/features';
import { audit } from '../security/audit';
import { hit } from '../security/rateLimit';
import { can } from '../security/session';
import { mayMeasure, show, showNetwork, viewOf, type Figure, type View } from '../security/view';
import { METRIC_KEYS } from '../metrics/catalog';
import { z } from 'zod';
import { listQuickActions } from '../services/quickActions';
import { listUsers, getUserByUsername } from '../security/users';
import { notifyDispatcher } from '../services/notifyDispatch';
import { activeAlertCount } from '../alerts/engine';
import crypto from 'node:crypto';

export interface ApiContext {
  metrics: MetricsProvider;
  notifications: MockNotificationsProvider;
}

const NOTES_PER_HOUR = 10;

const noteSchema = z.object({
  type: z.enum(['note', 'issue']).default('note'),
  title: z.string().trim().max(120, 'The title can have 120 characters.').default(''),
  content: z.string().trim().min(1, 'Write something first.').max(4_000, 'That is too long. 4,000 characters is the most.'),
  severity: z.enum(['info', 'warning', 'critical']).default('info'),
  to: z.array(z.string().max(64)).max(50, 'Up to 50 people at once.').default([]).transform((v) => [...new Set(v)]),
});

export function createRouter(ctx: ApiContext): Router {
  const router = Router();
  const { metrics, notifications } = ctx;
  const viewFor = (req: Request): View => viewOf({ signedIn: req.auth !== undefined, cookie: req.headers.cookie }, metrics);
  const present = (server: ServerRuntime, view: View): ServerRuntime => show({ ...server, sensors: applySensorFlags(server.sensors) }, view);
  /** The host in the address, unless it isn't there for whoever asks. */
  const serverFor = (req: Request, view: View): ServerRuntime | undefined => {
    const server = metrics.getServer(req.params.id);
    return server && view.sees(server) ? server : undefined;
  };

  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      mockMode: config.mockMode,
      demoCredentials: config.demoResetAdmin && config.mockMode,
      timestamp: Date.now(),
    });
  });

  router.get('/diagnostics', requireAuth, requirePermission('settings.view'), (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      mockMode: config.mockMode,
      provider: metrics.getSourceName?.() ?? (config.mockMode ? 'mock' : 'proxmox'),
      lastPollError: metrics.getLastPollError?.() ?? null,
      diagnostics: metrics.getDiagnostics?.() ?? null,
      bootStats: metrics.getBootStats(),
      metricsStore: victoriaEnabled() ? { kind: 'victoriametrics', ...victoriaStatus() } : { kind: 'local' },
      timestamp: Date.now(),
    });
  });

  router.get('/servers', requireAuthOrGuest('servers.view', 'serverStatus'), (req: Request, res: Response) => {
    const view = viewFor(req);
    res.json(metrics.getServers().filter(view.sees).map((s) => present(s, view)));
  });

  router.get('/clusters', requireAuthOrGuest('servers.view', 'serverStatus'), (req: Request, res: Response) => {
    const view = viewFor(req);
    const seen = new Set(metrics.getServers().filter(view.sees).map((s) => s.spec.id));
    res.json({ clusters: metrics.getClusters().map((c) => ({ ...c, serverIds: c.serverIds.filter((id) => seen.has(id)) })) });
  });

  router.get('/servers/:id', requireAuthOrGuest('servers.view', 'serverStatus'), (req: Request, res: Response) => {
    const view = viewFor(req);
    const server = serverFor(req, view);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    return res.json(present(server, view));
  });

  router.get('/servers/:id/history', requireAuthOrGuest('servers.view', 'serverStatus'), async (req: Request, res: Response, next) => {
    const range = req.query.range ?? '1h';
    if (!isHistoryRange(range)) return res.status(400).json({ error: 'Invalid range' });
    const view = viewFor(req);
    const server = serverFor(req, view);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    try {
      // History is stored under the canonical id, not the alias in the URL
      const { points, stepMs } = await hostHistory(server.spec.id, range);
      const hidden = METRIC_KEYS.filter((m) => !mayMeasure(view, m));
      return res.json({ serverId: req.params.id, range, stepMs, points: hidden.length === 0 ? points : points.map((p) => ({ ...p, ...Object.fromEntries(hidden.map((m) => [m, null])) })) });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/health/global', requireAuthOrGuest('dashboard.view', 'cpu'), (req: Request, res: Response) => {
    const view = viewFor(req);
    const health = metrics.getGlobalHealth();
    res.json({ ...health, activeAlerts: view.may('notifications') ? activeAlertCount() : 0, avgRam: view.may('ram') ? health.avgRam : 0 });
  });

  router.get('/stats', requireAuthOrGuest('dashboard.view', 'cpu'), (req: Request, res: Response) => {
    const view = viewFor(req);
    const about: Record<string, Figure> = { cpu: 'cpu', ram: 'ram', uptime: 'uptime', containers: 'containers', temp: 'temp', storage: 'storage' };
    res.json(metrics.getQuickStats().filter((s) => about[s.id] === undefined || view.may(about[s.id])));
  });

  router.get('/stats/history', requireAuthOrGuest('dashboard.view', 'cpu'), async (req: Request, res: Response, next) => {
    const range = req.query.range ?? '15m';
    if (!isHistoryRange(range)) return res.status(400).json({ error: 'Invalid range' });
    try {
      const servers = metrics.getServers();
      const containers = servers.reduce((total, s) => total + s.spec.profile.containers, 0);
      const view = viewFor(req);
      const points = await fleetHistory(servers.map((s) => s.spec.id), containers, range);
      return res.json({ range, points: points.map((p) => ({ ...p, mem: view.may('ram') ? p.mem : 0, containers: view.may('containers') ? p.containers : 0 })) });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/network', requireAuthOrGuest('dashboard.view', 'ipAddresses'), (req: Request, res: Response) => {
    if (!featureEnabled('infrastructure_map')) {
      res.status(403).json({ error: 'feature_disabled' });
      return;
    }
    const { nodes, links } = showNetwork(metrics.getNetwork(), viewFor(req), metrics.getServers());
    res.json({ nodes, links, icons: NETWORK_NODE_ICONS });
  });

  router.get('/notifications', requireAuthOrGuest('notifications.view', 'notifications'), (req: Request, res: Response) => {
    const limit = Math.min(100, Number.parseInt(req.query.limit as string, 10) || 30);
    const offset = Number.parseInt(req.query.offset as string, 10) || 0;
    res.json(notifications.list(limit, offset));
  });

  router.get('/notifications/unread-count', requireAuthOrGuest('notifications.view', 'notifications'), (_req: Request, res: Response) => {
    res.json({ count: notifications.unreadCount() });
  });

  router.post('/notifications/read', requireAuth, requirePermission('notifications.view'), (req: Request, res: Response) => {
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
    notifications.markRead(ids);
    res.json({ ok: true, count: ids.length });
  });

  router.post('/notifications/read-all', requireAuth, requirePermission('notifications.view'), (_req: Request, res: Response) => {
    notifications.markAllRead();
    res.json({ ok: true });
  });

  /** Global search: servers, notifications, quick actions. */
  router.get('/search', requireAuthOrGuest('dashboard.view', 'serverStatus'), (req: Request, res: Response) => {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    if (!q) return res.json({ servers: [], notifications: [], actions: [] });

    const view = viewFor(req);
    const serverHits = metrics
      .getServers()
      .filter(view.sees)
      .map((s) => show(s, view))
      .filter(
        (s) =>
          s.spec.name.toLowerCase().includes(q) ||
          s.spec.os.toLowerCase().includes(q) ||
          s.spec.description.toLowerCase().includes(q) ||
          s.spec.ip.includes(q),
      )
      .map((s) => ({
        type: 'server' as const,
        id: s.spec.id,
        title: s.spec.name,
        subtitle: [s.spec.os, s.spec.ip].filter(Boolean).join(' · '),
        logo: s.spec.logo,
        route: `/servers/${s.spec.id}`,
      }));

    const mayReadNotices = req.auth ? can(req.auth, 'notifications.view') : view.may('notifications');
    const notificationHits = (mayReadNotices ? notifications.list(50) : [])
      .filter((n) => n.title.toLowerCase().includes(q) || n.message.toLowerCase().includes(q))
      .slice(0, 5)
      .map((n) => ({
        type: 'notification' as const,
        id: n.id,
        title: n.title,
        subtitle: n.message,
        logo: '',
        route: `/alerts`,
      }));

    // They hold addresses inside the homelab
    const actions = (req.auth ? listQuickActions() : [])
      .filter((a) => a.enabled)
      .filter(
        (a) => a.label.toLowerCase().includes(q) || a.keywords.toLowerCase().includes(q),
      )
      .map((a) => ({ type: 'action' as const, id: a.id, title: a.label, subtitle: a.kind, logo: '', route: a.href ?? '' }));

    res.json({ servers: serverHits, notifications: notificationHits, actions });
  });

  router.get('/quick-actions', requireAuth, (_req: Request, res: Response) => {
    res.json(listQuickActions().filter((a) => a.enabled));
  });

  router.get('/docker/containers', requireAuthOrGuest('servers.view', 'containers'), (_req: Request, res: Response) => {
    const containers = metrics.getDockerContainers?.() ?? [];
    res.json({ containers });
  });

  router.get('/docker/hosts', requireAuthOrGuest('servers.view', 'containers'), (req: Request, res: Response) => {
    const profiles = metrics.getDockerHostProfiles?.() ?? [];
    const addresses = viewFor(req).may('ipAddresses');
    res.json({ profiles: addresses ? profiles : profiles.map((p) => ({ ...p, hostIp: '' })) });
  });

  router.get('/users/recipients', requireAuth, requirePermission('dashboard.view'), (_req: Request, res: Response) => {
    const users = listUsers().map((u) => ({
      id: u.id,
      username: u.username,
      name: u.name,
    }));
    res.json({ users });
  });

  /** A note or an issue somebody writes to others. */
  router.post('/notifications/dispatch-note', requireAuth, requirePermission('dashboard.view'), (req: Request, res: Response) => {
    const user = req.auth!.user;
    const parsed = noteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_note', message: parsed.error.issues[0].message });
      return;
    }
    const { type, title, content, to } = parsed.data;
    const severity = type === 'issue' ? parsed.data.severity : 'info';
    const everybody = to.includes('All');
    if ((everybody || severity === 'critical') && !can(req.auth, 'alerts.respond')) {
      res.status(403).json({ error: 'forbidden', message: 'Your role can write to single people, but not to everybody or as critical.' });
      return;
    }
    const limit = hit(`note:${user.id}`, NOTES_PER_HOUR, 3_600_000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'too_many_requests', message: `You can send ${NOTES_PER_HOUR} notes an hour.` });
      return;
    }

    const people = everybody ? listUsers().filter((u) => u.id !== user.id) : to.flatMap((name) => getUserByUsername(name) ?? []);
    const from = user.name || user.username;
    const displayTitle = type === 'issue' ? (title ? `Issue: ${title}` : 'Issue') : 'Note';
    const message = [
      `From: ${from}`,
      `To: ${everybody ? 'everybody' : people.map((u) => u.username).join(', ') || 'nobody in particular'}`,
      ...(type === 'issue' ? [`How bad: ${{ critical: 'critical', warning: 'major', info: 'minor' }[severity]}`] : []),
      '',
      content,
    ].join('\n');
    notifications.ingest({ id: `ntf-${type}-${crypto.randomUUID()}`, title: displayTitle, message, severity, timestamp: Date.now(), read: false });
    notifyDispatcher.notifyCustomNoteOrIssue(displayTitle, message, severity, people.flatMap((u) => u.email || []));
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action: 'note.sent', target: everybody ? 'everybody' : people.map((u) => u.username).join(','), result: 'success' });
    res.json({ ok: true });
  });

  return router;
}
