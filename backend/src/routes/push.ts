import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config';
import { deviceSchema, listDevices, pushKey, pushTest, removeDevice, saveDevice } from '../push/devices';
import { audit } from '../security/audit';
import { requireAuth } from '../security/middleware';
import { deviceLabel } from '../security/device';
import { hit } from '../security/rateLimit';

/** `/api/push/*`: everybody's own devices that get notifications. */
export function createPushRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', (req: Request, res: Response) => {
    if (config.mockMode) return void res.json({ key: null, devices: [], demo: true });
    res.json({ key: pushKey(), devices: listDevices(req.auth!.user.id), demo: false });
  });

  router.use((_req, res, next) => {
    if (!config.mockMode) return next();
    res.status(403).json({ error: 'demo_mode_restricted', message: 'The demo sends no notifications. Your own Nexora does.' });
  });

  const record = (req: Request, action: string, target: string) => {
    const { user } = req.auth!;
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result: 'success' });
  };

  router.put('/', (req: Request, res: Response) => {
    const body = deviceSchema.safeParse(req.body ?? {});
    if (!body.success) return void res.status(400).json({ error: 'invalid_request', message: body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    const { user, sessionId } = req.auth!;
    const known = listDevices(user.id).length;
    const device = saveDevice({ userId: user.id, sessionId }, body.data, deviceLabel(req.headers['user-agent']));
    if (listDevices(user.id).length > known) record(req, 'push.device_added', device.label);
    res.json({ device });
  });

  router.delete('/:id', (req: Request, res: Response) => {
    const device = listDevices(req.auth!.user.id).find((d) => d.id === req.params.id);
    if (!device || !removeDevice(req.auth!.user.id, device.id)) return void res.status(404).json({ error: 'not_found' });
    record(req, 'push.device_removed', device.label);
    res.json({ ok: true });
  });

  router.post('/:id/test', (req: Request, res: Response, next: NextFunction) => {
    if (!hit(`push-test:${req.auth!.user.id}`, 10).allowed) return void res.status(429).json({ error: 'too_many_requests', message: 'Wait a minute before the next test.' });
    pushTest(req.auth!.user.id, req.params.id)
      .then((problem) => (problem ? res.status(502).json({ error: 'not_delivered', message: problem }) : res.json({ ok: true })))
      .catch(next);
  });

  return router;
}
