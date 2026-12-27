import { config } from '../config';
import type { MetricsProvider } from '../providers/types';
import { dayOf, digestIfDue, getDigest, makeDigest } from './digest';
import { summariseNew } from './writer';

const EVERY_MS = 60_000;

/** Summaries and the daily digest. Both do nothing until somebody switches them on. */
export function startWriting(provider: MetricsProvider): void {
  const report = (what: string) => (err: unknown) => console.error(`[ai] ${what} failed:`, err instanceof Error ? err.message : err);
  if (config.mockMode) {
    // The demo has one to look at
    if (!getDigest(dayOf(Date.now()))) void makeDigest(provider).catch(report('the demo digest'));
    return;
  }
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    void Promise.allSettled([digestIfDue(provider).catch(report('the digest')), summariseNew(provider).catch(report('summaries'))]).finally(() => (busy = false));
  }, EVERY_MS).unref();
}
