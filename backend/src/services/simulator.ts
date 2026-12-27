import { TelemetryEngine } from '../telemetry/engine';
import { NotificationGenerator } from '../telemetry/notification-generator';
import type { MetricSnapshot, Notification } from '../types';
import { config } from '../config';

export type TickListener = (snapshots: MetricSnapshot[]) => void;
export type NotificationListener = (notifications: Notification[]) => void;

/**
 * Wires the mock engine + notification generator together and runs the live
 * loop. In real-integration mode this module stays; only the
 * engine internals get replaced by API-backed providers.
 */
export class Simulator {
  readonly engine: TelemetryEngine;
  readonly notificationGenerator = new NotificationGenerator();

  private tickListeners: TickListener[] = [];
  private notificationListeners: NotificationListener[] = [];
  private interval: NodeJS.Timeout | null = null;
  private lastTickAt = Date.now();

  constructor() {
    this.engine = new TelemetryEngine();
  }

  onTick(listener: TickListener): void {
    this.tickListeners.push(listener);
  }

  onNotifications(listener: NotificationListener): void {
    this.notificationListeners.push(listener);
  }

  start(): void {
    if (this.interval) return;
    this.interval = setInterval(() => {
      const now = Date.now();
      const elapsedSec = Math.max(1, (now - this.lastTickAt) / 1000);
      this.lastTickAt = now;

      const snapshots = this.engine.tick(elapsedSec);

      // Derive notifications from the new telemetry.
      const notifications = this.notificationGenerator.generate(snapshots, now);

      this.tickListeners.forEach((l) => l(snapshots));
      if (notifications.length > 0) {
        this.notificationListeners.forEach((l) => l(notifications));
      }
    }, config.telemetryIntervalMs);

    // Don't hold the process open in tests/scripts.
    if (typeof this.interval.unref === 'function') this.interval.unref();
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }
}
