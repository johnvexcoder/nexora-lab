import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { comesAlong, ELSEWHERE, hostsAt, inOrder } from '@/lib/sites';
import type { Place, SitesResponse } from '@/types/sites';

const place = (id: string, parent: string | null = null): Place => ({ key: `k-${id}`, id, name: id, parent });
const places = [place('vm10', 'pve0'), place('nas'), place('vm2', 'pve0'), place('pve0'), place('orphan', 'gone')];

describe('sites', () => {
  it('lists each machine with what runs on it, and loses nobody', () => {
    assert.deepEqual(inOrder(places).map((p) => [p.id, p.depth]), [['nas', 0], ['orphan', 0], ['pve0', 0], ['vm2', 1], ['vm10', 1]]);
  });

  it('is not trapped by machines that run on each other', () => {
    assert.deepEqual(inOrder([place('a', 'b'), place('b', 'a')]).map((p) => p.id), ['a', 'b']);
    assert.deepEqual(inOrder([place('a', 'a')]).map((p) => p.id), ['a']);
  });

  it('knows who comes along with a machine', () => {
    assert.equal(comesAlong(places[0], places, new Set(['k-pve0']))?.id, 'pve0');
    assert.equal(comesAlong(places[1], places, new Set(['k-pve0'])), null);
    assert.equal(comesAlong(place('a', 'b'), [place('a', 'b'), place('b', 'a')], new Set(['nobody'])), null);
  });

  it('finds the hosts of a site in an address', () => {
    const empty = { total: 0, offline: 0, degraded: 0, alerts: 0, worst: null };
    const data: SitesResponse = { sites: [{ ...empty, id: 's1', name: 'Home', note: '', hosts: ['nas'] }], elsewhere: { ...empty, hosts: ['pve0'] } };
    assert.deepEqual([...hostsAt(data, 's1')!], ['nas']);
    assert.deepEqual([...hostsAt(data, ELSEWHERE)!], ['pve0']);
    assert.equal(hostsAt(data, null), null);
    assert.equal(hostsAt(data, 'gone'), null);
  });
});
