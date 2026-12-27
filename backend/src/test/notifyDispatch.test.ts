import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fmtTime, fmtDuration } from '../services/time';

/* ------------------------------------------------------------------ */
/* Timestamp format — canonical YYYY-MM-DD HH:mm:ss, zero-padded      */
/* ------------------------------------------------------------------ */

test('fmtTime renders YYYY-MM-DD HH:mm:ss with zero padding', () => {
  const ms = new Date(2026, 7, 24, 18, 42, 7).getTime(); // local 2026-08-24 18:42:07
  assert.equal(fmtTime(ms), '2026-08-24 18:42:07');
});

test('fmtTime pads single-digit months, days, hours', () => {
  const ms = new Date(2026, 0, 5, 3, 4, 9).getTime(); // 2026-01-05 03:04:09
  assert.equal(fmtTime(ms), '2026-01-05 03:04:09');
});

/* ------------------------------------------------------------------ */
/* Duration formatting                                                 */
/* ------------------------------------------------------------------ */

test('fmtDuration formats seconds under a minute', () => {
  assert.equal(fmtDuration(0, 45_000), '45s');
});

test('fmtDuration formats minutes and seconds', () => {
  // 4m 46s
  assert.equal(fmtDuration(0, (4 * 60 + 46) * 1000), '4m 46s');
});

test('fmtDuration formats hours', () => {
  assert.equal(fmtDuration(0, (2 * 3600 + 3 * 60) * 1000), '2h 03m');
});

test('fmtDuration clamps negative elapsed to zero', () => {
  assert.equal(fmtDuration(10_000, 0), '0s');
});
