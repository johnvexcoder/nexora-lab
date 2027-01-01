import { parentPort, workerData } from 'node:worker_threads';
import { checkBackup } from '../services/checkBackup';

/** Checking a large database takes seconds in which nothing else would get done, so it has a thread of its own. */
try {
  checkBackup((workerData as { file: string }).file);
  parentPort!.postMessage(null);
} catch (err) {
  parentPort!.postMessage(err instanceof Error ? err.message : String(err));
}
