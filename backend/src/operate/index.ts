import type { MetricsProvider } from '../providers/types';
import { Hosts } from './hosts';
import { checkForUpdates, startOperations } from './operations';
import { watchOperators } from './operators';
import { prepareBooks } from './runbooks';
import { RunEngine } from './runs';
import { startTerminals } from './terminal';

/** Actions, runbooks, updates and terminals: everything that changes something on a host. */
export function startOperate(provider: MetricsProvider): void {
  const hosts = () => new Hosts(provider);
  prepareBooks();
  startOperations(hosts);
  startTerminals();
  watchOperators();
  new RunEngine(provider).start();
  // Hosts need a moment to introduce themselves
  setInterval(() => checkForUpdates(hosts()), 60_000).unref();
}
