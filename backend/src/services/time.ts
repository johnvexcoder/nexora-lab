/**
 * Format a timestamp as YYYY-MM-DD HH:mm:ss in the server's local timezone.
 * Single canonical format for all notification messages.
 */
export function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Format an elapsed duration in ms as e.g. "4m 46s" or "2h 03m" or "45s". */
export function fmtDuration(fromMs: number, toMs: number): string {
  const s = Math.max(0, Math.floor((toMs - fromMs) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}
