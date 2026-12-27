import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  alertLogsLink,
  describeCondition,
  describeEntry,
  describeHosts,
  describeMuteTime,
  describeRepeat,
  describeRoute,
  evidenceMetric,
  formatMoment,
  formatSpan,
  logQueryOf,
  metricLink,
  notificationPath,
  scopeHosts,
  scopeOf,
  scopeReady,
  startCondition,
  suggestName,
  windowAround,
} from '@/lib/alerts';
import { alignBand, parseCustomWindow, parseSlots, usualGrid } from '@/lib/explorer';
import type { IncidentAlert } from '@/types/alerts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NAMES = new Map([['a', 'nas01'], ['b', 'web01'], ['c', 'pve01'], ['d', 'pihole']]);

function alert(over: Partial<IncidentAlert> = {}): IncidentAlert {
  return {
    id: 1, ruleId: 'r', rule: 'High CPU', host: { key: 'a', id: 'srv-a', name: 'nas01' }, resource: '', severity: 'warning', summary: 'CPU above 90% for 5 minutes', value: 95,
    startedAt: 0, firedAt: 0, resolvedAt: null, resolution: null, kind: 'metric', metric: 'cpu', limit: 90, query: null, ...over,
  };
}

describe('alert rules in words', () => {
  it('describes every kind of condition', () => {
    assert.equal(describeCondition({ kind: 'metric', metric: 'cpu', op: 'above', value: 90, minutes: 5 }), 'CPU above 90% for 5 minutes');
    assert.equal(describeCondition({ kind: 'metric', metric: 'temp', op: 'above', value: 80, minutes: 60 }), 'Temperature above 80 °C for 1 hour');
    assert.equal(describeCondition({ kind: 'metric', metric: 'load', op: 'below', value: 0.5, minutes: 1 }), 'Load below 0.5 for 1 minute');
    assert.equal(describeCondition({ kind: 'absence', subject: 'host', containers: '', minutes: 2 }), 'No contact for 2 minutes');
    assert.equal(describeCondition({ kind: 'absence', subject: 'container', containers: 'postgres', minutes: 90 }), 'Container postgres not running for 1 h 30 min');
    assert.equal(describeCondition({ kind: 'log', query: 'x', op: 'atLeast', count: 1, minutes: 5 }), 'At least 1 matching line in 5 minutes');
    assert.equal(describeCondition({ kind: 'log', query: 'x', op: 'fewerThan', count: 1, minutes: 1_440 }), 'No matching line in 24 hours');
    assert.equal(describeCondition({ kind: 'anomaly', metric: 'ram', direction: 'both', sensitivity: 'medium', minutes: 15 }), 'Memory outside its usual range for 15 minutes');
  });

  it('suggests a name that fits', () => {
    assert.equal(suggestName(startCondition('metric')), 'High CPU');
    assert.equal(suggestName({ kind: 'metric', metric: 'disk', op: 'below', value: 1, minutes: 1 }), 'Low storage');
    assert.equal(suggestName(startCondition('absence')), 'Host offline');
    assert.equal(suggestName(startCondition('anomaly')), 'Unusual CPU');
    assert.ok(suggestName({ kind: 'log', query: 'x'.repeat(500), op: 'atLeast', count: 1, minutes: 1 }).length <= 80);
  });

  it('starts a new condition without sharing it', () => {
    assert.notEqual(startCondition('metric'), startCondition('metric'));
  });

  it('names hosts, and those left out', () => {
    assert.equal(describeHosts({ hosts: [] }, NAMES), 'All hosts');
    assert.equal(describeHosts({ hosts: ['a', 'b'] }, NAMES), 'nas01 and web01');
    assert.equal(describeHosts({ hosts: ['d'], except: true }, NAMES), 'All hosts except pihole');
    assert.equal(describeHosts({ hosts: ['a', 'b', 'c', 'd'] }, NAMES), 'nas01, web01 and 2 more');
    assert.equal(describeHosts({ hosts: ['x'] }, NAMES), 'a host that is gone');
  });

  it('never turns "only some" with nothing chosen into all hosts', () => {
    assert.equal(scopeReady({ mode: 'only', hosts: [] }), false);
    assert.equal(scopeReady({ mode: 'all', hosts: [] }), true);
    // Going back to all keeps the choice at hand, but does not send it
    assert.deepEqual(scopeHosts({ mode: 'all', hosts: ['a'] }), []);
    assert.equal(scopeOf(['a'], true).mode, 'except');
  });
});

describe('alert times', () => {
  it('shows a span at a glance', () => {
    assert.equal(formatSpan(5_000), '5 s');
    assert.equal(formatSpan(59 * MIN), '59 min');
    assert.equal(formatSpan(3 * HOUR + 5 * MIN), '3 h 5 min');
    assert.equal(formatSpan(26 * HOUR), '26 h');
    assert.equal(formatSpan(51 * HOUR), '2 days 3 h');
  });

  it('leaves out the day when it is today', () => {
    const now = new Date(2026, 11, 27, 18, 0).getTime();
    assert.equal(formatMoment(new Date(2026, 11, 27, 9, 5).getTime(), now), '09:05');
    assert.equal(formatMoment(new Date(2026, 11, 24, 9, 5).getTime(), now), 'Thu 24 Dec, 09:05');
  });

  it('says when a silence holds', () => {
    const now = new Date(2026, 11, 27, 18, 0).getTime();
    const base = { startsAt: now - HOUR, endsAt: now + HOUR, repeat: null };
    assert.equal(describeMuteTime({ ...base, active: true, period: { from: now - HOUR, to: now + HOUR } }, now), 'on until 19:00');
    assert.equal(describeMuteTime({ ...base, active: true, period: { from: now - HOUR, to: null } }, now), 'on until somebody ends it');
    assert.equal(describeMuteTime({ ...base, active: false, period: { from: now + HOUR, to: now + 2 * HOUR } }, now), 'starts 19:00');
    assert.equal(describeMuteTime({ ...base, endsAt: now - MIN, active: false, period: null }, now), 'ended 17:59');
  });

  it('describes weekly maintenance, with its time zone when it is another', () => {
    const r = { days: [0], start: '03:00', minutes: 60, timeZone: 'Europe/Berlin' };
    assert.equal(describeRepeat(r, 'Europe/Berlin'), 'Sundays at 03:00 for 1 hour');
    assert.equal(describeRepeat({ ...r, days: [5, 1, 2, 3, 4] }, 'Europe/Berlin'), 'Weekdays at 03:00 for 1 hour');
    assert.equal(describeRepeat({ ...r, days: [6, 0] }, 'UTC'), 'Weekends at 03:00 for 1 hour (Europe/Berlin time)');
  });

  it('frames an alert with what came before and after, but never the future', () => {
    const now = 100 * HOUR;
    assert.deepEqual(windowAround(now - HOUR, null, now), { from: now - HOUR - 30 * MIN, to: now });
    assert.deepEqual(windowAround(10 * HOUR, 11 * HOUR, now), { from: 9.5 * HOUR, to: 11.5 * HOUR });
    const long = windowAround(0, null, 60 * 24 * HOUR);
    assert.equal(long.to - long.from, 14 * 24 * HOUR);
  });
});

describe('alert channels and timeline', () => {
  it('says what a channel hears about', () => {
    const route = { minSeverity: 'critical' as const, hosts: ['a'], resolved: true, system: false, repeatMinutes: 60 };
    assert.equal(describeRoute(route, NAMES), 'Critical incidents on nas01, plus when they are over and a reminder every hour');
    assert.equal(describeRoute({ ...route, minSeverity: 'info', hosts: [], resolved: false, repeatMinutes: 0 }, NAMES), 'All incidents');
  });

  it('tells who a message reached, and who not', () => {
    const channels = [{ name: 'Phone', status: 'sent', error: null }, { name: 'Discord', status: 'failed', error: 'answered 404 Not Found' }];
    assert.deepEqual(describeEntry({ ts: 0, kind: 'message', text: 'firing', channels }), { title: 'Message sent to Phone', detail: 'Not delivered to Discord: answered 404 Not Found' });
    assert.deepEqual(describeEntry({ ts: 0, kind: 'message', text: 'resolved', channels: [{ name: 'Phone', status: 'pending', error: null }] }), { title: 'All-clear not sent yet', detail: 'Still trying Phone' });
    const hidden = (...statuses: string[]) => describeEntry({ ts: 0, kind: 'message', text: 'firing', channels: statuses.map((status) => ({ name: null, status, error: null })) });
    assert.deepEqual(hidden('sent', 'failed'), { title: 'Message sent', detail: 'Not every channel got it' });
    assert.deepEqual(hidden('pending'), { title: 'Message not sent yet' });
    assert.equal(describeEntry({ ts: 0, kind: 'acknowledged', text: '', actor: 'anna' }).title, 'Acknowledged by anna');
  });
});

describe('alert links', () => {
  it('leads from a notification to its incident', () => {
    assert.equal(notificationPath({ id: 'n 1', incidentId: 7 }), '/alerts/incidents/7');
    assert.equal(notificationPath({ id: 'n 1' }), '/alerts?tab=activity&highlight=n%201');
  });

  it('opens the explorer with the right hosts and window', () => {
    const params = new URLSearchParams(metricLink(['a,b', 'c d'], 'cpu', { from: 0, to: HOUR }).split('?')[1]);
    assert.deepEqual(parseSlots(params.get('hosts'))?.slice(0, 2), ['a,b', 'c d']);
    assert.deepEqual(parseCustomWindow(params.get('from'), params.get('to')), { from: 0, to: HOUR });
  });

  it('narrows a search to the host that alerted, whatever the rule covered', () => {
    assert.equal(logQueryOf(alert({ query: 'host:web*,nas* level:error timeout' })), 'host:nas01 level:error timeout');
    assert.equal(logQueryOf(alert({ query: 'backup done', host: { key: '', id: null, name: '' } })), 'backup done');
    assert.equal(new URLSearchParams(alertLogsLink(alert({ resource: 'db' }), { from: 0, to: 1 }).split('?')[1]).get('q'), 'host:nas01 container:db');
  });

  it('picks the metric that shows what was wrong', () => {
    assert.equal(evidenceMetric({ alerts: [alert({ kind: 'log', metric: null }), alert({ metric: 'ram' })] }), 'ram');
    assert.equal(evidenceMetric({ alerts: [alert({ kind: 'absence', metric: null })] }), 'up');
    assert.equal(evidenceMetric({ alerts: [alert({ kind: 'absence', metric: null, resource: 'db' })] }), null);
  });
});

describe('usual range on a chart', () => {
  it('asks again every five minutes, not with every point', () => {
    const at = (from: number) => usualGrid({ from, to: from + HOUR, stepMs: 15_000 });
    assert.equal(at(10 * MIN + 45_000).from, 10 * MIN);
    assert.equal(at(10 * MIN + 45_000).to, HOUR + 15 * MIN);
    // Long steps stay whole
    assert.deepEqual(usualGrid({ from: 2 * HOUR, to: 8 * HOUR, stepMs: 2 * HOUR }), { from: 2 * HOUR, to: 8 * HOUR, stepMs: 2 * HOUR });
  });

  it('lines the band up with a chart that has moved on', () => {
    const usual = { metric: 'cpu' as const, days: 14, from: 0, to: 600_000, stepMs: 60_000, hosts: [{ hostId: 'a', known: true, periods: [], low: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], high: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19] }] };
    const chart = { metric: 'cpu' as const, from: 180_000, to: 360_000, stepMs: 60_000 };
    assert.deepEqual(alignBand(usual, chart, 'a'), { low: [3, 4, 5], high: [13, 14, 15] });
    assert.equal(alignBand(usual, { ...chart, metric: 'ram' }, 'a'), null);
    assert.equal(alignBand(usual, { ...chart, stepMs: 30_000 }, 'a'), null);
    assert.equal(alignBand(usual, chart, 'b'), null);
    assert.equal(alignBand(undefined, chart, 'a'), null);
  });
});
