import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { deriveKey, getEncryptionKey } from '../security/secrets';
import { restoreBackup } from '../services/backups';
import { checkBackup } from '../services/checkBackup';
import { fetchCopy, placeKey, usable } from './recovery';
import { openRemote } from './remotes';
import { copyKey, labId, secretsOf, type Storage } from './store';

/**
 * Going back to a copy, from the settings page. The database can't be replaced
 * while it is in use, so the copy is fetched, checked and laid out here, and
 * takes its place when Nexora starts the next time.
 */

const dir = () => path.join(config.dataDir, 'bring-back');
const at = (name: string) => path.join(dir(), name);

export const envKey = (): Buffer | null => (process.env.SECRET_ENCRYPTION_KEY ? deriveKey(process.env.SECRET_ENCRYPTION_KEY) : null);

/** Throws if the copy can't be used. Nothing has changed then. */
export async function layOut(s: Storage, name: string): Promise<void> {
  fs.rmSync(dir(), { recursive: true, force: true });
  fs.mkdirSync(dir(), { mode: 0o700 });
  try {
    const remote = openRemote(s.kind, s.config, secretsOf(s.id), labId());
    const copies = usable(await remote.list());
    const copy = copies.find((c) => c.name === name);
    if (!copy) throw new Error('This copy is not there any more.');
    const { secretsKey } = await fetchCopy(remote, copies, copy, copyKey(), at('homelab.db'));
    checkBackup(at('homelab.db'));
    if (envKey() && !secretsKey.equals(getEncryptionKey())) throw new Error('This copy is from before SECRET_ENCRYPTION_KEY was changed. Bring it back with dashboardctl, as described in PRODUCTION.md.');
    fs.writeFileSync(at('secrets.key'), secretsKey, { mode: 0o600 });
    // Last, so that only a complete one counts
    fs.writeFileSync(at('ready'), name);
  } catch (err) {
    fs.rmSync(dir(), { recursive: true, force: true });
    throw err;
  }
}

/** Before the database is opened. Whatever happens, it is tried once only. */
export function finishBringBack(): void {
  if (!fs.existsSync(dir())) return;
  try {
    if (!fs.existsSync(at('ready'))) return;
    const name = fs.readFileSync(at('ready'), 'utf8');
    fs.rmSync(at('ready'));
    placeKey(fs.readFileSync(at('secrets.key')), envKey());
    const result = restoreBackup(at('homelab.db'));
    console.log(`[copies] ${result.restored ? `this is ${name} now` : 'the copy was not brought back'}: ${result.message}`);
  } catch (err) {
    console.error('[copies] the copy was not brought back:', err instanceof Error ? err.message : err);
  } finally {
    fs.rmSync(dir(), { recursive: true, force: true });
  }
}
