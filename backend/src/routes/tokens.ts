import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { SCOPE_IDS, SCOPES, type Scope } from '../api/catalog';
import { openApi } from '../api/openapi';
import { audit } from '../security/audit';
import { requireAuth } from '../security/middleware';
import { can, stepUpUntil } from '../security/session';
import { createToken, deleteToken, listTokens } from '../security/tokens';

const createSchema = z
  .object({
    name: z.string().trim().min(1, 'give it a name').max(60),
    scopes: z.array(z.enum(SCOPE_IDS as [Scope, ...Scope[]])).min(1, 'pick what it may do'),
    /** Null: until somebody deletes it. */
    days: z.number().int().min(1).max(3_650).nullable(),
  })
  .strict()
  .refine((t) => !t.scopes.includes('agent') || t.scopes.includes('read'), 'an AI agent also needs "See the lab"');

/** A scope that would allow nothing in the hands of this person. */
const useless = (req: Request, scope: Scope) => SCOPES[scope].permissions.length > 0 && !SCOPES[scope].permissions.some((p) => can(req.auth, p));

/** `/api/tokens/*`: everybody's own API tokens. Programs can't get here: a token makes no tokens. */
export function createTokensRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', (req: Request, res: Response) => {
    const all = req.query.all === '1' && can(req.auth, 'users.manage');
    res.json({
      tokens: listTokens(all ? undefined : req.auth!.user.id),
      scopes: SCOPE_IDS.map((id) => ({ id, label: SCOPES[id].label, description: SCOPES[id].description, available: !useless(req, id) })),
    });
  });

  const record = (req: Request, action: string, target: string, details: string) => {
    const { user } = req.auth!;
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result: 'success', details });
  };

  router.post('/', (req: Request, res: Response) => {
    const body = createSchema.safeParse(req.body ?? {});
    if (!body.success) return void res.status(400).json({ error: 'invalid_request', message: body.error.issues.map((i) => i.message).join('; ') });
    const beyond = body.data.scopes.filter((s) => useless(req, s));
    if (beyond.length > 0) return void res.status(403).json({ error: 'forbidden', message: `Your role doesn't allow: ${beyond.map((s) => SCOPES[s].label).join(', ')}.` });
    if (stepUpUntil(req.auth!.sessionId) === null) return void res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
    const made = createToken(req.auth!.user.id, body.data);
    if (!made) return void res.status(409).json({ error: 'too_many', message: 'There are too many tokens. Delete some first.' });
    record(req, 'token.created', body.data.name, JSON.stringify({ scopes: body.data.scopes, days: body.data.days }));
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json(made);
  });

  router.delete('/:id', (req: Request, res: Response) => {
    const gone = deleteToken(req.params.id, can(req.auth, 'users.manage') ? undefined : req.auth!.user.id);
    if (!gone) return void res.status(404).json({ error: 'not_found' });
    record(req, 'token.deleted', gone.name, `of ${gone.owner}`);
    res.json({ ok: true });
  });

  return router;
}

/** Describes the program, not the lab, so anybody may read it. */
export function openApiHandler(_req: Request, res: Response): void {
  res.json(openApi('/api'));
}
