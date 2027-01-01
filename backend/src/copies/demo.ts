import { getDb } from '../db/database';
import { setSetting } from '../security/settings';
import { listStorages, noteState, planSchema, saveStorage, type State, type StorageInput } from './store';

/** Three storages for the demo, one of them in trouble. Nothing is copied anywhere. */

const MB = 1024 * 1024;
const HOUR = 3_600_000;
const SIZES = { database: 212 * MB, full: 61 * MB, change: 4 * MB, tookMs: 1_900 };

const DEMO: Array<{ input: Pick<StorageInput, 'name' | 'kind' | 'config'> & { plan: object }; secrets: Record<string, string>; state: State }> = [
  { input: { name: 'NAS in the hallway', kind: 'folder', config: { path: '/backups/nas' }, plan: {} }, secrets: {}, state: { count: 173, bytes: 2_460 * MB } },
  { input: { name: 'Google Cloud', kind: 's3', config: { endpoint: 'https://storage.googleapis.com', region: 'auto', bucket: 'homelab-nexora', folder: '', accessKeyId: 'GOOG1EXAMPLE' }, plan: { everySeconds: 21_600, keep: { allHours: 48, days: 90, most: 0 }, testDays: 30 } }, secrets: { secretAccessKey: 'demo' }, state: { count: 96, bytes: 5_920 * MB } },
  { input: { name: 'NAS in the garage', kind: 'sftp', config: { host: 'nas2.lan', port: 22, username: 'nexora', folder: '/volume1/backup' }, plan: { everySeconds: 3_600 } }, secrets: { privateKey: 'demo' }, state: { count: 52, bytes: 2_110 * MB, error: "The server can't be reached." } },
];

export function seedDemoStorages(now = Date.now()): void {
  if (listStorages().length > 0) return;
  getDb().transaction(() => {
    for (const { input, secrets, state } of DEMO) {
      const plan = planSchema.parse(input.plan);
      saveStorage({ ...input, secrets: {}, enabled: true, plan }, { config: input.config, secrets }, { ...state, oldestAt: now - plan.keep.days * 24 * HOUR, testedAt: now - 2 * 24 * HOUR, ...(state.error && { okAt: now - 5 * HOUR, newestAt: now - 5 * HOUR, errorAt: now }) }, undefined, now);
    }
    setSetting('copies.sizes', JSON.stringify(SIZES));
  })();
}

export function demoCopies(now = Date.now()): void {
  for (const { id, plan, state, enabled } of listStorages()) {
    const at = Math.floor(now / (plan.everySeconds * 1_000)) * plan.everySeconds * 1_000;
    if (enabled && !state.error && state.okAt !== at) noteState(id, { triedAt: at, okAt: at, newestAt: at });
  }
}
