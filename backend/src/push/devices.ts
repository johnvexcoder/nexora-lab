import crypto from 'node:crypto';
import { z } from 'zod';
import { severityRank, SEVERITIES, type AlertSeverity } from '../alerts/model';
import { config } from '../config';
import { getDb } from '../db/database';
import { roleHasPermission } from '../security/permissions';
import { sessionUser } from '../security/session';
import { getSetting, setSetting } from '../security/settings';
import { createSigningKey, MAX_PAYLOAD, publicKeyOf, sendPush, validKeys, type Outcome, type Post, type PushOptions } from './webpush';

/** Phones and computers that get a message although Nexora is not open there. */

const PRIVATE_KEY = 'push.privateKey';
/** Of one person. The one that has been silent the longest makes room. */
const MAX_DEVICES = 10;
/** A message that can't be left with the push service right away. */
const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000];

export const wishesSchema = z
  .object({
    minSeverity: z.enum(SEVERITIES).default('warning'),
    /** Runbooks and suggestions that wait for a yes. Only for who may give it. */
    approvals: z.boolean().default(true),
  })
  .strict();
export type Wishes = z.output<typeof wishesSchema>;

const base64url = z.string().regex(/^[\w-]+=*$/);
export const deviceSchema = z
  .object({
    endpoint: z.string().max(2_048).refine((v) => URL.canParse(v) && new URL(v).protocol === 'https:' && !new URL(v).username, 'has to be an https address'),
    keys: z.object({ p256dh: base64url.max(120), auth: base64url.max(40) }).refine(validKeys, 'are not the keys of a browser'),
    wishes: wishesSchema.optional(),
  })
  .strict();

interface Row {
  id: string;
  user_id: string;
  session_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  wishes: string;
  created_at: number;
  last_sent_at: number | null;
  error: string | null;
}

export interface Device {
  id: string;
  label: string;
  wishes: Wishes;
  createdAt: number;
  lastSentAt: number | null;
  error: string | null;
  /** Of the endpoint, so that a browser finds itself without the others' addresses being told. */
  mark: string;
}

const mark = (endpoint: string) => crypto.createHash('sha256').update(endpoint).digest('base64url').slice(0, 22);
const toDevice = (r: Row): Device => ({ id: r.id, label: r.label, wishes: wishesSchema.parse(JSON.parse(r.wishes)), createdAt: r.created_at, lastSentAt: r.last_sent_at, error: r.error, mark: mark(r.endpoint) });

function signingKey(): string {
  let key = getSetting(PRIVATE_KEY);
  if (!key) {
    key = createSigningKey();
    setSetting(PRIVATE_KEY, key);
  }
  return key;
}

export const pushKey = (): string => publicKeyOf(signingKey());

export const listDevices = (userId: string): Device[] => (getDb().prepare('SELECT * FROM push_devices WHERE user_id = ? ORDER BY created_at').all(userId) as Row[]).map(toDevice);

/** Add a browser, or say anew who uses it now. */
export function saveDevice(owner: { userId: string; sessionId: string }, input: z.output<typeof deviceSchema>, label: string, now = Date.now()): Device {
  const db = getDb();
  return db.transaction(() => {
    const old = db.prepare('SELECT * FROM push_devices WHERE endpoint = ?').get(input.endpoint) as Row | undefined;
    // What somebody else has chosen on it is not for the next one
    const wishes = input.wishes ?? wishesSchema.parse(old?.user_id === owner.userId ? JSON.parse(old.wishes) : {});
    db.prepare(
      `INSERT INTO push_devices (id, user_id, session_id, endpoint, p256dh, auth, label, wishes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, wishes = excluded.wishes, error = NULL`,
    ).run(crypto.randomUUID(), owner.userId, owner.sessionId, input.endpoint, input.keys.p256dh, input.keys.auth, label, JSON.stringify(wishes), now);
    db.prepare(
      `DELETE FROM push_devices WHERE user_id = ? AND endpoint <> ? AND id NOT IN
       (SELECT id FROM push_devices WHERE user_id = ? AND endpoint <> ? ORDER BY COALESCE(last_sent_at, created_at) DESC LIMIT ?)`,
    ).run(owner.userId, input.endpoint, owner.userId, input.endpoint, MAX_DEVICES - 1);
    return toDevice(db.prepare('SELECT * FROM push_devices WHERE endpoint = ?').get(input.endpoint) as Row);
  })();
}

export const removeDevice = (userId: string, id: string): boolean => getDb().prepare('DELETE FROM push_devices WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;

/* ── Sending ────────────────────────────────────────────────────────── */

/** What the service worker (frontend/public/sw.js) turns into a notification. */
export interface Note {
  title: string;
  body: string;
  /** A page of Nexora. */
  path: string;
  /** A newer note with the same tag takes the place of the older one. */
  tag: string;
  severity: AlertSeverity | 'success';
  /** Without a sound. */
  quiet?: boolean;
}

let post: Post | undefined;
/** For tests: what sends instead of the network. */
export const sendWith = (fn: Post | undefined): void => void (post = fn);

/** Cut to what fits, also in letters that take several bytes. */
export function payloadOf(note: Note): Buffer {
  for (let length = 1_200; ; length = Math.floor(length / 2)) {
    const json = Buffer.from(JSON.stringify({ ...note, title: note.title.slice(0, 200), body: note.body.slice(0, length) }));
    if (json.length <= MAX_PAYLOAD || length < 10) return json;
  }
}

async function sendTo(id: string, note: Note, attempt = 0): Promise<Outcome> {
  const db = getDb();
  const row = db.prepare('SELECT * FROM push_devices WHERE id = ?').get(id) as Row | undefined;
  if (!row) return { state: 'gone' };
  const options: PushOptions = {
    ttlSeconds: note.severity === 'critical' ? 24 * 3_600 : 6 * 3_600,
    urgency: note.severity === 'critical' ? 'high' : 'normal',
    topic: crypto.createHash('sha256').update(note.tag).digest('base64url').slice(0, 32),
  };
  const outcome = await sendPush({ endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth }, payloadOf(note), signingKey(), options, post);
  if (outcome.state === 'sent') db.prepare('UPDATE push_devices SET last_sent_at = ?, error = NULL WHERE id = ?').run(Date.now(), id);
  else if (outcome.state === 'gone') db.prepare('DELETE FROM push_devices WHERE id = ?').run(id);
  else {
    db.prepare('UPDATE push_devices SET error = ? WHERE id = ?').run(outcome.why, id);
    if (outcome.state === 'retry' && attempt < RETRY_MS.length && note.tag !== TEST_TAG) setTimeout(() => void sendTo(id, note, attempt + 1).catch(report), RETRY_MS[attempt]).unref();
  }
  return outcome;
}

const report = (err: unknown) => console.error('[push] sending failed:', err instanceof Error ? err.message : err);

function sendWhere(note: Note, wanted: (wishes: Wishes, role: Parameters<typeof roleHasPermission>[0]) => boolean): void {
  // A demo has nobody to tell
  if (config.mockMode) return;
  for (const row of getDb().prepare('SELECT * FROM push_devices').all() as Row[]) {
    const user = sessionUser(row.user_id);
    if (!user || user.disabled || !wanted(wishesSchema.parse(JSON.parse(row.wishes)), user.role)) continue;
    void sendTo(row.id, note).catch(report);
  }
}

/** News about an incident. The end of one comes without a sound, in the place of its beginning. */
export function pushIncident(incident: { id: number; severity: AlertSeverity }, note: Pick<Note, 'title' | 'body' | 'severity'>): void {
  sendWhere(
    { ...note, path: `/alerts/incidents/${incident.id}`, tag: `incident-${incident.id}`, quiet: note.severity === 'success' },
    (wishes, role) => roleHasPermission(role, 'notifications.view') && severityRank(incident.severity) >= severityRank(wishes.minSeverity),
  );
}

/** Something waits for somebody's yes. */
export function pushApproval(note: Pick<Note, 'title' | 'body' | 'path' | 'tag'>): void {
  sendWhere({ ...note, severity: 'info' }, (wishes, role) => wishes.approvals && roleHasPermission(role, 'runbooks.manage'));
}

const TEST_TAG = 'test';

/** Null when the push service took it, otherwise why not. */
export async function pushTest(userId: string, id: string): Promise<string | null> {
  if (!listDevices(userId).some((d) => d.id === id)) return 'This device is not registered any more. Turn notifications off and on again.';
  const outcome = await sendTo(id, { title: 'Nexora can reach you here', body: 'This is how an incident arrives.', path: '/settings?tab=account', tag: TEST_TAG, severity: 'info' });
  if (outcome.state === 'sent') return null;
  return outcome.state === 'gone' ? 'The browser has ended this registration. Turn notifications off and on again.' : outcome.why;
}
