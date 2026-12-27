import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dayLabel, describeTarget, newId, noticeTime, overall, shift, sortNotices, targetsOf, withoutItem } from '@/lib/statusPage';
import type { ItemState, PlaceHost, StatusPageInput } from '@/types/boards';

const page = (...states: ItemState[]) => ({ groups: [{ name: '', items: states.map((state) => ({ name: '', description: '', state, uptime: null, days: [] })) }] });
const container = (name: string, project = '') => ({ name, running: true, image: '', ports: [], health: '', project });
const PLACES: PlaceHost[] = [
  { key: 'nas', id: '1', name: 'Vault', online: true, containers: [container('web', 'photos'), container('db', 'photos'), container('proxy')] },
  { key: 'pi', id: '2', name: 'Attic', online: true, containers: [] },
];

describe('status page', () => {
  it('says how things are altogether', () => {
    assert.deepEqual(overall(page('up', 'up')), { state: 'up', text: 'Everything is working' });
    assert.equal(overall(page('up', 'degraded', 'maintenance')).state, 'degraded');
    assert.equal(overall(page('up', 'maintenance')).state, 'maintenance');
    assert.equal(overall(page('up', 'down')).text, 'One service is down');
    assert.equal(overall(page('down', 'down')).text, 'Everything is down');
    assert.equal(overall(page('unknown')).state, 'unknown');
    // Something nobody looks at any more doesn't hide that the rest works
    assert.equal(overall(page('up', 'unknown')).state, 'up');
    assert.equal(overall(page()).text, 'Nothing is watched yet');
  });

  it('puts notices where they belong', () => {
    const list = [{ startsAt: 10, endsAt: 20 }, { startsAt: 40, endsAt: 99 }, { startsAt: 60, endsAt: null }, { startsAt: 55, endsAt: 70 }, { startsAt: 30, endsAt: 35 }, { startsAt: 5, endsAt: null }];
    const { now, coming, over } = sortNotices(list, 50);
    assert.deepEqual([now, coming, over].map((l) => l.map((n) => n.startsAt)), [[40, 5], [55, 60], [30, 10]]);
    assert.equal(noticeTime({ startsAt: 10, endsAt: 50 }, 50), 'over');
    assert.equal(noticeTime({ startsAt: 50, endsAt: null }, 50), 'now');
  });

  it('names what an item stands for, also when it is gone', () => {
    assert.deepEqual(describeTarget({ kind: 'host', target: 'nas' }, PLACES), { text: 'Vault', gone: false });
    assert.deepEqual(describeTarget({ kind: 'stack', target: 'nas/photos' }, PLACES), { text: 'photos on Vault', gone: false });
    assert.equal(describeTarget({ kind: 'container', target: 'nas/photos' }, PLACES).gone, true);
    assert.equal(describeTarget({ kind: 'host', target: 'old' }, PLACES).gone, true);
  });

  it('offers what there is', () => {
    assert.deepEqual(targetsOf('host', PLACES)[0].options.map((o) => o.name), ['Attic', 'Vault']);
    assert.deepEqual(targetsOf('container', PLACES), [{ name: 'Vault', options: [{ value: 'nas/db', name: 'db' }, { value: 'nas/proxy', name: 'proxy' }, { value: 'nas/web', name: 'web' }] }]);
    assert.deepEqual(targetsOf('stack', PLACES)[0].options, [{ value: 'nas/photos', name: 'photos' }]);
  });

  it('takes things off everywhere', () => {
    const input = { groups: [{ name: '', items: [{ id: 'a' }, { id: 'b' }] }], notices: [{ id: 'n', items: ['a', 'b'] }] } as unknown as StatusPageInput;
    const less = withoutItem(input, 'a');
    assert.deepEqual(less.groups[0].items.map((i) => i.id), ['b']);
    assert.deepEqual(less.notices[0].items, ['b']);
  });

  it('has small helpers that hold', () => {
    const list = [1, 2, 3];
    assert.deepEqual(shift(list, 0, 1), [2, 1, 3]);
    assert.equal(shift(list, 0, -1), list);
    assert.match(dayLabel('2026-12-27'), /^Sun,? 27 Dec$/);
    for (let i = 0; i < 200; i++) assert.match(newId(), /^[a-z0-9]{8}$/);
  });
});
