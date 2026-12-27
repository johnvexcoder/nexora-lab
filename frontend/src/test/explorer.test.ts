import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignSlots,
  defaultHosts,
  EMPTY_SLOTS,
  escapeHtml,
  formatDelta,
  formatMetric,
  formatSlots,
  formatStep,
  isComparable,
  isolatedPoints,
  parseCustomWindow,
  parseSlots,
  toggleSlot,
} from '@/lib/explorer';
import { parseRange } from '@/store/timeRange';
import { routeShowsTimeRange, routeUsesTimeRange } from '@/lib/navigation';
import type { MetricSeries } from '@/types';

const series = (hostId: string, avg: number | null): MetricSeries => ({ hostId, name: hostId, values: [], stats: { min: avg, avg, max: avg, last: avg } });

describe('colour slots', () => {
  it('never repaints a host that stays plotted', () => {
    const first = assignSlots(EMPTY_SLOTS, ['a', 'b', 'c']);
    assert.deepEqual(first, ['a', 'b', 'c', null, null]);
    assert.deepEqual(assignSlots(first, ['d', 'c', 'a']), ['a', 'd', 'c', null, null]);
    const removed = toggleSlot(first, 'b');
    assert.deepEqual(removed, ['a', null, 'c', null, null]);
    assert.deepEqual(toggleSlot(removed, 'z'), ['a', 'z', 'c', null, null]);
  });

  it('stops at five hosts', () => {
    const full = assignSlots(EMPTY_SLOTS, ['a', 'b', 'c', 'd', 'e', 'f']);
    assert.deepEqual(full, ['a', 'b', 'c', 'd', 'e']);
    assert.equal(toggleSlot(full, 'f'), full);
  });

  it('survives a trip through the URL, gaps and odd names included', () => {
    for (const slots of [['a', null, 'node,1/x', null, null], [null, null, null, null, 'ü%2C'], EMPTY_SLOTS]) {
      const url = new URLSearchParams({ hosts: formatSlots(slots) }).toString();
      assert.deepEqual(parseSlots(new URLSearchParams(url).get('hosts')), slots);
    }
    assert.equal(parseSlots(null), null, 'no choice made yet');
    assert.deepEqual(parseSlots('a,a,%E0%A4%A,b,c,d,e'), ['a', null, null, 'b', 'c']);
  });

  it('refuses to compare against a sliver of history', () => {
    const with_ = (values: Array<number | null>) => ({ ...series('a', 1), values });
    const now = with_([1, 1, 1, 1]);
    assert.ok(isComparable(now, with_([2, 2, null, null])));
    assert.ok(!isComparable(now, with_([null, null, null, 2])));
    assert.ok(!isComparable(with_([null]), with_([null])));
  });

  it('starts with the busiest hosts, or the least available ones', () => {
    const all = [series('idle', 2), series('none', null), series('busy', 80), series('mid', 40)];
    assert.deepEqual(defaultHosts('cpu', all), ['busy', 'mid', 'idle']);
    assert.deepEqual(defaultHosts('up', all), ['idle', 'mid', 'busy']);
  });
});

describe('explorer formatting', () => {
  it('never rounds an outage up to full availability', () => {
    assert.equal(formatMetric('up', 99.999), '99.99%');
    assert.equal(formatMetric('up', 100), '100%');
    assert.equal(formatMetric('cpu', null), '—');
    assert.equal(formatMetric('netDown', 0.4), '0.4 Mb/s');
    assert.equal(formatMetric('netDown', 2500), '2.5 Gb/s');
  });

  it('signs changes and calls a tie a tie', () => {
    assert.equal(formatDelta('cpu', 42.4, 40), '+2.4 pts');
    assert.equal(formatDelta('temp', 48, 50.5), '−2.5 °C');
    assert.equal(formatDelta('cpu', 40.01, 40), 'no change');
    assert.equal(formatDelta('netUp', 0, 20), '−20 Mb/s');
    assert.equal(formatDelta('cpu', 0.5, 1), '−0.5 pts');
    assert.equal(formatDelta('cpu', null, 1), '—');
  });

  it('names bucket sizes', () => {
    assert.deepEqual([15_000, 120_000, 3 * 3_600_000, 86_400_000, 2 * 86_400_000].map(formatStep), ['15 s', '2 min', '3 h', '1 day', '2 days']);
  });

  it('marks points a line cannot show', () => {
    assert.deepEqual([...isolatedPoints([1, null, 2, 3, null, 4])], [0, 5]);
  });

  it('escapes host names for HTML tooltips', () => {
    assert.equal(escapeHtml(`<img src=x onerror="a('&')">`), '&lt;img src=x onerror=&quot;a(&#39;&amp;&#39;)&quot;&gt;');
  });
});

describe('time window in the URL', () => {
  it('accepts only complete, ordered windows', () => {
    assert.deepEqual(parseCustomWindow('1000', '61000'), { from: 1000, to: 61000 });
    for (const [a, b] of [['1000', null], ['61000', '1000'], ['x', '61000'], ['1000', '2000'], ['-5', '99999'], ['1.5', '99999']] as const) {
      assert.equal(parseCustomWindow(a, b), null);
    }
  });

  it('knows the long ranges and which routes read them', () => {
    assert.equal(parseRange('90d'), '90d');
    assert.equal(parseRange('2y'), null);
    assert.ok(routeUsesTimeRange('/explore') && !routeShowsTimeRange('/explore'));
    assert.ok(routeUsesTimeRange('/servers/pve0') && routeShowsTimeRange('/servers/pve0'));
    assert.ok(!routeUsesTimeRange('/servers'));
  });
});
