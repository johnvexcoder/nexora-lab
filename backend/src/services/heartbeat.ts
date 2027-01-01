import { config } from '../config';
import { getDb } from '../db/database';
import { guardedRequest, whyNot } from '../security/outbound';
import { getSetting, setSetting } from '../security/settings';

/**
 * Tells a service outside that Nexora is alive. When that stops, the service
 * sends a message: about its own death, Nexora can't.
 */

const EVERY_MS = 60_000;
let state: { okAt: number | null; error: string | null } = { okAt: null, error: null };

export function heartbeatStatus(): { set: boolean; host: string | null; okAt: number | null; error: string | null } {
  if (config.mockMode) return { set: true, host: 'hc-ping.com', okAt: Math.floor(Date.now() / EVERY_MS) * EVERY_MS, error: null };
  const url = getSetting('heartbeat.url');
  // The rest of the address is as good as a password
  return { set: url !== '', host: url ? new URL(url).host : null, ...state };
}

/** Returns why it doesn't work, or null. */
export async function beat(address = getSetting('heartbeat.url')): Promise<string | null> {
  const url = new URL(address);
  try {
    // No sign of life if the heart of it doesn't work
    getDb().prepare('SELECT 1 FROM settings LIMIT 1').get();
    const { status } = await guardedRequest(url);
    return status < 300 ? null : `${url.host} answered ${status}.`;
  } catch (err) {
    return whyNot(err, url.host);
  }
}

export function setHeartbeat(url: string): void {
  setSetting('heartbeat.url', url);
  state = { okAt: url ? Date.now() : null, error: null };
}

export function startHeartbeat(): void {
  if (config.mockMode) return;
  const go = async () => {
    const url = getSetting('heartbeat.url');
    if (!url) return;
    const error = await beat(url);
    if (error && !state.error) console.warn(`[heartbeat] ${error}`);
    state = error ? { ...state, error } : { okAt: Date.now(), error: null };
  };
  const safely = () => void go().catch((err) => console.error('[heartbeat]', err instanceof Error ? err.message : err));
  setInterval(safely, EVERY_MS).unref();
  safely();
}
