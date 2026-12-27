import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { boardSchema } from '../boards/model';
import { fillFromHistory, getPage, pageSchema, publicPage, renderPage, savePage } from '../boards/status';
import { boardOf, deleteBoard, getBoard, insertBoard, listBoards, shareBoard, tooMany, updateBoard, type StoredBoard } from '../boards/store';
import { templates } from '../boards/templates';
import { boardsOn, createWall, deleteWall, getWall, listWalls, noteSeen, renewToken, updateWall, WALL_COOKIE, wallByCookie, wallByToken, wallSchema, type Wall } from '../boards/walls';
import { config } from '../config';
import type { MetricsProvider } from '../providers/types';
import { audit } from '../security/audit';
import { show, viewOf } from '../security/view';
import { requireAuth, requireAuthOrGuest, requirePermission } from '../security/middleware';
import { can } from '../security/session';
import { hit } from '../security/rateLimit';
import { getUserById } from '../security/users';

/** Parse, or answer 400 with a message people can act on. */
function read<S extends z.ZodType>(schema: S, value: unknown, res: Response): z.output<S> | null {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.slice(0, 5).map((i) => {
    const path = i.path[0] === 'board' || i.path[0] === 'page' ? i.path.slice(1) : i.path;
    // Widgets are counted from one where people see them
    const place = path[0] === 'widgets' && typeof path[1] === 'number' ? [`widget ${path[1] + 1}`, ...path.slice(2)] : path;
    return place.length > 0 ? `${place.map(String).join('.')}: ${i.message}` : i.message;
  });
  res.status(400).json({ error: 'invalid_request', message: [...new Set(problems)].join('; ') });
  return null;
}

const notFound = (res: Response) => void res.status(404).json({ error: 'not_found' });
const refused = (res: Response, message: string) => void res.status(409).json({ error: 'refused', message });
const forbidden = (res: Response) => void res.status(403).json({ error: 'forbidden' });

function record(req: Request, action: string, target: string, details?: string): void {
  const { user } = req.auth!;
  audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result: 'success', details });
}

const mayConfigure = (req: Request) => can(req.auth, 'dashboard.configure');
/** Somebody's own board, or a shared one for those who look after them. */
const mayChange = (req: Request, b: StoredBoard) => (b.shared ? mayConfigure(req) : b.ownerId === req.auth!.user.id);
const maySee = (req: Request, b: StoredBoard) => b.shared || b.ownerId === req.auth!.user.id;

const version = z.number().int().min(0);

/** `/api/boards/*`: dashboards people put together. */
export function createBoardsRouter(provider: MetricsProvider): Router {
  const router = Router();

  /** Hosts and containers to pick from, and how they are. */
  router.get('/places', requireAuthOrGuest('servers.view', 'serverStatus'), (req: Request, res: Response) => {
    const view = viewOf({ signedIn: req.auth !== undefined, cookie: req.headers.cookie }, provider);
    res.json({
      hosts: provider.getServers().filter(view.sees).map((s) => show(s, view)).map((s) => ({
        key: s.agentHostId ?? s.spec.id, id: s.spec.id, name: s.spec.name, online: s.status !== 'offline',
        containers: (s.containers ?? []).map((c) => ({ name: c.name, running: c.running && s.status !== 'offline', image: c.image, ports: c.ports ?? [], health: c.health ?? '', project: c.composeProject ?? '' })),
      })),
    });
  });

  router.use(requireAuth, requirePermission('dashboard.view'));

  const describe = (req: Request, b: StoredBoard) => {
    const owner = b.ownerId ? getUserById(b.ownerId) : null;
    return {
      id: b.id, version: b.version, shared: b.shared, mine: b.ownerId === req.auth!.user.id, owner: owner ? owner.name || owner.username : null,
      canEdit: mayChange(req, b), updatedBy: b.updatedBy, updatedAt: b.updatedAt,
    };
  };
  const full = (req: Request, b: StoredBoard) => ({ ...describe(req, b), board: boardOf(b) });

  router.get('/', (req: Request, res: Response) => {
    res.json({ boards: listBoards(req.auth!.user.id).map((b) => ({ ...describe(req, b), name: b.name, description: b.description, widgets: b.widgets.map(({ type, x, y, w, h }) => ({ type, x, y, w, h })) })) });
  });

  router.get('/templates', (_req: Request, res: Response) => {
    res.json({ templates: templates() });
  });

  /** The board, if this person may see it; otherwise it answers. */
  const board = (req: Request, res: Response): StoredBoard | null => {
    const b = getBoard(req.params.id);
    if (b && maySee(req, b)) return b;
    notFound(res);
    return null;
  };

  router.get('/:id', (req: Request, res: Response) => {
    const b = board(req, res);
    if (b) res.json(full(req, b));
  });

  router.post('/', (req: Request, res: Response) => {
    const body = read(z.object({ board: boardSchema, shared: z.boolean().default(false) }).strict(), req.body, res);
    if (!body) return;
    if (body.shared && !mayConfigure(req)) return forbidden(res);
    const { user } = req.auth!;
    const problem = tooMany(user.id, body.shared);
    if (problem) return refused(res, problem);
    const b = insertBoard({ board: body.board, ownerId: user.id, shared: body.shared, by: user.username });
    record(req, 'dashboard.created', b.name);
    res.status(201).json(full(req, b));
  });

  router.put('/:id', (req: Request, res: Response) => {
    const old = board(req, res);
    if (!old) return;
    if (!mayChange(req, old)) return forbidden(res);
    const body = read(z.object({ board: boardSchema, version }).strict(), req.body, res);
    if (!body) return;
    const b = updateBoard(old.id, body.version, body.board, req.auth!.user.username);
    if (!b) return void res.status(409).json({ error: 'changed', message: `${old.updatedBy} has changed this dashboard since you opened it.` });
    record(req, 'dashboard.updated', b.name);
    res.json(full(req, b));
  });

  router.put('/:id/shared', (req: Request, res: Response) => {
    const old = board(req, res);
    const body = old && read(z.object({ shared: z.boolean() }).strict(), req.body, res);
    if (!old || !body) return;
    if (!mayConfigure(req)) return forbidden(res);
    const { user } = req.auth!;
    const problem = body.shared !== old.shared && tooMany(user.id, body.shared);
    if (problem) return refused(res, problem);
    // Taking back one that nobody owns any more makes it one's own
    if (body.shared !== old.shared) shareBoard(old.id, body.shared, old.ownerId ?? user.id);
    record(req, body.shared ? 'dashboard.shared' : 'dashboard.unshared', old.name);
    const b = getBoard(old.id)!;
    res.json({ id: b.id, shared: b.shared, mine: b.ownerId === user.id });
  });

  router.delete('/:id', (req: Request, res: Response) => {
    const old = board(req, res);
    if (!old) return;
    if (!mayChange(req, old)) return forbidden(res);
    deleteBoard(old.id);
    record(req, 'dashboard.deleted', old.name);
    res.json({ ok: true });
  });

  return router;
}

/* ── Wallboards ─────────────────────────────────────────────────────── */

const COOKIE_DAYS = 400; // as long as browsers keep one

function setWallCookie(res: Response, token: string): void {
  res.cookie(WALL_COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, path: '/', maxAge: COOKIE_DAYS * 86_400_000 });
}

/** `/api/walls/*`: which boards take turns on which screen. */
export function createWallsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requirePermission('dashboard.configure'));

  const missing = (boards: string[]) => boards.some((id) => !getBoard(id)?.shared);
  const NOT_SHARED = 'boards: a screen only shows dashboards that are shared with everyone';

  router.get('/', (_req: Request, res: Response) => {
    res.json({ walls: listWalls() });
  });

  router.post('/', (req: Request, res: Response) => {
    const input = read(wallSchema, req.body, res);
    if (!input) return;
    if (missing(input.boards)) return void res.status(400).json({ error: 'invalid_request', message: NOT_SHARED });
    const made = createWall(input, req.auth!.user.username);
    if (!made) return refused(res, 'There are too many screens. Delete one first.');
    record(req, 'wallboard.created', made.wall.name);
    res.status(201).json(made);
  });

  const wall = (req: Request, res: Response): Wall | null => {
    const w = getWall(req.params.id);
    if (!w) notFound(res);
    return w;
  };

  router.put('/:id', (req: Request, res: Response) => {
    const old = wall(req, res);
    const input = old && read(wallSchema, req.body, res);
    if (!old || !input) return;
    if (missing(input.boards.filter((b) => !old.boards.includes(b)))) return void res.status(400).json({ error: 'invalid_request', message: NOT_SHARED });
    record(req, 'wallboard.updated', input.name);
    res.json({ wall: updateWall(old.id, input) });
  });

  router.post('/:id/token', (req: Request, res: Response) => {
    const old = wall(req, res);
    if (!old) return;
    record(req, 'wallboard.link_renewed', old.name);
    res.json({ token: renewToken(old.id) });
  });

  router.delete('/:id', (req: Request, res: Response) => {
    const old = wall(req, res);
    if (!old) return;
    deleteWall(old.id);
    record(req, 'wallboard.deleted', old.name);
    res.json({ ok: true });
  });

  return router;
}

/** `/api/wall`: what a screen asks for. */
export function createWallRouter(provider: MetricsProvider): Router {
  const router = Router();
  const show = (w: Wall) => ({ name: w.name, seconds: w.seconds, theme: w.theme, boards: boardsOn(w, provider).map(({ id, ...board }) => ({ id, board })) });

  router.post('/session', (req: Request, res: Response) => {
    if (!hit(`wall:${req.ip ?? 'unknown'}`, 20).allowed) return void res.status(429).json({ error: 'too_many_requests' });
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    if (!wallByToken(token)) return void res.status(401).json({ error: 'unauthorized' });
    setWallCookie(res, token);
    res.json({ ok: true });
  });

  router.get('/', (req: Request, res: Response) => {
    const w = wallByCookie(req.headers.cookie);
    if (!w) return void res.status(401).json({ error: 'unauthorized' });
    if (Date.now() - (w.seenAt ?? 0) > 60_000) {
      noteSeen(w.id);
      setWallCookie(res, req.cookies![WALL_COOKIE]);
    }
    res.json(show(w));
  });

  /** How it will look, for somebody who sets it up. */
  router.get('/preview/:id', requireAuth, requirePermission('dashboard.configure'), (req: Request, res: Response) => {
    const w = getWall(req.params.id);
    if (!w) return notFound(res);
    res.json(show(w));
  });

  return router;
}

/* ── Status page ────────────────────────────────────────────────────── */

/** `/api/status`: the public status page, and behind a sign-in what is on it. */
export function createStatusRouter(provider: MetricsProvider): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    const page = publicPage(provider);
    if (!page) return void res.status(404).json({ error: 'not_found' });
    res.setHeader('Cache-Control', 'public, max-age=10');
    res.json(page);
  });

  const manage = [requireAuth, requirePermission('dashboard.configure')];

  router.get('/page', ...manage, (_req: Request, res: Response) => {
    const { version: v, ...page } = getPage();
    res.json({ page, version: v });
  });

  router.put('/page', ...manage, (req: Request, res: Response, next: NextFunction) => {
    const body = read(z.object({ page: pageSchema, version }).strict(), req.body, res);
    if (!body) return;
    const before = getPage();
    const page = savePage(body.page, body.version);
    if (!page) return refused(res, 'Somebody else has changed the status page since you opened it. Reload to see it.');
    record(req, 'status_page.updated', page.title, before.enabled === page.enabled ? undefined : page.enabled ? 'published' : 'taken down');
    const { version: v, ...rest } = page;
    fillFromHistory(provider).then(() => res.json({ page: rest, version: v }), next);
  });

  /** The page as it would look, before it is public. */
  router.post('/preview', ...manage, (req: Request, res: Response) => {
    const page = read(pageSchema, req.body, res);
    if (page) res.json(renderPage(provider, { ...page, version: 0 }));
  });

  return router;
}
