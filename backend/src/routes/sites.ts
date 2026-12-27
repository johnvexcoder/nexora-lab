import { Router, type Request, type Response } from 'express';
import { firingAlerts } from '../alerts/incidents';
import { Hosts } from '../operate/hosts';
import type { MetricsProvider } from '../providers/types';
import { audit } from '../security/audit';
import { requireAuth, requireAuthOrGuest, requirePermission } from '../security/middleware';
import { viewOf } from '../security/view';
import { can } from '../security/session';
import { createSite, deleteSite, listSites, siteMap, siteSchema, updateSite } from '../sites/store';

/** `/api/sites/*`: where hosts are, and how each place is doing. */
export function createSitesRouter(provider: MetricsProvider): Router {
  const router = Router();
  const manage = [requireAuth, requirePermission('servers.manage')];

  router.get('/', requireAuthOrGuest('servers.view', 'serverStatus'), (req: Request, res: Response) => {
    const manager = req.auth !== undefined && can(req.auth, 'servers.manage');
    const hosts = new Hosts(provider);
    const view = viewOf({ signedIn: req.auth !== undefined, cookie: req.headers.cookie }, provider);
    const seen = hosts.all().filter((h) => view.sees(h.server));
    const where = siteMap(hosts);
    const firing = view.may('notifications') ? firingAlerts().filter((a) => a.muted === 0) : [];
    const summary = (members: ReturnType<Hosts['all']>[number][]) => {
      const keys = new Set(members.map((h) => h.key));
      const alerts = firing.filter((a) => keys.has(a.host));
      return {
        hosts: members.map((h) => h.id),
        total: members.length,
        offline: members.filter((h) => !h.online).length,
        degraded: members.filter((h) => h.server.status === 'degraded').length,
        alerts: alerts.length,
        worst: (['critical', 'warning', 'info'] as const).find((s) => alerts.some((a) => a.severity === s)) ?? null,
      };
    };
    res.json({
      sites: listSites().map((s) => ({ id: s.id, name: s.name, note: s.note, ...(manager && { own: s.hosts }), ...summary(seen.filter((h) => where.get(h.key)?.id === s.id)) })),
      /** Hosts nobody has put anywhere. */
      elsewhere: summary(seen.filter((h) => !where.has(h.key))),
      /** What can be put somewhere, for who may do that. */
      ...(manager && { places: hosts.all().map((h) => ({ key: h.key, id: h.id, name: h.name, parent: h.server.spec.parentId ?? null })) }),
    });
  });

  const read = (req: Request, res: Response) => {
    const body = siteSchema.safeParse(req.body ?? {});
    if (body.success) return body.data;
    res.status(400).json({ error: 'invalid_request', message: body.error.issues.map((i) => `${i.path.join('.') || 'site'}: ${i.message}`).join('; ') });
    return null;
  };
  const record = (req: Request, action: string, target: string) => {
    const { user } = req.auth!;
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result: 'success' });
  };
  const answer = (res: Response, made: ReturnType<typeof updateSite>, status: number) => {
    if (made === null) return void res.status(404).json({ error: 'not_found' });
    if (typeof made === 'string') return void res.status(409).json({ error: 'refused', message: made });
    res.status(status).json({ site: made });
  };

  router.post('/', ...manage, (req: Request, res: Response) => {
    const body = read(req, res);
    if (!body) return;
    const made = createSite(body);
    if (typeof made !== 'string') record(req, 'site.created', made.name);
    answer(res, made, 201);
  });

  router.put('/:id', ...manage, (req: Request, res: Response) => {
    const body = read(req, res);
    if (!body) return;
    const made = updateSite(req.params.id, body);
    if (made && typeof made !== 'string') record(req, 'site.updated', made.name);
    answer(res, made, 200);
  });

  router.delete('/:id', ...manage, (req: Request, res: Response) => {
    const gone = deleteSite(req.params.id);
    if (!gone) return void res.status(404).json({ error: 'not_found' });
    record(req, 'site.deleted', gone.name);
    res.json({ ok: true });
  });

  return router;
}
