import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { listChannels } from '../alerts/channels';
import { getIncident } from '../alerts/incidents';
import { deleteChat, getChat, listChats, MAX_CHAT_CHARS, saveChat, showMessages } from '../ai/chats';
import {
  activeConnection, connectionSchema, deleteConnection, getConnection, listConnections, modelsOf, saveConnection, testConnection, toEndpoint, usageByConnection, useConnection,
} from '../ai/connections';
import { AI_SETTINGS, converse, copilotOn, copilotState, mayReadLogs, takeQuestion, type CopilotEvent, type Stop } from '../ai/copilot';
import { answerDemo } from '../ai/demo';
import { dayOf, DIGEST_SETTINGS, digestDays, getDigest, makeDigest } from '../ai/digest';
import { hintsFor, summaryOf } from '../ai/insight';
import { context } from '../ai/prompt';
import { PROVIDERS } from '../ai/providers';
import { PROVIDER_IDS, ProviderError, type Message } from '../ai/providers/types';
import { decide, getSuggestion, listSuggestions, noteOutcome, reopen, type Suggestion } from '../ai/suggestions';
import { writeTime } from '../ai/time';
import { writeSummary } from '../ai/writer';
import { isTimeZone } from '../alerts/mutes';
import { config } from '../config';
import { actionsIn, dangerIn } from '../operate/book';
import { actionOf, aim, effectOf, obstacleTo, type Danger } from '../operate/catalog';
import { Hosts } from '../operate/hosts';
import { halted, Refused, startOperation, type Actor } from '../operate/operations';
import { getBook, type Runbook } from '../operate/runbooks';
import { prepareRun, startRun, stepLabel } from '../operate/runs';
import type { MetricsProvider } from '../providers/types';
import { audit } from '../security/audit';
import { requireAuth, requirePermission } from '../security/middleware';
import { hit } from '../security/rateLimit';
import { can, stepUpUntil } from '../security/session';
import { getBoolSetting, getIntSetting, getJsonSetting, setSetting } from '../security/settings';

const MAX_QUESTION = 8_000;

const chatSchema = z
  .object({
    /** Go on with this conversation. */
    chat: z.string().max(64).optional(),
    /** Left out: answer the last question again. */
    text: z.string().trim().min(1).max(MAX_QUESTION).optional(),
    page: z.object({ kind: z.enum(['host', 'incident']), id: z.string().max(256) }).optional(),
    timeZone: z.string().max(64).refine(isTimeZone).optional().catch(undefined),
  })
  .strict();

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    logs: z.boolean(),
    suggestions: z.boolean(),
    incidents: z.boolean(),
    questionsPerDay: z.number().int().min(1).max(10_000),
    digest: z.boolean(),
    digestHour: z.number().int().min(0).max(23),
    digestAi: z.boolean(),
    digestChannels: z.array(z.string().max(100)).max(50),
  })
  .partial()
  .strict();

function read<S extends z.ZodType>(schema: S, value: unknown, res: Response): z.output<S> | null {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  res.status(400).json({ error: 'invalid_request', message: [...new Set(parsed.error.issues.map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message)))].join('; ') });
  return null;
}

const notFound = (res: Response) => void res.status(404).json({ error: 'not_found' });
const refused = (res: Response, message: string) => void res.status(409).json({ error: 'refused', message });

/** `/api/ai/*`: the copilot, what it is connected to, what it suggests, and the daily digest. */
export function createAiRouter(provider: MetricsProvider): Router {
  const router = Router();
  router.use(requireAuth);
  const use = requirePermission('ai.use');
  const see = requirePermission('integrations.view');
  const manage = requirePermission('integrations.manage');
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
  const record = (req: Request, action: string, target: string, details?: string) => {
    const { user } = req.auth!;
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result: 'success', details });
  };
  /** A demo is shared by whoever finds it: no keys, and no requests to addresses of their choice. */
  const notInDemo = (_req: Request, res: Response, next: NextFunction) => {
    if (!config.mockMode) return next();
    res.status(403).json({ error: 'demo_mode_restricted', message: 'The demo answers without an AI. Connect one in your own Nexora.' });
  };
  const proven = (req: Request, res: Response, next: NextFunction) => {
    if (stepUpUntil(req.auth!.sessionId) !== null) return next();
    res.status(403).json({ error: 'step_up_required', message: 'Confirm that it is you first.' });
  };
  /** Ends a request to an AI when whoever asked has gone. */
  const untilGone = (res: Response): AbortController => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    return gone;
  };

  /* ── What there is ──────────────────────────────────────────────── */

  router.get('/', (req: Request, res: Response) => {
    const { state, connection } = copilotState();
    res.json({
      state,
      may: { ask: can(req.auth, 'ai.use'), manage: can(req.auth, 'integrations.manage') },
      connection: connection && { provider: connection.provider, label: PROVIDERS[connection.provider].label, model: connection.model, local: PROVIDERS[connection.provider].kind === 'local' },
      logs: mayReadLogs(),
      suggestions: can(req.auth, 'runbooks.view') ? listSuggestions({ open: true }).length : 0,
    });
  });

  router.get('/settings', see, (_req: Request, res: Response) => {
    res.json({
      demo: config.mockMode,
      settings: {
        enabled: copilotOn(), logs: mayReadLogs(), suggestions: getBoolSetting(AI_SETTINGS.suggestions), incidents: getBoolSetting(AI_SETTINGS.incidents), questionsPerDay: getIntSetting(AI_SETTINGS.perDay, 200),
        digest: getBoolSetting(DIGEST_SETTINGS.enabled) || config.mockMode, digestHour: getIntSetting(DIGEST_SETTINGS.hour, 8), digestAi: getBoolSetting(DIGEST_SETTINGS.ai), digestChannels: getJsonSetting<string[]>(DIGEST_SETTINGS.channels, []),
      },
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      channels: listChannels().map((c) => ({ id: c.id, name: c.name, kind: c.kind, enabled: c.enabled && c.ready })),
      providers: PROVIDER_IDS.map((id) => {
        const { adapter: _a, maxTokens: _m, replay: _r, ...p } = PROVIDERS[id];
        return { id, ...p };
      }),
      connections: listConnections(),
      usage: usageByConnection(),
    });
  });

  router.put('/settings', manage, notInDemo, (req: Request, res: Response) => {
    const body = read(settingsSchema, req.body, res);
    if (!body) return;
    const keys: Record<keyof typeof body, string> = {
      enabled: 'feature.ai_assistant', logs: AI_SETTINGS.logs, suggestions: AI_SETTINGS.suggestions, incidents: AI_SETTINGS.incidents, questionsPerDay: AI_SETTINGS.perDay,
      digest: DIGEST_SETTINGS.enabled, digestHour: DIGEST_SETTINGS.hour, digestAi: DIGEST_SETTINGS.ai, digestChannels: DIGEST_SETTINGS.channels,
    };
    // Switched on after its hour, the first one comes tomorrow
    if (body.digest && !getBoolSetting(DIGEST_SETTINGS.enabled)) setSetting('digest.lastSent', new Date().getHours() >= (body.digestHour ?? getIntSetting(DIGEST_SETTINGS.hour, 8)) ? dayOf(Date.now()) : '');
    for (const [name, value] of Object.entries(body)) setSetting(keys[name as keyof typeof body], value as boolean | number | string[]);
    record(req, 'copilot.settings', Object.keys(body).join(', '), JSON.stringify(body));
    res.json({ ok: true });
  });

  /* ── Connections ────────────────────────────────────────────────── */

  router.post('/models', manage, notInDemo, proven, wrap(async (req, res) => {
    const body = read(connectionSchema.omit({ name: true }).extend({ id: z.string().max(64).optional(), model: z.string().max(200).default('') }), req.body, res);
    if (!body) return;
    if (!hit(`ai-models:${req.auth!.user.id}`, 30).allowed) return void res.status(429).json({ error: 'too_many_requests', message: 'Wait a minute.' });
    const { id, ...input } = body;
    const at = toEndpoint(input, id);
    if (typeof at === 'string') return void res.status(400).json({ error: 'invalid_request', message: at });
    try {
      res.json({ models: await modelsOf(at, untilGone(res).signal) });
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      refused(res, err.message);
    }
  }));

  const save = (req: Request, res: Response, id?: string) => {
    const body = read(connectionSchema, req.body, res);
    if (!body) return;
    const made = saveConnection(body, id);
    if (made === null) return notFound(res);
    if (typeof made === 'string') return void res.status(400).json({ error: 'invalid_request', message: made });
    record(req, id ? 'copilot.connection.changed' : 'copilot.connection.added', made.name, JSON.stringify({ provider: made.provider, url: made.url, model: made.model, key: body.key === undefined ? 'kept' : body.key ? 'new' : 'none' }));
    res.status(id ? 200 : 201).json({ connection: made });
  };
  router.post('/connections', manage, notInDemo, proven, (req: Request, res: Response) => save(req, res));
  router.put('/connections/:id', manage, notInDemo, proven, (req: Request, res: Response) => save(req, res, req.params.id));

  router.delete('/connections/:id', manage, notInDemo, (req: Request, res: Response) => {
    const gone = deleteConnection(req.params.id);
    if (!gone) return notFound(res);
    record(req, 'copilot.connection.deleted', gone.name);
    res.json({ ok: true });
  });

  router.post('/connections/:id/test', manage, notInDemo, wrap(async (req, res) => {
    if (!hit(`ai-test:${req.auth!.user.id}`, 10).allowed) return void res.status(429).json({ error: 'too_many_requests', message: 'Wait a minute.' });
    const gone = untilGone(res);
    try {
      const test = await testConnection(req.params.id, gone.signal);
      if (!test) return notFound(res);
      record(req, 'copilot.connection.tested', getConnection(req.params.id)?.name ?? '', test.ok ? 'passed' : test.message);
      res.json({ test, connection: getConnection(req.params.id) });
    } catch (err) {
      if (!gone.signal.aborted) throw err;
    }
  }));

  router.post('/connections/:id/use', manage, notInDemo, proven, (req: Request, res: Response) => {
    const c = getConnection(req.params.id);
    if (!c) return notFound(res);
    if (!useConnection(c.id)) return refused(res, 'It has to pass its test first.');
    record(req, 'copilot.connection.used', c.name);
    res.json({ ok: true });
  });

  /* ── Conversations ──────────────────────────────────────────────── */

  router.get('/chats', use, (req: Request, res: Response) => void res.json({ chats: listChats(req.auth!.user.id) }));
  router.get('/chats/:id', use, (req: Request, res: Response) => {
    const chat = getChat(req.params.id, req.auth!.user.id);
    if (!chat) return notFound(res);
    res.json({ id: chat.id, title: chat.title, messages: showMessages(chat.messages), unanswered: chat.messages.at(-1)?.role !== 'assistant' });
  });
  router.delete('/chats/:id', use, (req: Request, res: Response) => {
    if (!deleteChat(req.params.id, req.auth!.user.id)) return notFound(res);
    res.json({ ok: true });
  });

  const answering = new Set<string>();

  router.post('/chat', use, wrap(async (req, res) => {
    const body = read(chatSchema, req.body, res);
    if (!body) return;
    const auth = req.auth!;
    const active = config.mockMode ? null : copilotOn() ? activeConnection() : null;
    if (!config.mockMode && !active) return refused(res, 'No AI is connected.');
    const chat = body.chat ? getChat(body.chat, auth.user.id) : null;
    if (body.chat && !chat) return notFound(res);
    const last = chat?.messages.findLastIndex((m) => m.role === 'user') ?? -1;
    if (!body.text && last === -1) return void res.status(400).json({ error: 'invalid_request', message: 'Ask something.' });
    if (chat && chat.size > MAX_CHAT_CHARS) return refused(res, 'This conversation has become very long. Start a new one.');
    if (answering.has(auth.user.id)) return refused(res, 'It is still answering your last question.');
    if (!takeQuestion(auth.user.id)) return void res.status(429).json({ error: 'too_many_requests', message: 'You have asked as many questions as one person may in 24 hours.' });

    const timeZone = body.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const hosts = new Hosts(provider);
    const pageHost = body.page?.kind === 'host' ? (hosts.get(body.page.id)?.name ?? null) : null;
    const pageIncident = body.page?.kind === 'incident' ? getIncident(Number(body.page.id)) : null;
    const page = pageHost ? `the page of the host ${pageHost}` : pageIncident ? `incident #${pageIncident.id}` : null;
    // Asked again: what came after the last question goes, a half answer too
    const again = body.text ? null : (chat!.messages[last] as Extract<Message, { role: 'user' }>);
    const history: Message[] = again ? chat!.messages.slice(0, last) : (chat?.messages ?? []);
    history.push({ role: 'user', text: body.text ?? again!.text, context: context(writeTime(Date.now(), timeZone).slice(0, 16), timeZone, page) });
    // Kept before the answer comes, so that a question is not lost with it
    const id = saveChat(chat?.id ?? null, auth.user.id, history);

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    const send = (event: Record<string, unknown>) => {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    // Models can think for minutes; proxies would give up on the silence
    const alive = setInterval(() => !res.destroyed && res.write(': still here\n\n'), 15_000);
    const gone = untilGone(res);
    answering.add(auth.user.id);
    send({ type: 'chat', id });

    let partial = '';
    const onEvent = (e: CopilotEvent) => {
      partial = e.type === 'text' ? partial + e.delta : '';
      send(e);
    };
    const added: Message[] = [];
    try {
      let stop: Stop = 'end';
      if (active) stop = await converse(active, { auth, provider, timeZone, history, signal: gone.signal, onEvent }, added);
      else {
        const question = history.findLast((m) => m.role === 'user') as { text: string };
        added.push(...(await answerDemo({ auth, provider, timeZone, question: question.text, page: pageHost ?? (pageIncident ? `incident #${pageIncident.id}` : null), signal: gone.signal, onEvent })));
      }
      saveChat(id, auth.user.id, [...history, ...added]);
      send({ type: 'done', stop });
    } catch (err) {
      // What was said so far stays, also when somebody pressed Stop
      if (partial.trim()) added.push({ role: 'assistant', text: partial.trimEnd(), calls: [] });
      if (added.length > 0) saveChat(id, auth.user.id, [...history, ...added]);
      if (!gone.signal.aborted) {
        if (!(err instanceof ProviderError)) console.error('[ai] conversation failed:', err instanceof Error ? (err.stack ?? err.message) : err);
        send({ type: 'error', message: err instanceof ProviderError ? err.message : 'Something went wrong inside Nexora.' });
      }
    } finally {
      clearInterval(alive);
      answering.delete(auth.user.id);
      res.end();
    }
  }));

  /* ── Suggestions ────────────────────────────────────────────────── */

  const maySettle = (req: Request, s: Suggestion): boolean => {
    if (s.kind === 'action') return can(req.auth, actionOf(s.action!).permission);
    const book = getBook(s.runbookId!);
    return can(req.auth, 'runbooks.run') && (!book || actionsIn(book.steps).every((a) => can(req.auth, actionOf(a).permission)));
  };

  const changedSince = (s: Suggestion, book: Runbook): string | null => (s.version !== undefined && s.version !== book.updatedAt ? 'This runbook was changed after it was suggested. Look at it and start it yourself, or have it suggested again.' : null);

  /** With what it would do right now, for the question before it is done. */
  const describe = (req: Request, s: Suggestion) => {
    const base = { ...s, mayApprove: maySettle(req, s), danger: 'medium' as Danger, effect: [] as string[], problem: null as string | null, confirm: null as string | null };
    if (s.status !== 'open') return base;
    const hosts = new Hosts(provider);
    if (s.kind === 'runbook') {
      const book = getBook(s.runbookId!);
      if (!book) return { ...base, problem: 'This runbook is not there any more.' };
      const r = prepareRun(hosts, book, { hosts: s.hosts, inputs: s.args as Record<string, string> });
      const inputs = typeof r === 'string' ? {} : r.inputs;
      const danger = dangerIn(book.steps);
      return {
        ...base, danger, confirm: danger === 'high' ? book.name : null,
        // The AI has filled in what is asked for, so that is shown as well as every step
        effect: [...book.inputs.map((i) => `${i.label || i.name}: ${inputs[i.name] ?? ''}`), ...book.steps.map((step, i) => `${i + 1}. ${stepLabel(step, inputs)}`)],
        problem: halted() ?? changedSince(s, book) ?? (typeof r === 'string' ? r : null),
      };
    }
    const t = aim(hosts, s.action!, s.host, s.args);
    if (typeof t === 'string') return { ...base, danger: actionOf(s.action!).danger, problem: t };
    const { danger } = actionOf(t.action);
    return { ...base, danger, confirm: danger === 'high' ? t.subject.name : null, effect: effectOf(t, hosts), problem: halted() ?? obstacleTo(t) };
  };

  router.get('/suggestions', requirePermission('runbooks.view'), (req: Request, res: Response) => {
    res.json({ suggestions: listSuggestions({ open: req.query.open === '1' }).map((s) => describe(req, s)) });
  });
  router.get('/suggestions/:id', requirePermission('runbooks.view'), (req: Request, res: Response) => {
    const s = getSuggestion(req.params.id);
    if (!s) return notFound(res);
    res.json({ suggestion: describe(req, s) });
  });

  const settle = (req: Request, res: Response): Suggestion | null => {
    const s = getSuggestion(req.params.id);
    if (!s) {
      notFound(res);
      return null;
    }
    // Whoever had it suggested may take it back
    if (!maySettle(req, s) && !(req.path.endsWith('/dismiss') && s.by === req.auth!.user.username)) {
      res.status(403).json({ error: 'forbidden' });
      return null;
    }
    if (s.status !== 'open') {
      refused(res, s.status === 'expired' ? 'This suggestion is too old by now.' : `${s.decidedBy ?? 'Somebody'} has decided this already.`);
      return null;
    }
    return s;
  };

  router.post('/suggestions/:id/dismiss', requirePermission('runbooks.view'), (req: Request, res: Response) => {
    const s = settle(req, res);
    if (!s) return;
    if (!decide(s.id, 'dismissed', req.auth!.user.username)) return refused(res, 'Somebody was faster.');
    record(req, 'ai.suggestion.dismissed', s.label, s.hostName);
    res.json({ ok: true });
  });

  /** From here on it is the action of whoever approved it, checked like any other. */
  router.post('/suggestions/:id/approve', requirePermission('runbooks.view'), (req: Request, res: Response) => {
    const s = settle(req, res);
    if (!s) return;
    const { user } = req.auth!;
    const actor: Actor = { username: user.username, id: user.id, role: user.role, ip: req.ip };
    const hosts = new Hosts(provider);
    if (!decide(s.id, 'approved', user.username)) return refused(res, 'Somebody was faster.');
    const fail = (message: string) => {
      reopen(s.id);
      refused(res, message);
    };
    if (s.kind === 'action') {
      const t = aim(hosts, s.action!, s.host, s.args);
      if (typeof t === 'string') return fail(t);
      try {
        const operation = startOperation(t, actor);
        noteOutcome(s.id, operation.id);
        record(req, 'ai.suggestion.approved', t.label, JSON.stringify({ host: t.subject.name, source: s.source, by: s.by, operation: operation.id }));
        return void res.status(201).json({ operation: operation.id });
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        return fail(err.message);
      }
    }
    const book = getBook(s.runbookId!);
    const why = halted() ?? (book ? changedSince(s, book) : 'This runbook is not there any more.');
    if (!book || why) return fail(why!);
    const r = prepareRun(hosts, book, { hosts: s.hosts, inputs: s.args as Record<string, string> });
    if (typeof r === 'string') return fail(r);
    const approval = book.approval === 'required' && !can(req.auth, 'runbooks.manage');
    const run = startRun(hosts, { name: book.name, steps: book.steps, stages: r.stages, inputs: r.inputs, cause: 'manual', runbookId: book.id, approval }, actor);
    noteOutcome(s.id, String(run.id));
    record(req, 'ai.suggestion.approved', book.name, JSON.stringify({ hosts: s.hostName, source: s.source, by: s.by, run: run.id }));
    res.status(201).json({ run: run.id });
  });

  /* ── Incidents ──────────────────────────────────────────────────── */

  router.get('/incidents/:id', requirePermission('notifications.view'), wrap(async (req, res) => {
    const incident = getIncident(Number(req.params.id));
    if (!incident) return notFound(res);
    const hints = await hintsFor(provider, incident, { logs: can(req.auth, 'logs.view') });
    res.json({ hints: can(req.auth, 'runbooks.view') ? hints : hints.filter((h) => h.kind !== 'change'), summary: summaryOf(incident.id, { logs: can(req.auth, 'logs.view') }), canWrite: can(req.auth, 'ai.use') && copilotState().state === 'ready' });
  }));

  router.post('/incidents/:id/summary', use, wrap(async (req, res) => {
    const incident = getIncident(Number(req.params.id));
    if (!incident) return notFound(res);
    if (copilotState().state !== 'ready') return refused(res, 'No AI is connected.');
    if (!takeQuestion(req.auth!.user.id)) return void res.status(429).json({ error: 'too_many_requests', message: 'You have asked as many questions as one person may in 24 hours.' });
    const gone = untilGone(res);
    try {
      await writeSummary(provider, incident, gone.signal);
      res.json({ summary: summaryOf(incident.id, { logs: can(req.auth, 'logs.view') }) });
    } catch (err) {
      if (gone.signal.aborted) return;
      if (!(err instanceof ProviderError)) throw err;
      refused(res, err.message);
    }
  }));

  /* ── Daily digest ───────────────────────────────────────────────── */

  router.get('/digests', requirePermission('runbooks.view'), (_req: Request, res: Response) => void res.json({ days: digestDays(), enabled: config.mockMode || getBoolSetting(DIGEST_SETTINGS.enabled), hour: getIntSetting(DIGEST_SETTINGS.hour, 8) }));
  router.get('/digests/:day', requirePermission('runbooks.view'), (req: Request, res: Response) => {
    const digest = getDigest(req.params.day);
    if (!digest) return notFound(res);
    res.json({ digest });
  });
  router.post('/digests', use, wrap(async (req, res) => {
    if (!hit(`digest:${req.auth!.user.id}`, 5).allowed) return void res.status(429).json({ error: 'too_many_requests', message: 'Wait a minute.' });
    res.status(201).json({ digest: await makeDigest(provider) });
  }));

  return router;
}
