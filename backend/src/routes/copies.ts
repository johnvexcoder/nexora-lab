import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { layOut } from '../copies/bringBack';
import { busyWith, copyTo, sizes, testStorage, tryOut } from '../copies/engine';
import { KIT, makeKit, recoveryCodeMadeAt, renewRecoveryCode, usable } from '../copies/recovery';
import { openRemote } from '../copies/remotes';
import { sameDisk } from '../copies/remotes/folder';
import { httpUrl } from '../copies/remotes/parts';
import { fingerprint, newSshKey, seeHostKey } from '../copies/remotes/sftp';
import { deleteStorage, getStorage, labId, listStorages, resolveInput, saveStorage, secretsOf, storageSchema, type State, type Storage, type StorageInput } from '../copies/store';
import { audit } from '../security/audit';
import { requireAuth, requirePermission, requireRole, requireStepUp } from '../security/middleware';
import { getSetting, setSetting } from '../security/settings';
import { beat, heartbeatStatus, setHeartbeat } from '../services/heartbeat';
import { restartSoon } from '../services/shutdown';

/** `/api/copies/*`: where copies of the database go, and getting them back. */

const show = (s: Storage) => ({
  ...s,
  busy: busyWith(s.id),
  config: { ...s.config, hostKey: undefined },
  ...(typeof s.config.hostKey === 'string' && { hostKey: fingerprint(s.config.hostKey) }),
});

const noDemo = (_req: Request, res: Response, next: () => void) =>
  config.mockMode ? void res.status(403).json({ error: 'demo_mode_restricted', message: 'The demo copies nothing. Install Nexora to use this.' }) : next();

async function sshKey(): Promise<{ privateKey: string; publicKey: string }> {
  const known = getSetting('copies.sshKey');
  if (known) return JSON.parse(known) as { privateKey: string; publicKey: string };
  const made = await newSshKey();
  setSetting('copies.sshKey', JSON.stringify(made));
  return made;
}

/** An error in a handler that waits for something gets where all the others get. */
const later = (handle: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void handle(req, res).catch(next);

const why = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createCopiesRouter(): Router {
  const router = Router();
  const view = [requireAuth, requirePermission('backups.view')];
  const manage = [requireAuth, noDemo, requirePermission('backups.manage')];
  /** A storage gets everything Nexora knows, even if encrypted. */
  const prove = [...manage, requireStepUp];
  const own = [requireAuth, noDemo, requireRole('SUPER_ADMIN'), requireStepUp];

  const record = (req: Request, action: string, target: string, result: 'success' | 'failure' = 'success', details?: string) => {
    const { user } = req.auth!;
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: req.ip, userAgent: req.headers['user-agent'], action, target, result, details });
  };
  const find = (req: Request, res: Response): Storage | null => {
    const storage = getStorage(req.params.id);
    if (!storage) res.status(404).json({ error: 'not_found', message: 'This storage is gone.' });
    return storage;
  };

  router.get('/', ...view, (_req: Request, res: Response) => {
    res.json({ storages: listStorages().map(show), sizes: sizes(), recoveryAt: config.mockMode ? Date.now() - 40 * 86_400_000 : recoveryCodeMadeAt(), heartbeat: heartbeatStatus() });
  });

  /* ── Storages ─────────────────────────────────────────────────────── */

  const save = async (req: Request, res: Response, before: Storage | null): Promise<void> => {
    const body = storageSchema.safeParse(req.body ?? {});
    if (!body.success) return void res.status(400).json({ error: 'invalid_request', message: body.error.issues.map((i) => `${i.path.join('.') || 'storage'}: ${i.message}`).join('; ') });
    if (recoveryCodeMadeAt() === null) return void res.status(409).json({ error: 'recovery_code_needed', message: 'Make a recovery code first. Without it, nobody could read the copies once this machine is gone.' });
    if (before && before.kind !== body.data.kind) return void res.status(400).json({ error: 'invalid_request', message: 'The kind of a storage stays as it is. Add another one instead.' });
    try {
      const { input, state } = await prepare(body.data, before);
      const known = resolveInput(input, before?.id);
      if (known.problems.length > 0) return void res.status(400).json({ error: 'invalid_request', message: known.problems.join('; ') });
      // Switched off, it may just as well be gone
      if (input.enabled) await tryOut(openRemote(input.kind, known.config, known.secrets, labId()));
      const saved = saveStorage(input, known, state, before?.id);
      record(req, before ? 'copies.storage.updated' : 'copies.storage.added', saved.name, 'success', JSON.stringify({ kind: saved.kind, enabled: saved.enabled, plan: saved.plan }));
      if (saved.enabled && !busyWith(saved.id) && (!before || before.state.error || JSON.stringify(before.config) !== JSON.stringify(saved.config))) void copyTo([saved]);
      res.status(before ? 200 : 201).json({ storage: show(getStorage(saved.id)!) });
    } catch (err) {
      res.status(422).json({ error: 'storage_unusable', message: why(err) });
    }
  };

  /** What Nexora finds out by itself. */
  async function prepare(given: StorageInput, before: Storage | null): Promise<{ input: StorageInput; state: State }> {
    const { hostKey: _ignored, ...rest } = given.config;
    if (given.kind === 'folder') return { input: { ...given, config: rest }, state: { sameDisk: await sameDisk(String(rest.path ?? '')) } };
    if (given.kind !== 'sftp') return { input: { ...given, config: rest }, state: {} };
    const secrets = { privateKey: (await sshKey()).privateKey };
    const same = before !== null && before.config.host === rest.host && Number(before.config.port) === Number(rest.port ?? 22);
    const { problems } = resolveInput({ ...given, config: rest, secrets });
    const hostKey = same ? before.config.hostKey : problems.length > 0 ? undefined : await seeHostKey({ host: String(rest.host).trim(), port: Number(rest.port ?? 22) });
    return { input: { ...given, config: { ...rest, ...(hostKey !== undefined && { hostKey }) }, secrets }, state: {} };
  }

  router.post('/storages', ...prove, later((req, res) => save(req, res, null)));
  router.put('/storages/:id', ...prove, later(async (req, res) => {
    const before = find(req, res);
    if (before) await save(req, res, before);
  }));

  router.delete('/storages/:id', ...prove, (req: Request, res: Response) => {
    const storage = find(req, res);
    if (!storage) return;
    deleteStorage(storage.id);
    record(req, 'copies.storage.removed', storage.name, 'success', 'its copies stay where they are');
    res.json({ ok: true });
  });

  for (const [what, go] of [['copy', (s: Storage) => copyTo([s])], ['test', (s: Storage) => testStorage(s)]] as const) {
    router.post(`/storages/:id/${what}`, ...manage, (req: Request, res: Response) => {
      const storage = find(req, res);
      if (!storage) return;
      if (busyWith(storage.id)) return void res.status(409).json({ error: 'busy', message: 'Something is being done with this storage already.' });
      void go(storage);
      record(req, `copies.${what}`, storage.name);
      res.status(202).json({ storage: show(storage) });
    });
  }

  /* ── Getting one back ─────────────────────────────────────────────── */

  router.get('/storages/:id/copies', ...view, later(async (req: Request, res: Response) => {
    const storage = find(req, res);
    if (!storage) return;
    if (config.mockMode) {
      const every = storage.plan.everySeconds * 1_000;
      const newest = storage.state.newestAt ?? Date.now();
      return void res.json({ copies: Array.from({ length: 24 }, (_, i) => ({ name: `demo-${i}`, at: newest - i * every })) });
    }
    try {
      const copies = usable(await openRemote(storage.kind, storage.config, secretsOf(storage.id), labId()).list());
      res.json({ copies: copies.map(({ name, at }) => ({ name, at })) });
    } catch (err) {
      res.status(502).json({ error: 'storage_unusable', message: why(err) });
    }
  }));

  router.post('/storages/:id/restore', ...own, later(async (req: Request, res: Response) => {
    const storage = find(req, res);
    if (!storage) return;
    const body = z.object({ name: z.string().max(200) }).strict().safeParse(req.body ?? {});
    if (!body.success) return void res.status(400).json({ error: 'invalid_request', message: 'Say which copy.' });
    try {
      await layOut(storage, body.data.name);
    } catch (err) {
      record(req, 'copies.restore', `${storage.name}: ${body.data.name}`, 'failure', why(err));
      return void res.status(422).json({ error: 'copy_unusable', message: why(err) });
    }
    record(req, 'copies.restore', `${storage.name}: ${body.data.name}`);
    res.status(202).json({ ok: true });
    restartSoon();
  }));

  /* ── Recovery ─────────────────────────────────────────────────────── */

  router.post('/recovery-code', ...own, (req: Request, res: Response) => {
    const again = recoveryCodeMadeAt() !== null;
    const code = renewRecoveryCode();
    record(req, again ? 'copies.recovery_code.replaced' : 'copies.recovery_code.created', 'recovery code');
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ code });
    const ready = listStorages().filter((s) => s.enabled && !busyWith(s.id));
    if (ready.length > 0) void copyTo(ready);
  });

  router.get('/recovery-kit', ...own, (req: Request, res: Response) => {
    const kit = makeKit();
    if (!kit) return void res.status(409).json({ error: 'recovery_code_needed', message: 'Make a recovery code first.' });
    record(req, 'copies.recovery_kit.downloaded', 'recovery kit');
    res.setHeader('Cache-Control', 'no-store');
    res.attachment(KIT).type('application/json').send(kit.text);
  });

  router.get('/ssh-key', ...manage, later(async (_req: Request, res: Response) => {
    try {
      res.json({ publicKey: (await sshKey()).publicKey });
    } catch (err) {
      res.status(500).json({ error: 'no_ssh', message: why(err) });
    }
  }));

  /* ── Sign of life ─────────────────────────────────────────────────── */

  router.put('/heartbeat', ...prove, later(async (req: Request, res: Response) => {
    const url = z.union([z.literal(''), httpUrl.or(z.url({ protocol: /^https?$/ }).max(2_000))]).safeParse(typeof req.body?.url === 'string' ? req.body.url.trim() : undefined);
    if (!url.success) return void res.status(400).json({ error: 'invalid_request', message: 'Enter the full address, like https://hc-ping.com/…' });
    if (url.data !== '') {
      const problem = await beat(url.data);
      if (problem) return void res.status(422).json({ error: 'no_answer', message: problem });
    }
    setHeartbeat(url.data);
    record(req, 'heartbeat.updated', url.data ? new URL(url.data).host : 'off');
    res.json({ heartbeat: heartbeatStatus() });
  }));

  return router;
}
