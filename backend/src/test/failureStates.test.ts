import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fmtTime, fmtDuration } from '../services/time.js';

describe('failure states', () => {
  describe('fmtTime formatting', () => {
    it('pads month/day/hour/minute/second with zeros', () => {
      // 2026-01-05 03:07:09
      const ts = new Date(2026, 0, 5, 3, 7, 9).getTime();
      assert.equal(fmtTime(ts), '2026-01-05 03:07:09');
    });

    it('handles midnight', () => {
      const ts = new Date(2026, 11, 31, 0, 0, 0).getTime();
      assert.equal(fmtTime(ts), '2026-12-31 00:00:00');
    });

    it('handles end-of-day', () => {
      const ts = new Date(2026, 5, 15, 23, 59, 59).getTime();
      assert.equal(fmtTime(ts), '2026-06-15 23:59:59');
    });
  });

  describe('fmtDuration edge cases', () => {
    it('formats 0 seconds', () => {
      assert.equal(fmtDuration(1000, 1000), '0s');
    });

    it('formats negative as 0s', () => {
      assert.equal(fmtDuration(5000, 1000), '0s');
    });

    it('formats exactly 1 minute', () => {
      assert.equal(fmtDuration(0, 60_000), '1m 0s');
    });

    it('formats exactly 1 hour', () => {
      assert.equal(fmtDuration(0, 3_600_000), '1h 00m');
    });

    it('formats mixed units', () => {
      assert.equal(fmtDuration(0, 3_661_000), '1h 01m');
    });

    it('formats large durations', () => {
      assert.equal(fmtDuration(0, 7_200_000), '2h 00m');
    });
  });
});
