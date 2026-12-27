import type { Notification } from '../types';
import type { NotificationsProvider } from './types';
import {
  getNotifications,
  getUnreadCount,
  insertNotification,
  markNotificationsRead,
  markAllNotificationsRead,
  purgeSeedNotifications,
} from '../db/database';
import { SEED_NOTIFICATIONS } from '../mock-data/notifications';
import { config } from '../config';

/**
 * The notification feed, backed by SQLite. A demo starts with a few examples;
 * live notifications flow in via `ingest`.
 */
export class MockNotificationsProvider implements NotificationsProvider {
  constructor() {
    if (config.mockMode) this.seedIfEmpty();
    else purgeSeedNotifications();
  }

  private seedIfEmpty(): void {
    const existing = getNotifications(1);
    if (existing.length > 0) return;

    const seed = SEED_NOTIFICATIONS.map((n) => ({ ...n }));
    for (const n of seed) {
      this.ingest(n);
    }
  }

  ingest(n: Notification): void {
    insertNotification({
      id: n.id,
      title: n.title,
      message: n.message,
      severity: n.severity,
      timestamp: n.timestamp,
      read: n.read ? 1 : 0,
      server_id: n.serverId ?? null,
      incident_id: n.incidentId ?? null,
    });
  }

  list(limit: number, offset = 0): Notification[] {
    return getNotifications(limit, offset).map((r) => ({
      id: r.id,
      title: r.title,
      message: r.message,
      severity: r.severity as Notification['severity'],
      timestamp: r.timestamp,
      read: r.read === 1,
      serverId: r.server_id ?? undefined,
      incidentId: r.incident_id ?? undefined,
    }));
  }

  unreadCount(): number {
    return getUnreadCount();
  }

  markRead(ids: string[]): void {
    markNotificationsRead(ids);
  }

  markAllRead(): void {
    markAllNotificationsRead();
  }
}
