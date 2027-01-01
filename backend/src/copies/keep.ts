import type { Named } from './format';

/** Which copies a storage keeps. */
export interface Keep {
  /** Every copy from the last so many hours. */
  allHours: number;
  /** Then the last one of each day, for so many days. */
  days: number;
  /** Never more than this many. 0 means no limit. */
  most: number;
}

const HOUR = 3_600_000;
const dayOf = (at: number) => new Date(at).toLocaleDateString('en-CA');

/**
 * Which files can go. Days without a copy don't count, and hours are counted
 * from the newest copy: a clock that is wrong, or a lab that was off for two
 * months, must not make all the old copies look expired.
 */
export function expired(items: Named[], keep: Keep, now: number): Named[] {
  const all = items.filter((i) => !i.part).sort((a, b) => b.at - a.at);
  const copies = all.filter((c) => c.at <= now + HOUR);
  // From a day when the clock was ahead, or it is behind now. Either way nobody knows their age.
  const kept = new Set<Named>(all.filter((c) => c.at > now + HOUR));
  const days = new Set<string>();
  for (const copy of copies) {
    const day = dayOf(copy.at);
    if (copies[0].at - copy.at < keep.allHours * HOUR || (!days.has(day) && days.size < keep.days)) kept.add(copy);
    days.add(day);
  }
  if (copies.length > 0) kept.add(copies[0]);
  if (keep.most > 0 && copies.length > 0) for (const copy of [...kept].sort((a, b) => b.at - a.at).slice(keep.most)) kept.delete(copy);
  // What they build on has to stay, however old
  const bases = new Set([...kept].map((c) => c.base));
  return items.filter((i) => (i.part ? now - i.at > 24 * HOUR : !kept.has(i) && !bases.has(i.id)));
}
