import { closeDb } from '../db/database';
import { releaseLock } from './instanceLock';

/** Ends Nexora in good order: everything is in the database file, and the next one can start right away. */
export function shutDown(code = 0): never {
  try {
    closeDb();
    releaseLock();
  } catch (err) {
    console.error('[nexora] not everything was put away:', err instanceof Error ? err.message : err);
  }
  process.exit(code);
}

export function onStopSignals(): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => shutDown());
}

/** Docker, systemd and Kubernetes start it again. The answer to the request gets out before. */
export function restartSoon(): void {
  console.log('[nexora] restarting to bring back a copy');
  setTimeout(() => shutDown(), 1_000);
}
