import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { alertsChanged } from '../alerts/changes';
import { CHANNEL_KINDS, checkChannel, listChannels, routeSchema, setRoute, SMTP_CHANNEL, type Channel } from '../alerts/channels';
import { lastOutcome, pendingByChannel, sendTest } from '../alerts/deliver';
import { AlertEngine, BASE_URL, recheckRule } from '../alerts/engine';
import {
  acknowledge, addEvent, alertsOf, closeIncident, firingAlerts, getIncident, unacknowledge, type AlertRow, type IncidentRow,
} from '../alerts/incidents';
import { hostsOf, ruleSchema, SEVERITIES, type HostRef, type Rule } from '../alerts/model';
import { createMute, currentOrNext, endMute, isActive, listMutes, muteSchema } from '../alerts/mutes';
import { preview } from '../alerts/preview';
import { summaryOf } from '../ai/insight';
import { timelineOf } from '../alerts/timeline';
import { createRule, deleteRule, getRule, listRules, simulated, updateRule } from '../alerts/store';
import { config } from '../config';
import { getDb } from '../db/database';
import type { MetricsProvider } from '../providers/types';
import { audit } from '../security/audit';
import { requireAuth, requireAuthOrGuest, requirePermission } from '../security/middleware';
import type { Permission } from '../security/permissions';
import { can } from '../security/session';
import { getSetting, setSetting } from '../security/settings';
import { createIntegration, deleteIntegration, secretsToReenter, updateIntegration } from '../services/integrations';


const listSchema = z.object({
  status: z.enum(['active', 'resolved', 'all']).default('all'),
  severity: z.enum(SEVERITIES).optional(),
  host: z.string().max(256).optional(),
  /** Only incidents older than this one. */
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const channelSchema = z
  .object({
    name: z.string().trim().min(1, 'give it a name').max(80),
    kind: z.enum(CHANNEL_KINDS),
    enabled: z.boolean().default(true),
    config: z.record(z.string(), z.unknown()).default({}),
    /** Left out = keep what is stored, empty = remove. */
    secrets: z.record(z.string(), z.string().max(2_000)).default({}),
    route: routeSchema.prefault({}),
  })
  .strict();

const settingsSchema = z
  .object({ baseUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'must be a full address like https://nexora.lan' })]) })
  .strict();

/** Parse, or answer 400 with a message people can act on. */
function read<S extends z.ZodType>(schema: S, value: unknown, res: Response): z.output<S> | null {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  invalid(res, parsed.error.issues.map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message)));
  return null;
}

function invalid(res: Response, problems: string[]): void {
  res.status(400).json({ error: 'invalid_request', message: problems.join('; ') });
}

function notFound(res: Response): void {
  res.status(404).json({ error: 'not_found' });
}

function record(req: Request, action: string, target: string, details?: string): void {
  const user = req.auth!.user;
  audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result: 'success', details });
}

function notInDemo(_req: Request, res: Response, next: NextFunction): void {
  if (!config.mockMode) return next();
  res.status(403).json({ error: 'demo_mode_restricted', message: 'The demo has example channels only. Add your own once Nexora runs with MOCK_MODE=false.' });
}

/** `/api/alerts/*`: incidents, rules, silences and notification channels. */
export function createAlertsRouter(provider: MetricsProvider): Router {
  const router = Router();
  const view = requireAuthOrGuest('notifications.view', 'notifications');
  const member = [requireAuth, requirePermission('notifications.view')];
  const respond = [requireAuth, requirePermission('alerts.respond')];
  const manage = [requireAuth, requirePermission('notifications.manage')];
  const channels = [requireAuth, requirePermission('integrations.manage')];

  /* ── Incidents ──────────────────────────────────────────────────── */

  const describe = (alert: AlertRow, hosts: Map<string, HostRef>, showQuery: boolean) => {
    const condition = getRule(alert.rule_id)?.condition;
    return {
      id: alert.id,
      ruleId: alert.rule_id,
      rule: alert.rule_name,
      host: { key: alert.host, id: hosts.get(alert.host)?.id ?? null, name: alert.host_name },
      resource: alert.resource,
      severity: alert.severity,
      summary: alert.summary,
      value: alert.value,
      startedAt: alert.started_at,
      firedAt: alert.fired_at,
      resolvedAt: alert.resolved_at,
      resolution: alert.resolution,
      // What to show as evidence. The rule may have changed or gone since.
      kind: condition?.kind ?? null,
      metric: condition && 'metric' in condition ? condition.metric : null,
      limit: condition?.kind === 'metric' ? condition.value : null,
      query: condition?.kind === 'log' && showQuery ? condition.query : null,
    };
  };

  const summary = (i: IncidentRow, alerts: AlertRow[], hosts: Map<string, HostRef>) => ({
    id: i.id,
    title: i.title,
    severity: i.severity,
    status: i.status,
    openedAt: i.opened_at,
    resolvedAt: i.resolved_at,
    resolvedBy: i.resolved_by,
    acknowledgedAt: i.acknowledged_at,
    acknowledgedBy: i.acknowledged_by,
    alertCount: alerts.length,
    firingCount: alerts.filter((a) => a.resolved_at === null).length,
    hosts: [...new Map(alerts.filter((a) => a.host !== '').map((a) => [a.host, { key: a.host, id: hosts.get(a.host)?.id ?? null, name: a.host_name }])).values()],
  });

  /** Guests see what is wrong, not who works here. */
  const forGuest = <T extends { resolvedBy: string | null; acknowledgedBy: string | null }>(req: Request, i: T): T =>
    req.auth ? i : { ...i, resolvedBy: i.resolvedBy && 'somebody', acknowledgedBy: i.acknowledgedBy && 'somebody' };

  const hostMap = () => new Map(hostsOf(provider).map((h) => [h.key, h]));

  router.get('/incidents', view, (req: Request, res: Response) => {
    const q = read(listSchema, req.query, res);
    if (!q) return;
    const db = getDb();
    const hosts = hostMap();
    // People know a host by the dashboard's id
    const host = q.host === undefined ? undefined : ([...hosts.values()].find((h) => h.id === q.host)?.key ?? q.host);
    const where = ['i.simulated = ?'];
    const params: Array<string | number> = [simulated()];
    if (q.status !== 'all') where.push(q.status === 'active' ? `i.status <> 'resolved'` : `i.status = 'resolved'`);
    if (q.severity) {
      where.push('i.severity = ?');
      params.push(q.severity);
    }
    if (host !== undefined) {
      where.push('EXISTS (SELECT 1 FROM alerts a WHERE a.incident_id = i.id AND a.host = ?)');
      params.push(host);
    }
    if (q.before) {
      where.push('i.opened_at < (SELECT opened_at FROM incidents WHERE id = ?)');
      params.push(q.before);
    }
    const rows = db.prepare(`SELECT i.* FROM incidents i WHERE ${where.join(' AND ')} ORDER BY i.opened_at DESC, i.id DESC LIMIT ?`).all(...params, q.limit + 1) as IncidentRow[];
    const counts = db.prepare(`SELECT status, COUNT(*) AS n FROM incidents WHERE status <> 'resolved' AND simulated = ? GROUP BY status`).all(simulated()) as Array<{ status: string; n: number }>;
    const count = (status: string) => counts.find((c) => c.status === status)?.n ?? 0;
    res.json({
      incidents: rows.slice(0, q.limit).map((i) => forGuest(req, summary(i, alertsOf(i.id), hosts))),
      more: rows.length > q.limit,
      open: count('open'),
      acknowledged: count('acknowledged'),
      muted: firingAlerts().filter((a) => a.muted === 1).length,
    });
  });

  router.get('/incidents/:id', view, (req: Request, res: Response) => {
    const incident = getIncident(Number(req.params.id));
    if (!incident) return notFound(res);
    const hosts = hostMap();
    const alerts = alertsOf(incident.id);
    const may = (permission: Permission) => can(req.auth, permission);
    const member = Boolean(req.auth);
    // How to fix things here is for the people who do
    const notes = member ? [...new Set(alerts.map((a) => getRule(a.rule_id)?.note).filter((n): n is string => Boolean(n)))] : [];
    res.json({
      ...forGuest(req, summary(incident, alerts, hosts)),
      alerts: alerts.map((a) => describe(a, hosts, may('logs.view'))),
      notes,
      timeline: timelineOf(incident, alerts, hosts, { member, channels: may('integrations.view') }),
      summary: member ? summaryOf(incident.id, { logs: may('logs.view') }) : null,
    });
  });

  const act = (what: string, run: (id: number, by: string) => boolean) => (req: Request, res: Response) => {
    const incident = getIncident(Number(req.params.id));
    if (!incident) return notFound(res);
    if (!run(incident.id, req.auth!.user.username)) {
      res.status(409).json({ error: 'wrong_state', message: 'Somebody was faster: this incident has changed. Reload to see it.' });
      return;
    }
    record(req, `incident.${what}`, incident.title, `#${incident.id}`);
    res.json({ ok: true });
  };
  router.post('/incidents/:id/acknowledge', ...respond, act('acknowledged', acknowledge));
  router.post('/incidents/:id/unacknowledge', ...respond, act('unacknowledged', unacknowledge));
  router.post('/incidents/:id/close', ...respond, act('closed', closeIncident));
  router.post('/incidents/:id/notes', ...respond, (req: Request, res: Response) => {
    const body = read(z.object({ text: z.string().trim().min(1, 'write something').max(4_000) }).strict(), req.body, res);
    if (!body) return;
    const incident = getIncident(Number(req.params.id));
    if (!incident) return notFound(res);
    addEvent(incident.id, 'note', Date.now(), body.text, req.auth!.user.username);
    record(req, 'incident.note', incident.title, `#${incident.id}`);
    res.json({ ok: true });
  });

  /* ── Rules ──────────────────────────────────────────────────────── */

  router.get('/rules', ...member, (req: Request, res: Response) => {
    const showQuery = can(req.auth, 'logs.view');
    const firing = firingAlerts();
    const last = new Map(
      (getDb().prepare('SELECT rule_id, MAX(fired_at) AS at FROM alerts WHERE simulated = ? GROUP BY rule_id').all(simulated()) as Array<{ rule_id: string; at: number }>).map((r) => [r.rule_id, r.at]),
    );
    const redact = (r: Rule): Rule => (r.condition.kind === 'log' && !showQuery ? { ...r, condition: { ...r.condition, query: '' } } : r);
    res.json({
      rules: listRules().map((r) => ({ ...redact(r), firing: firing.filter((a) => a.rule_id === r.id).length, lastFiredAt: last.get(r.id) ?? null })),
      hosts: hostsOf(provider).map((h) => ({ key: h.key, id: h.id, name: h.name, containers: h.containers.map((c) => c.name) })),
    });
  });

  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

  router.post('/rules/preview', ...manage, wrap(async (req, res) => {
    const input = read(ruleSchema, req.body, res);
    // An engine that has always been watching, and never runs
    if (input) res.json(await preview(input, new AlertEngine(provider, 0).world(Date.now())));
  }));

  router.post('/rules', ...manage, (req: Request, res: Response) => {
    const input = read(ruleSchema, req.body, res);
    if (!input) return;
    const rule = createRule(input, req.auth!.user.username);
    if (!rule) return invalid(res, ['there are too many rules, delete some first']);
    record(req, 'alert_rule.created', rule.name);
    recheckRule(rule.id);
    res.status(201).json({ rule });
  });

  router.put('/rules/:id', ...manage, (req: Request, res: Response) => {
    const input = read(ruleSchema, req.body, res);
    if (!input) return;
    const rule = updateRule(req.params.id, input);
    if (!rule) return notFound(res);
    record(req, 'alert_rule.updated', rule.name);
    recheckRule(rule.id);
    res.json({ rule });
  });

  router.delete('/rules/:id', ...manage, (req: Request, res: Response) => {
    const rule = getRule(req.params.id);
    if (!rule) return notFound(res);
    deleteRule(rule.id);
    record(req, 'alert_rule.deleted', rule.name);
    recheckRule(rule.id);
    res.json({ ok: true });
  });

  /* ── Silences and maintenance ───────────────────────────────────── */

  router.get('/mutes', ...member, (_req: Request, res: Response) => {
    const now = Date.now();
    const firing = firingAlerts();
    res.json({
      mutes: listMutes(now).map((m) => ({
        ...m,
        active: isActive(m, now),
        period: currentOrNext(m, now),
        /** Alerts it keeps quiet right now. */
        holding: isActive(m, now) ? firing.filter((a) => (m.rules.length === 0 || m.rules.includes(a.rule_id)) && (m.hosts.length === 0 || m.hosts.includes(a.host))).length : 0,
      })),
    });
  });

  router.post('/mutes', ...respond, (req: Request, res: Response) => {
    const input = read(muteSchema, req.body, res);
    if (!input) return;
    const now = Date.now();
    if (input.endsAt !== null && input.endsAt <= now) return invalid(res, ['endsAt: that is in the past']);
    const mute = createMute(input, req.auth!.user.username, now);
    if (!mute) return invalid(res, ['there are too many of these, delete some first']);
    record(req, `alert_${mute.kind}.created`, mute.name);
    alertsChanged();
    res.status(201).json({ mute });
  });

  router.delete('/mutes/:id', ...respond, (req: Request, res: Response) => {
    const mute = listMutes().find((m) => m.id === req.params.id);
    const outcome = mute ? endMute(mute.id) : null;
    if (!mute || !outcome) return notFound(res);
    record(req, `alert_${mute.kind}.${outcome}`, mute.name);
    alertsChanged();
    res.json({ outcome });
  });

  /* ── Channels ───────────────────────────────────────────────────── */

  router.get('/channels', requireAuth, requirePermission('integrations.view'), (_req: Request, res: Response) => {
    const pending = pendingByChannel();
    res.json({
      channels: listChannels().map((c) => ({ ...c, ...(c.builtIn || config.mockMode ? lastOutcome(c.id) : {}), pending: pending.get(c.id) ?? 0 })),
      baseUrl: getSetting(BASE_URL),
      demo: config.mockMode,
    });
  });

  const channelOr404 = (req: Request, res: Response): Channel | null => {
    const channel = listChannels().find((c) => c.id === req.params.id);
    if (!channel) notFound(res);
    return channel ?? null;
  };

  router.post('/channels', ...channels, notInDemo, (req: Request, res: Response) => {
    const input = read(channelSchema, req.body, res);
    if (!input) return;
    const secrets = Object.fromEntries(Object.entries(input.secrets).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, v.trim()]));
    const checked = checkChannel(input.kind, { config: input.config, secrets });
    if (checked.problems.length > 0) return invalid(res, checked.problems);
    const { id } = createIntegration({ name: input.name, kind: input.kind, enabled: input.enabled, config: checked.config, secrets });
    setRoute(id, input.route);
    record(req, 'alert_channel.created', input.name, input.kind);
    res.status(201).json({ id });
  });

  router.put('/channels/:id', ...channels, notInDemo, (req: Request, res: Response) => {
    const input = read(channelSchema, req.body, res);
    if (!input) return;
    const channel = channelOr404(req, res);
    if (!channel) return;
    if (channel.kind !== input.kind) return invalid(res, ['kind: add a new channel instead']);
    if (channel.id === SMTP_CHANNEL) {
      setRoute(channel.id, input.route, input.enabled);
    } else {
      if (secretsToReenter(channel.id, { config: input.config, secrets: input.secrets }).length > 0) return invalid(res, ['the address has changed, so enter the token or key for it again, or remove it']);
      const secrets = Object.fromEntries(Object.entries(input.secrets).map(([k, v]) => [k, v.trim()]));
      // Judge it as it will be: stored secrets count, removed ones don't
      const kept = channel.secretFields.filter((f) => secrets[f] === undefined).map((f) => [f, f === 'url' ? 'https://stored' : 'stored']);
      const given = Object.entries(secrets).filter(([, v]) => v !== '');
      const checked = checkChannel(input.kind, { config: input.config, secrets: Object.fromEntries([...kept, ...given]) });
      if (checked.problems.length > 0) return invalid(res, checked.problems);
      updateIntegration(channel.id, { name: input.name, enabled: input.enabled, config: checked.config, secrets });
      setRoute(channel.id, input.route);
    }
    record(req, 'alert_channel.updated', input.name, input.kind);
    res.json({ id: channel.id });
  });

  router.delete('/channels/:id', ...channels, notInDemo, (req: Request, res: Response) => {
    const channel = channelOr404(req, res);
    if (!channel) return;
    if (channel.builtIn) return invalid(res, ['this one belongs to the mail server in Settings; switch it off instead']);
    deleteIntegration(channel.id);
    getDb().prepare('DELETE FROM alert_routes WHERE channel_id = ?').run(channel.id);
    record(req, 'alert_channel.deleted', channel.name, channel.kind);
    res.json({ ok: true });
  });

  router.post('/channels/:id/test', ...channels, wrap(async (req, res) => {
    const channel = channelOr404(req, res);
    if (!channel) return;
    const problem = await sendTest(channel);
    record(req, 'alert_channel.tested', channel.name, problem ?? undefined);
    res.json(problem ? { ok: false, error: problem } : { ok: true, simulated: config.mockMode });
  }));

  router.put('/settings', ...channels, notInDemo, (req: Request, res: Response) => {
    const input = read(settingsSchema, req.body, res);
    if (!input) return;
    setSetting(BASE_URL, input.baseUrl.replace(/\/+$/, ''));
    record(req, 'alert_settings.updated', 'baseUrl');
    res.json({ ok: true });
  });

  return router;
}
