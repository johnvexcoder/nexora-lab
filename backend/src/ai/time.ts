/** Times as people and models write them, in the time zone of whoever asks. */

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 };

function parts(ts: number, timeZone: string): Record<string, string> {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return Object.fromEntries(format.formatToParts(ts).map((p) => [p.type, p.value]));
}

/** `2026-12-28 07:05:09` */
export function writeTime(ts: number, timeZone: string): string {
  const p = parts(ts, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

const offsetAt = (ts: number, timeZone: string): number => {
  const p = parts(ts, timeZone);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ts / 1_000) * 1_000;
};

/** Reads `2026-12-27 22:00`, the same with an offset, `6h ago` and `now`. Null when it is none of them. */
export function readTime(text: string, timeZone: string, now: number): number | null {
  const t = text.trim();
  if (/^now$/i.test(t)) return now;
  const ago = /^-?\s*(\d{1,5})\s*(m|h|d|w)\w*(?:\s+ago)?$/i.exec(t);
  if (ago) return now - Number(ago[1]) * UNITS[ago[2].toLowerCase()];
  const at = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d)(:\d\d)?(?:\.\d+)?\s*(Z|[+-]\d\d:?\d\d)?)?$/i.exec(t);
  if (!at) return null;
  const [, day, clock = '00:00', seconds = ':00', zone] = at;
  const utc = Date.parse(`${day}T${clock}${seconds}Z`);
  if (Number.isNaN(utc)) return null;
  if (zone) return Date.parse(`${day}T${clock}${seconds}${/^z$/i.test(zone) ? 'Z' : zone.replace(/^([+-]\d\d)(\d\d)$/, '$1:$2')}`);
  // The offset at the time itself, which near a clock change is not the one of the first guess
  const first = utc - offsetAt(utc, timeZone);
  return utc - offsetAt(first, timeZone);
}
