import type { Notification } from '../types';

/**
 * Shared notification bus — lets any module (agent routes, providers, alerts)
 * put something in the notification feed and on open dashboards. Messages to
 * phones and chats go through src/alerts.
 *
 * Wiring happens once in bootstrap() via registerNotificationBus().
 */
type IngestFn = (n: Notification) => void;
type WsFn = (items: Notification[]) => void;

let ingestFn: IngestFn | null = null;
let wsFn: WsFn | null = null;

/** Wire the bus to the active providers. Called once during bootstrap. */
export function registerNotificationBus(ingest: IngestFn, broadcast: WsFn): void {
  ingestFn = ingest;
  wsFn = broadcast;
}

/** Safe to call before wiring — notifications are dropped silently until then. */
export function dispatchNotification(n: Notification): void {
  ingestFn?.(n);
  wsFn?.([n]);
}
