import { Router, type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import { config } from '../config';
import { actionsIn, bookSchema, type Book, type Step } from '../operate/book';
import { ACTION_IDS, actionOf, aim, allows, effectOf, obstacleTo, type ActionId } from '../operate/catalog';
import { operateChanged } from '../operate/changes';
import * as demo from '../operate/demo';
import { CAPABILITIES, containersOf, Hosts, obstacle, type OperateHost } from '../operate/hosts';
import { getOperation, halted, listOperations, outputOf, Refused, runningOperations, startOperation, type Actor, type OperationRow } from '../operate/operations';
import { look } from '../operate/operators';
import { cannotEnable, createBook, deleteBook, getBook, listBooks, setEnabled, updateBook, type Runbook } from '../operate/runbooks';
import {
  approveRun, cancelRun, getRun, listRuns, missingInput, nextRun, planRun, stagesOf, startRun, stepLabel, withDefaults, type Run,
} from '../operate/runs';
import { getTerminal, issueTicket, listTerminals, recordingFile, sizeSchema, terminalObstacle } from '../operate/terminal';
import { SEVERITIES, updatesOf } from '../operate/updates';
import type { MetricsProvider } from '../providers/types';
import { audit } from '../security/audit';
import { requireAuth, requirePermission } from '../security/middleware';
import { roleHasPermission } from '../security/permissions';
import { stepUpUntil } from '../security/session';

const hostKey = z.string().min(1).max(256);
const actionSchema = z
  .object({ host: hostKey, action: z.enum(ACTION_IDS as [ActionId, ...ActionId[]]), args: z.record(z.string().max(32), z.unknown()).default({}) })
  .strict();
const pageSchema = z.object({ before: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const inputsSchema = z.record(z.string().max(32), z.string().max(300)).default({});
const startSchema = z.object({ hosts: z.array(hostKey).max(200).default([]), inputs: inputsSchema }).strict();
const terminalSchema = z.object({ host: hostKey, container: z.string().max(128).default('') }).extend(sizeSchema.shape).strict();
const rolloutSchema = z
  .object({
    /** Groups of hosts; the next one begins when all went well with the one before. */
    stages: z.array(z.array(hostKey).min(1).max(100)).min(1, 'pick at least one host').max(10),
    security: z.boolean().default(false),
    restart: z.boolean().default(false),
    /** Watch each group for this many minutes before going on. */
    watch: z.number().int().min(0).max(1_440).default(5),
  })
  .strict();

/** Parse, or answer 400 with a message people can act on. */
function read<S extends z.ZodType>(schema: S, value: unknown, res: Response): z.output<S> | null {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((i) => (i.path.length > 0 ? `${place(i.path)}: ${i.message}` : i.message));
  res.status(400).json({ error: 'invalid_request', message: [...new Set(problems)].join('; ') });
  return null;
}

/** Steps are counted from one where people see them. */
const place = (path: PropertyKey[]) => (path[0] === 'steps' && typeof path[1] === 'number' ? ['step ' + (path[1] + 1), ...path.slice(2)] : path).map(String).join('.');

const invalid = (res: Response, message: string) => void res.status(400).json({ error: 'invalid_request', message });
const refused = (res: Response, message: string) => void res.status(409).json({ error: 'refused', message });
const notFound = (res: Response) => void res.status(404).json({ error: 'not_found' });

const actorOf = (req: Request): Actor => ({ username: req.auth!.user.username, id: req.auth!.user.id, role: req.auth!.user.role, ip: req.ip });

function record(req: Request, action: string, target: string, details?: string): void {
  const { user } = req.auth!;
  audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result: 'success', details });
}

const mayDo = (req: Request, actions: ActionId[]) => actions.every((a) => roleHasPermission(req.auth!.user.role, actionOf(a).permission));

/** `/api/operate/*`: actions on hosts, updates, runbooks and terminals. */
export function createOperateRouter(provider: MetricsProvider): Router {
  const router = Router();
  router.use(requireAuth);
  const see = requirePermission('runbooks.view');
  const run = requirePermission('runbooks.run');
  const manage = requirePermission('runbooks.manage');
  const shell = requirePermission('terminal.open');
  const hosts = () => new Hosts(provider);
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

  /* ── Hosts and what can be done there ───────────────────────────── */

  const describe = (h: OperateHost, all: Hosts) => {
    const node = h.guest ? all.get(h.guest.node) : undefined;
    return {
      key: h.key,
      id: h.id,
      name: h.name,
      online: h.online,
      state: h.state,
      allow: CAPABILITIES.filter((c) => allows(h, c)),
      packages: h.description?.packages ?? '',
      terminalUser: h.description?.terminalUser ?? '',
      pools: h.description?.pools ?? [],
      scripts: (h.description?.scripts ?? []).filter((s) => allows(h, 'scripts', s)),
      docker: h.description?.docker ?? false,
      /** The host that can switch this guest on and off, and why it won't. */
      guest: h.guest && node ? { vmid: h.guest.vmid, node: node.name, problem: obstacle(node, 'guests', String(h.guest.vmid)) } : null,
      containers: containersOf(h).map((c) => ({
        name: c.name, image: c.image, running: c.running, health: c.health ?? '', stack: c.composeProject ?? '',
        manage: allows(h, 'containers', c.name), shell: allows(h, 'container-terminal', c.name),
      })),
    };
  };

  router.get('/hosts', see, (_req: Request, res: Response) => {
    const all = hosts();
    res.json({ hosts: all.all().map((h) => describe(h, all)), halted: halted() });
  });

  router.get('/services', see, wrap(async (req, res) => {
    const host = hosts().get(String(req.query.host ?? ''));
    if (!host) return notFound(res);
    const problem = obstacle(host, 'services');
    if (problem) return void res.json({ services: [], problem });
    let found: unknown = demo.services(host.id);
    if (!config.mockMode) {
      const r = await look(host.agentId!, 'services.list', {}, req.auth!.user.username);
      if (!r.ok) return void res.json({ services: [], problem: r.message });
      found = r.data;
    }
    const services = z.array(z.object({ name: z.string(), description: z.string().default(''), state: z.string() })).catch([]).parse(found);
    res.json({ services: services.map((s) => ({ ...s, manage: allows(host, 'services', s.name) })), problem: null });
  }));

  /* ── Actions ────────────────────────────────────────────────────── */

  const target = (req: Request, res: Response) => {
    const body = read(actionSchema, req.body, res);
    if (!body) return null;
    if (!mayDo(req, [body.action])) {
      res.status(403).json({ error: 'forbidden' });
      return null;
    }
    const all = hosts();
    const t = aim(all, body.action, body.host, body.args);
    if (typeof t === 'string') {
      invalid(res, t);
      return null;
    }
    return { t, all };
  };

  /** What it would do to whom, for the question before it is done. */
  router.post('/actions/preview', see, (req: Request, res: Response) => {
    const found = target(req, res);
    if (!found) return;
    const { t, all } = found;
    res.json({ label: t.label, host: t.subject.name, danger: actionOf(t.action).danger, effect: effectOf(t, all), problem: halted() ?? obstacleTo(t) });
  });

  router.post('/actions', see, (req: Request, res: Response) => {
    const found = target(req, res);
    if (!found) return;
    try {
      res.status(201).json({ operation: showOperation(startOperation(found.t, actorOf(req))) });
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      refused(res, err.message);
    }
  });

  const showOperation = (o: OperationRow) => ({
    id: o.id, action: o.action, host: o.host, hostName: o.host_name, label: o.label, status: o.status, message: o.message, exit: o.exit,
    by: o.by, runId: o.run_id, createdAt: o.created_at, endedAt: o.ended_at,
  });

  router.get('/operations', see, (req: Request, res: Response) => {
    const q = read(pageSchema.extend({ host: hostKey.optional() }), req.query, res);
    if (!q) return;
    const host = q.host && (hosts().get(q.host)?.key ?? q.host);
    const rows = listOperations({ host, before: q.before, limit: q.limit + 1 });
    res.json({ operations: rows.slice(0, q.limit).map(showOperation), more: rows.length > q.limit });
  });

  router.get('/operations/:id', see, (req: Request, res: Response) => {
    const row = getOperation(req.params.id);
    if (!row) return notFound(res);
    const from = Math.max(0, Math.floor(Number(req.query.from)) || 0);
    res.json({ operation: showOperation(row), output: outputOf(row, from) });
  });

  /* ── Updates ────────────────────────────────────────────────────── */

  router.get('/updates', see, (_req: Request, res: Response) => {
    const all = hosts();
    const looking = new Set(runningOperations().filter((o) => o.action.startsWith('updates.')).map((o) => o.host));
    res.json({
      hosts: all.all().map((h) => {
        const known = updatesOf(h.key);
        const security = known?.packages.filter((p) => p.security) ?? [];
        return {
          key: h.key, id: h.id, name: h.name, online: h.online, state: h.state, problem: obstacle(h, 'updates'), canRestart: allows(h, 'power'),
          manager: known?.manager ?? h.description?.packages ?? '',
          checkedAt: known?.checkedAt ?? null,
          pending: known?.packages.length ?? 0,
          security: known?.tellsSecurity ? security.length : null,
          worst: SEVERITIES.find((s) => security.some((p) => p.severity === s)) ?? null,
          restart: known?.restart ?? false,
          busy: looking.has(h.key),
        };
      }),
    });
  });

  router.get('/updates/:host', see, (req: Request, res: Response) => {
    const host = hosts().get(req.params.host);
    const known = host && updatesOf(host.key);
    if (!known) return notFound(res);
    res.json(known);
  });

  router.post('/updates/check', see, requirePermission('servers.manage'), (req: Request, res: Response) => {
    const all = hosts();
    let started = 0;
    for (const h of all.all()) {
      if (!h.online || !allows(h, 'updates')) continue;
      const t = aim(all, 'updates.check', h.key, { refresh: true });
      if (typeof t === 'string') continue;
      try {
        startOperation(t, actorOf(req));
        started++;
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
      }
    }
    res.json({ started });
  });

  const rolloutSteps = (o: z.output<typeof rolloutSchema>): Step[] =>
    bookSchema.parse({
      name: 'Rollout',
      steps: [
        { do: 'updates.install', with: { security: o.security } },
        ...(o.watch > 0 ? [{ wait: o.watch }] : []),
        { check: 'alerts.none', within: 5 },
        ...(o.restart ? [{ check: 'host.needsRestart', otherwise: 'finish' }, { do: 'host.restart' }, { check: 'host.back', within: 15 }, { check: 'alerts.none', within: 10 }] : []),
      ],
    }).steps;

  const rollout = (req: Request, res: Response) => {
    const body = read(rolloutSchema, req.body, res);
    if (!body) return null;
    const all = hosts();
    const stages = body.stages.map((s) => s.map((k) => all.get(k)?.key ?? k));
    const keys = stages.flat();
    if (new Set(keys).size < keys.length) return void invalid(res, 'a host is in two groups');
    const steps = rolloutSteps(body);
    if (!mayDo(req, actionsIn(steps))) return void res.status(403).json({ error: 'forbidden' });
    return { all, stages, steps, name: body.security ? 'Security updates' : 'Updates' };
  };

  router.post('/updates/rollout/plan', run, wrap(async (req, res) => {
    const r = rollout(req, res);
    if (r) res.json({ stages: await planRun(r.all, r.steps, r.stages, {}) });
  }));

  router.post('/updates/rollout', run, (req: Request, res: Response) => {
    const r = rollout(req, res);
    if (!r) return;
    const why = halted();
    if (why) return refused(res, why);
    const started = startRun(r.all, { name: r.name, steps: r.steps, stages: r.stages, inputs: {}, cause: 'rollout', approval: false }, actorOf(req));
    record(req, 'updates.rollout', r.name, JSON.stringify({ run: started.id, hosts: r.stages }));
    res.status(201).json({ id: started.id });
  });

  /* ── Runbooks ───────────────────────────────────────────────────── */

  const showBook = (b: Runbook, now = Date.now()) => ({ ...b, nextRunAt: nextRun(b, now), cannotEnable: cannotEnable(b) });

  router.get('/runbooks', see, (_req: Request, res: Response) => {
    res.json({ runbooks: listBooks().map((b) => {
      const last = listRuns({ runbook: b.id, limit: 1 })[0];
      return { ...showBook(b), lastRun: last ? { id: last.id, status: last.status, createdAt: last.created_at } : null };
    }) });
  });

  router.post('/runbooks', manage, (req: Request, res: Response) => {
    const book = read(bookSchema, req.body, res);
    if (!book) return;
    const made = createBook(book, req.auth!.user.username);
    if (!made) return invalid(res, 'there are too many runbooks, delete some first');
    record(req, 'runbook.created', made.name);
    operateChanged();
    res.status(201).json({ runbook: showBook(made) });
  });

  const bookOr404 = (req: Request, res: Response): Runbook | null => {
    const book = getBook(req.params.id);
    if (!book) notFound(res);
    return book;
  };

  router.put('/runbooks/:id', manage, (req: Request, res: Response) => {
    const book = read(bookSchema, req.body, res);
    if (!book || !bookOr404(req, res)) return;
    let changed = updateBook(req.params.id, book, req.auth!.user.username)!;
    // Without what it needs to start by itself it can't stay switched on
    if (changed.enabled && cannotEnable(changed)) {
      setEnabled(changed.id, false);
      changed = getBook(changed.id)!;
    }
    record(req, 'runbook.updated', changed.name);
    operateChanged();
    res.json({ runbook: showBook(changed) });
  });

  router.put('/runbooks/:id/enabled', manage, (req: Request, res: Response) => {
    const body = read(z.object({ enabled: z.boolean() }).strict(), req.body, res);
    const book = body && bookOr404(req, res);
    if (!book) return;
    const why = body.enabled ? cannotEnable(book) : null;
    if (why) return invalid(res, why);
    setEnabled(book.id, body.enabled);
    record(req, body.enabled ? 'runbook.enabled' : 'runbook.disabled', book.name);
    operateChanged();
    res.json({ runbook: showBook(getBook(book.id)!) });
  });

  router.delete('/runbooks/:id', manage, (req: Request, res: Response) => {
    const book = bookOr404(req, res);
    if (!book) return;
    deleteBook(book.id);
    record(req, 'runbook.deleted', book.name);
    operateChanged();
    res.json({ ok: true });
  });

  /** Where and with what a runbook would run, or null after answering why it can't. */
  const ready = (book: Book, given: z.output<typeof startSchema>, res: Response) => {
    const all = hosts();
    const wanted = given.hosts.length > 0 ? given.hosts : book.hosts;
    if (wanted.length === 0) return void invalid(res, 'Pick the hosts it should run on.');
    const unknown = wanted.filter((k) => !all.get(k));
    if (unknown.length > 0) return void invalid(res, `Not there any more: ${unknown.join(', ')}`);
    const inputs = withDefaults(book, given.inputs);
    const missing = missingInput(book, inputs);
    if (missing) return void invalid(res, missing);
    return { all, inputs, stages: stagesOf(book.order, [...new Set(wanted.map((k) => all.get(k)!.key))]) };
  };

  /** A dry run, also of one that isn't saved yet. */
  router.post('/runbooks/plan', run, wrap(async (req, res) => {
    const body = read(startSchema.extend({ book: bookSchema }), req.body, res);
    const r = body && ready(body.book, body, res);
    if (r) res.json({ stages: await planRun(r.all, body.book.steps, r.stages, r.inputs) });
  }));

  router.post('/runbooks/:id/run', run, (req: Request, res: Response) => {
    const body = read(startSchema, req.body, res);
    const book = body && bookOr404(req, res);
    const r = book && ready(book, body, res);
    if (!r) return;
    if (!mayDo(req, actionsIn(book.steps))) return void res.status(403).json({ error: 'forbidden' });
    const why = halted();
    if (why) return refused(res, why);
    const approval = book.approval === 'required' && !roleHasPermission(req.auth!.user.role, 'runbooks.manage');
    const started = startRun(r.all, { name: book.name, steps: book.steps, stages: r.stages, inputs: r.inputs, cause: 'manual', runbookId: book.id, approval }, actorOf(req));
    record(req, 'runbook.started', book.name, JSON.stringify({ run: started.id, hosts: r.stages.flat(), inputs: r.inputs }));
    res.status(201).json({ id: started.id });
  });

  /* ── Runs ───────────────────────────────────────────────────────── */

  const showRun = (r: Run) => ({
    id: r.id, runbookId: r.runbook_id, name: r.name, cause: r.cause, status: r.status, message: r.message, by: r.by, approvedBy: r.approved_by,
    createdAt: r.created_at, endedAt: r.ended_at, hosts: r.state.stages.flat().map((l) => ({ key: l.host, name: l.name, status: l.status })),
  });

  router.get('/runs', see, (req: Request, res: Response) => {
    const q = read(pageSchema.extend({ runbook: z.string().max(100).optional() }), req.query, res);
    if (!q) return;
    const rows = listRuns({ runbook: q.runbook, before: q.before, limit: q.limit + 1 });
    res.json({ runs: rows.slice(0, q.limit).map(showRun), more: rows.length > q.limit });
  });

  router.get('/runs/:id', see, (req: Request, res: Response) => {
    const r = getRun(Number(req.params.id));
    if (!r) return notFound(res);
    res.json({
      ...showRun(r),
      steps: r.steps.map((s) => stepLabel(s, r.state.inputs)),
      stages: r.state.stages.map((stage) => stage.map((l) => ({ ...l, steps: l.steps.map(({ next: _n, ...s }) => s) }))),
    });
  });

  const act = (what: string, fn: (id: number, by: string) => boolean) => (req: Request, res: Response) => {
    const r = getRun(Number(req.params.id));
    if (!r) return notFound(res);
    if (!fn(r.id, req.auth!.user.username)) return refused(res, 'This run has moved on meanwhile.');
    record(req, `run.${what}`, r.name, `#${r.id}`);
    res.json({ ok: true });
  };
  router.post('/runs/:id/approve', manage, act('approved', approveRun));
  router.post('/runs/:id/cancel', run, act('cancelled', cancelRun));

  /* ── Terminals ──────────────────────────────────────────────────── */

  router.get('/terminals', shell, (req: Request, res: Response) => {
    const q = read(pageSchema, req.query, res);
    if (!q) return;
    const rows = listTerminals(q.limit + 1, q.before);
    res.json({
      terminals: rows.slice(0, q.limit).map((t) => ({
        id: t.id, host: t.host, hostName: t.host_name, container: t.container, login: t.login, by: t.by, ip: t.ip,
        startedAt: t.started_at, endedAt: t.ended_at, ending: t.ending, recording: t.recording === 1,
      })),
      more: rows.length > q.limit,
    });
  });

  router.post('/terminals', shell, (req: Request, res: Response) => {
    const body = read(terminalSchema, req.body, res);
    if (!body) return;
    const host = hosts().get(body.host);
    if (!host) return notFound(res);
    const why = terminalObstacle(host, body.container);
    if (why) return refused(res, why);
    if (stepUpUntil(req.auth!.sessionId) === null) return void res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
    res.status(201).json({ ticket: issueTicket(req.auth!, host, body.container, body, req.ip ?? '') });
  });

  router.get('/terminals/:id/recording', shell, (req: Request, res: Response) => {
    const t = getTerminal(req.params.id);
    if (!t || t.recording === 0 || !fs.existsSync(recordingFile(t.id))) return notFound(res);
    record(req, 'terminal.watched', t.container ? `${t.container} on ${t.host_name}` : t.host_name, JSON.stringify({ session: t.id }));
    res.type('text/plain').set('Cache-Control', 'no-store');
    fs.createReadStream(recordingFile(t.id)).pipe(res);
  });

  return router;
}
