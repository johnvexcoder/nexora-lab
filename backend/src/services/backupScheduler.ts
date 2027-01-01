import { createBackup, type BackupType } from './backups';
import { getDb } from '../db/database';
import { getBoolSetting, getIntSetting, setSetting, getSetting } from '../security/settings';
import { notifyDispatcher } from './notifyDispatch';

/**
 * Auto-backup scheduler. Checks once per minute whether a scheduled backup is
 * due:
 *   daily   – every day at HH:MM
 *   weekly  – every Sunday at HH:MM
 *   monthly – on the 1st at HH:MM
 * One that was missed because Nexora wasn't running is made up for as soon as
 * it is, and one that failed is tried again every hour. The settings
 * `backup.last.<type>` say when the last one began, so the schedule survives
 * restarts without needing persistence in a table.
 */

const CHECK_INTERVAL_MS = 60_000;
const RETRY_MS = 60 * 60_000;

type Scheduled = Exclude<BackupType, 'manual'>;
const SCHEDULED: Scheduled[] = ['daily', 'weekly', 'monthly'];

/** The backups that failed: which one it was, and when it was last tried. */
const failed = new Map<Scheduled, { slot: number; triedAt: number }>();
let running: Promise<void> | null = null;

export function startBackupScheduler(): NodeJS.Timeout {
  const check = () => {
    runSchedule().catch((err) => console.error('[backup] schedule check failed:', err instanceof Error ? err.message : err));
  };
  const timer = setInterval(check, CHECK_INTERVAL_MS);
  timer.unref();
  check();
  return timer;
}

/** The latest moment, up to now, at which this backup should have been made. */
function latestSlot(type: Scheduled, now: number): number {
  const t = new Date(now);
  const day = { daily: t.getDate(), weekly: t.getDate() - t.getDay(), monthly: 1 }[type];
  const slot = new Date(t.getFullYear(), t.getMonth(), day, getIntSetting('backup.hour', 3), getIntSetting('backup.minute', 0));
  if (slot.getTime() > now) {
    if (type === 'monthly') slot.setMonth(slot.getMonth() - 1);
    else slot.setDate(slot.getDate() - (type === 'weekly' ? 7 : 1));
  }
  return slot.getTime();
}

/** When the last one began. Before the first one, when Nexora was set up: nothing was missed before that. */
function lastMade(type: Scheduled, now: number): number {
  const value = getSetting(`backup.last.${type}`);
  // Older versions wrote down the day only
  const at = value.length === 10 ? Math.min(Date.parse(`${value}T23:59:59Z`), now) : Date.parse(value);
  // The clock was wrong back then
  if (at > now) return 0;
  if (!Number.isNaN(at)) return at;
  return (getDb().prepare('SELECT MIN(created_at) AS at FROM users').get() as { at: number | null }).at ?? 0;
}

/** A large database can take longer than the time between two checks. */
export function runSchedule(now = Date.now()): Promise<void> {
  running ??= makeDue(now).finally(() => {
    running = null;
  });
  return running;
}

async function makeDue(now: number): Promise<void> {
  if (!getBoolSetting('backup.enabled')) return;
  for (const type of SCHEDULED) {
    const slot = latestSlot(type, now);
    if (lastMade(type, now) >= slot) continue;
    const before = failed.get(type);
    const again = before?.slot === slot;
    if (again && now - before.triedAt < RETRY_MS) continue;
    try {
      await createBackup(type, `scheduled ${type} backup`);
      setSetting(`backup.last.${type}`, new Date(now).toISOString());
      failed.delete(type);
    } catch (err) {
      failed.set(type, { slot, triedAt: now });
      // One message and one line in the list, however often it fails
      if (again) forgetEarlierFailures(type, slot);
      else notifyDispatcher.notifyBackupFailure(type, err instanceof Error ? err.message : String(err));
    }
  }
}

function forgetEarlierFailures(type: Scheduled, since: number): void {
  getDb()
    .prepare(
      `DELETE FROM backups WHERE type = @type AND status = 'failed' AND created_at >= @since
         AND rowid < (SELECT MAX(rowid) FROM backups WHERE type = @type AND status = 'failed')`,
    )
    .run({ type, since });
}

export function backupStatus(): {
  enabled: boolean;
  hour: number;
  minute: number;
  retention: { daily: number; weekly: number; monthly: number };
  lastRun: string | null;
} {
  return {
    enabled: getBoolSetting('backup.enabled'),
    hour: getIntSetting('backup.hour', 3),
    minute: getIntSetting('backup.minute', 0),
    retention: {
      daily: getIntSetting('backup.retentionDaily', 7),
      weekly: getIntSetting('backup.retentionWeekly', 4),
      monthly: getIntSetting('backup.retentionMonthly', 12),
    },
    lastRun: getSetting('backup.last.daily').slice(0, 10) || null,
  };
}
