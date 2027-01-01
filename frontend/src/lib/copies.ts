import type { CopyPlan, CopySizes, CopyStorage, StorageKind } from '@/types/copies';

export const STORAGE_LABEL: Record<StorageKind, string> = {
  folder: 'Folder or mounted NAS',
  s3: 'Cloud storage (S3)',
  webdav: 'WebDAV',
  sftp: 'SFTP',
};

export const DEFAULT_PLAN: CopyPlan = { everySeconds: 600, keep: { allHours: 24, days: 30, most: 0 }, testDays: 7 };

export const UNITS = [
  { seconds: 1, one: 'second', many: 'seconds' },
  { seconds: 60, one: 'minute', many: 'minutes' },
  { seconds: 3_600, one: 'hour', many: 'hours' },
  { seconds: 86_400, one: 'day', many: 'days' },
] as const;

/** The largest unit that says it in a whole number: 5400 seconds are 90 minutes. */
export function inUnit(seconds: number): { amount: number; unit: number } {
  const unit = [...UNITS].reverse().find((u) => seconds % u.seconds === 0 && seconds >= u.seconds) ?? UNITS[0];
  return { amount: seconds / unit.seconds, unit: unit.seconds };
}

export function describeEvery(seconds: number): string {
  const { amount, unit } = inUnit(seconds);
  const { one, many } = UNITS.find((u) => u.seconds === unit)!;
  return amount === 1 ? `every ${one}` : `every ${amount} ${many}`;
}

export function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1_000 && i < units.length - 1) {
    n /= 1_024;
    i++;
  }
  return `${i < 2 || n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

/** What a storage holds once it has been in use for as long as it keeps copies. */
export function estimate(plan: CopyPlan, sizes: CopySizes): { count: number; bytes: number } {
  const change = sizes.change ?? sizes.full / 10;
  const most = plan.keep.most || Infinity;
  const recent = Math.min(most, Math.max(1, Math.floor((plan.keep.allHours * 3_600) / plan.everySeconds)));
  const older = Math.min(most - recent, Math.max(0, plan.keep.days - Math.ceil(plan.keep.allHours / 24)));
  // One full copy a day, and the one before for what still builds on it
  const fulls = Math.ceil((recent * plan.everySeconds) / 86_400) + 1;
  return { count: recent + older, bytes: recent * change + fulls * sizes.full + older * (sizes.full + change) };
}

/** When making copies would take more than a quarter of the time. */
export function tooOften(plan: CopyPlan, sizes: CopySizes): boolean {
  return sizes.tookMs > plan.everySeconds * 250;
}

export type StorageHealth = 'paused' | 'working' | 'failing' | 'untested' | 'good' | 'waiting';

export function healthOf(s: Pick<CopyStorage, 'enabled' | 'busy' | 'state'>): StorageHealth {
  if (!s.enabled) return 'paused';
  if (s.busy) return 'working';
  if (s.state.error) return 'failing';
  if (s.state.testError) return 'untested';
  return s.state.okAt ? 'good' : 'waiting';
}
