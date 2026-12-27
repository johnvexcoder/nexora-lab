import { config } from '../config';
import { getDb } from '../db/database';
import { markIntegrationError, markIntegrationOk } from '../services/integrations';
import { alertsChanged } from './changes';
import { DeliveryError, listChannels, send, type Channel, type Message } from './channels';

/**
 * Messages on their way out. They wait in the database, so neither a restart
 * nor an internet outage loses one, and each channel gets them in order.
 */

const MIN = 60_000;
const RETRY_MS = [15_000, 30_000, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN];
/** Older than this, a message would only confuse. */
const GIVE_UP_MS = 24 * 60 * MIN;
/** Most services allow about one message a second. */
const GAP_MS = 1_000;
const POLL_MS = 5_000;

interface DeliveryRow {
  id: number;
  channel_id: string;
  incident_id: number | null;
  event: Message['event'];
  message: string;
  attempts: number;
  next_at: number;
  created_at: number;
}

export function enqueue(channel: Pick<Channel, 'id'>, message: Message, incidentId: number | null, now = Date.now()): void {
  getDb()
    .prepare('INSERT INTO alert_deliveries (channel_id, incident_id, event, message, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(channel.id, incidentId, message.event, JSON.stringify(message), now, now);
  kick();
}

/** Something about Nexora itself, for the channels that asked for that. */
export function announceSystem(title: string, text: string, severity: Message['severity']): void {
  // A demo has nobody to tell
  if (config.mockMode) return;
  for (const channel of listChannels()) {
    if (channel.enabled && channel.route.system) enqueue(channel, { event: 'system', severity, title, text, at: Date.now() }, null);
  }
}

const busy = new Map<string, Promise<void>>();

/** Send everything that is due. Resolves when nothing is left to do for now. */
export async function deliverDue(): Promise<void> {
  const due = getDb().prepare(`SELECT DISTINCT channel_id AS id FROM alert_deliveries WHERE status = 'pending' AND next_at <= ?`).all(Date.now()) as Array<{ id: string }>;
  await Promise.all(
    due.map(({ id }) => {
      if (!busy.has(id)) busy.set(id, work(id).finally(() => busy.delete(id)));
      return busy.get(id);
    }),
  );
}

async function work(channelId: string): Promise<void> {
  const db = getDb();
  const finish = (row: DeliveryRow, status: 'sent' | 'failed', error: string | null) => {
    db.prepare('UPDATE alert_deliveries SET status = ?, attempts = attempts + 1, done_at = ?, error = ? WHERE id = ?').run(status, Date.now(), error, row.id);
    alertsChanged();
  };

  for (let first = true; ; first = false) {
    const row = db.prepare(`SELECT * FROM alert_deliveries WHERE channel_id = ? AND status = 'pending' ORDER BY id LIMIT 1`).get(channelId) as DeliveryRow | undefined;
    // One that has to wait holds up the rest: news in the wrong order is worse than late news
    if (!row || row.next_at > Date.now()) return;
    if (!first && !config.mockMode) await new Promise((resolve) => setTimeout(resolve, GAP_MS));

    const channel = listChannels().find((c) => c.id === channelId);
    if (!channel?.enabled) {
      finish(row, 'failed', channel ? 'the channel was switched off' : 'the channel was removed');
      continue;
    }
    try {
      await send(channel, JSON.parse(row.message) as Message);
      finish(row, 'sent', null);
      if (!channel.builtIn) markIntegrationOk(channelId);
    } catch (err) {
      const e = err instanceof DeliveryError ? err : new DeliveryError('failed unexpectedly', true);
      if (e !== err) console.error('[alerts] delivery failed:', err instanceof Error ? err.message : err);
      if (!channel.builtIn) markIntegrationError(channelId, e.message);
      const wait = e.retryAfterMs ? Math.min(e.retryAfterMs, 60 * MIN) : RETRY_MS[Math.min(row.attempts, RETRY_MS.length - 1)];
      if (e.permanent || Date.now() + wait - row.created_at > GIVE_UP_MS) finish(row, 'failed', e.message);
      else db.prepare('UPDATE alert_deliveries SET attempts = attempts + 1, next_at = ?, error = ? WHERE id = ?').run(Date.now() + wait, e.message, row.id);
    }
  }
}

let timer: NodeJS.Timeout | null = null;

function kick(): void {
  if (timer) void deliverDue();
}

export function startDelivery(): void {
  if (timer) return;
  timer = setInterval(kick, POLL_MS);
  timer.unref();
  kick();
}

/** Try a channel right now, past the queue. Returns what went wrong, or null. */
export async function sendTest(channel: Channel): Promise<string | null> {
  try {
    await send(channel, {
      event: 'test', severity: 'info', title: 'Test from Nexora',
      text: 'This channel works. Alerts will arrive here.', at: Date.now(),
    });
    if (!channel.builtIn && !config.mockMode) markIntegrationOk(channel.id);
    return null;
  } catch (err) {
    if (!(err instanceof DeliveryError)) throw err;
    if (!channel.builtIn) markIntegrationError(channel.id, err.message);
    return err.message;
  }
}

/** When a channel without a row of its own last worked, or didn't. */
export function lastOutcome(channelId: string): Pick<Channel, 'lastSuccessAt' | 'lastErrorAt' | 'lastError'> {
  const last = (status: string) =>
    getDb().prepare('SELECT done_at, error FROM alert_deliveries WHERE channel_id = ? AND status = ? ORDER BY id DESC LIMIT 1').get(channelId, status) as { done_at: number; error: string | null } | undefined;
  const [sent, failed] = [last('sent'), last('failed')];
  const broken = failed && (!sent || failed.done_at > sent.done_at);
  return { lastSuccessAt: sent?.done_at ?? null, lastErrorAt: broken ? failed.done_at : null, lastError: broken ? failed.error : null };
}

export function pendingByChannel(): Map<string, number> {
  const rows = getDb().prepare(`SELECT channel_id, COUNT(*) AS n FROM alert_deliveries WHERE status = 'pending' GROUP BY channel_id`).all() as Array<{ channel_id: string; n: number }>;
  return new Map(rows.map((r) => [r.channel_id, r.n]));
}
