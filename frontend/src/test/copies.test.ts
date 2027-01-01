import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PLAN, describeEvery, estimate, formatSize, healthOf, inUnit, tooOften } from '../lib/copies';

const MB = 1024 * 1024;
const sizes = { database: 200 * MB, full: 60 * MB, change: 2 * MB, tookMs: 4_000 };

describe('copies', () => {
  it('says how often in the words one would use', () => {
    assert.equal(describeEvery(30), 'every 30 seconds');
    assert.equal(describeEvery(60), 'every minute');
    assert.equal(describeEvery(5_400), 'every 90 minutes');
    assert.equal(describeEvery(86_400), 'every day');
    assert.deepEqual(inUnit(600), { amount: 10, unit: 60 });
  });

  it('estimates what a storage will hold', () => {
    const normal = estimate(DEFAULT_PLAN, sizes);
    assert.equal(normal.count, 144 + 29);
    // 144 small ones, 2 full ones, and 29 days with a full and a small one
    assert.equal(normal.bytes, (144 * 2 + 2 * 60 + 29 * 62) * MB);
    assert.equal(estimate({ ...DEFAULT_PLAN, keep: { allHours: 24, days: 30, most: 10 } }, sizes).count, 10);
    assert.equal(estimate({ ...DEFAULT_PLAN, keep: { allHours: 0, days: 0, most: 0 } }, sizes).count, 1);
  });

  it('warns when copying would hardly ever stop', () => {
    assert.equal(tooOften({ ...DEFAULT_PLAN, everySeconds: 30 }, sizes), false);
    assert.equal(tooOften({ ...DEFAULT_PLAN, everySeconds: 30 }, { ...sizes, tookMs: 9_000 }), true);
  });

  it('puts the worst first', () => {
    const at = { enabled: true, busy: null, state: {} };
    assert.equal(healthOf(at), 'waiting');
    assert.equal(healthOf({ ...at, state: { okAt: 1 } }), 'good');
    assert.equal(healthOf({ ...at, state: { okAt: 1, testError: 'x' } }), 'untested');
    assert.equal(healthOf({ ...at, state: { okAt: 1, testError: 'x', error: 'y' } }), 'failing');
    assert.equal(healthOf({ ...at, busy: 'copy', state: { error: 'y' } }), 'working');
    assert.equal(healthOf({ ...at, enabled: false, state: { error: 'y' } }), 'paused');
  });

  it('writes sizes that are easy to read', () => {
    assert.deepEqual([0, 900, 52_480, 2.44 * 1024 * MB, 173 * MB].map(formatSize), ['0 B', '900 B', '51 KB', '2.4 GB', '173 MB']);
  });
});
