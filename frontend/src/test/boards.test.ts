import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { choicesFor, combine, currentValues, fileName, fillQuery, fromFile, formatUptimePercent, freshId, makeWidget, pickHosts, renameVariable, showValue, slices, titleOf, toFile, unknownVariables, uptimeTone, WIDGET_TYPES, WIDGETS, type BoardHost } from '@/lib/boards';
import { COLUMNS, findRoom, heightOf, moveTo, nudge, resizeTo, tidy, twoColumns } from '@/lib/grid';
import { inline, parseMarkdown, safeHref } from '@/lib/markdown';
import type { Board, BoardVariable, Box, PlaceHost } from '@/types/boards';

const box = (id: string, x: number, y: number, w: number, h: number): Box => ({ id, x, y, w, h });
const show = (items: Box[]) => Object.fromEntries(items.map((i) => [i.id, `${i.x},${i.y}`]));
const clean = (items: Box[]) => {
  const cells = items.flatMap((i) => Array.from({ length: i.w * i.h }, (_, n) => `${i.x + (n % i.w)},${i.y + Math.floor(n / i.w)}`));
  assert.equal(new Set(cells).size, cells.length, 'nothing lies on top of something else');
  for (const i of items) {
    assert.ok(i.x >= 0 && i.x + i.w <= COLUMNS);
    assert.ok(i.y === 0 || items.some((o) => o !== i && o.y + o.h === i.y && o.x < i.x + i.w && i.x < o.x + o.w), `${i.id} rests on something`);
  }
};

describe('a grid', () => {
  const rows = [box('a', 0, 0, 6, 3), box('b', 6, 0, 6, 3), box('c', 0, 3, 12, 4), box('d', 0, 7, 4, 2)];

  it('leaves no gaps and no overlap', () => {
    assert.deepEqual(show(tidy([box('a', 0, 4, 4, 2), box('b', 0, 5, 4, 2), box('c', 8, 9, 4, 1)])), { a: '0,0', b: '0,2', c: '8,0' });
    assert.equal(tidy(rows)[0], rows[0], 'what stays put stays the same object');
  });

  it('makes room for what is dropped', () => {
    // Down, over something wide
    assert.deepEqual(show(moveTo(rows, 'a', { x: 0, y: 1 })), { a: '0,0', b: '6,0', c: '0,3', d: '0,7' });
    assert.deepEqual(show(moveTo(rows, 'a', { x: 0, y: 3 })), { a: '0,7', b: '6,0', c: '0,3', d: '0,10' });
    // Up, onto the first row
    assert.deepEqual(show(moveTo(rows, 'd', { x: 0, y: 0 })), { a: '0,2', b: '6,0', c: '0,5', d: '0,0' });
    // Sideways, onto a neighbour
    assert.deepEqual(show(moveTo(rows, 'a', { x: 6, y: 0 })), { a: '6,0', b: '6,3', c: '0,6', d: '0,10' });
    assert.deepEqual(show(moveTo(rows, 'd', { x: 99, y: 99 })), { a: '0,0', b: '6,0', c: '0,3', d: '8,7' });
    assert.equal(moveTo(rows, 'nobody', { x: 0, y: 0 }), rows);
  });

  it('stays sound whatever one does to it', () => {
    let seed = 7;
    const roll = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    let items: Box[] = [];
    for (let i = 0; i < 14; i++) items = [...items, { id: `w${i}`, ...{ w: 1 + roll(12), h: 1 + roll(6) }, x: 0, y: 0 }].map((x, n, all) => (n === all.length - 1 ? { ...x, ...findRoom(all.slice(0, -1), x) } : x));
    clean(items);
    for (let i = 0; i < 400; i++) {
      const id = `w${roll(14)}`;
      items = roll(3) === 0 ? resizeTo(items, id, { w: 1 + roll(14), h: 1 + roll(8) }) : moveTo(items, id, { x: roll(16) - 2, y: roll(heightOf(items) + 4) });
      clean(items);
      assert.equal(items.length, 14);
    }
  });

  it('pushes away what something grows into, and stays where it is', () => {
    const bigger = resizeTo(rows, 'a', { w: 8, h: 4 });
    assert.deepEqual(show(bigger), { a: '0,0', b: '6,4', c: '0,7', d: '0,11' });
    // Its neighbour is higher up, and still makes way
    const items = [box('top', 0, 0, 4, 2), box('low', 0, 2, 4, 3), box('side', 4, 0, 4, 4)];
    assert.deepEqual(show(resizeTo(items, 'low', { w: 6, h: 3 })), { top: '0,0', low: '0,2', side: '4,5' });
    assert.deepEqual(resizeTo(rows, 'b', { w: 50, h: 1 }, { w: 2, h: 2 })[1], box('b', 6, 0, 6, 2));
  });

  it('moves with the arrow keys', () => {
    assert.deepEqual(show(nudge(rows, 'a', 'ArrowDown')), { a: '0,7', b: '6,0', c: '0,3', d: '0,10' });
    assert.deepEqual(show(nudge(nudge(rows, 'a', 'ArrowDown'), 'a', 'ArrowUp')), show(rows));
    assert.equal(nudge(rows, 'a', 'ArrowUp'), rows);
    assert.equal(nudge(rows, 'd', 'ArrowRight')[3].x, 1);
    assert.equal(nudge(rows, 'b', 'ArrowRight'), rows);
  });

  it('finds the first gap for something new', () => {
    assert.deepEqual(findRoom(rows, { w: 4, h: 2 }), { x: 4, y: 7 });
    assert.deepEqual(findRoom(rows, { w: 12, h: 2 }), { x: 0, y: 9 });
    assert.deepEqual(findRoom([], { w: 3, h: 2 }), { x: 0, y: 0 });
  });

  it('folds into two columns for narrow screens', () => {
    const items = [box('s1', 0, 0, 3, 2), box('s2', 3, 0, 3, 2), box('s3', 6, 0, 3, 2), box('chart', 0, 2, 12, 5), box('s4', 0, 7, 3, 2)];
    const two = twoColumns(items, (i) => i.w <= 6);
    // The third number has no neighbour, so it takes the whole width
    assert.deepEqual(two.map((i) => [i.id, i.x, i.y, i.w]), [['s1', 0, 0, 1], ['s2', 1, 0, 1], ['s3', 0, 2, 2], ['chart', 0, 4, 2], ['s4', 0, 9, 2]]);
    assert.deepEqual(twoColumns(items, () => false).map((i) => i.y), [0, 2, 4, 6, 11]);
  });
});

describe('notes', () => {
  it('knows blocks', () => {
    const blocks = parseMarkdown('# Title\n\nTwo\nlines\n\n- [x] done\n- [ ] not yet\n  - inner\n\n1. one\n2. two\n\n> said\n\n```\na < b\n```\n---');
    assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'paragraph', 'list', 'list', 'quote', 'code', 'rule']);
    const list = blocks[2] as Extract<(typeof blocks)[number], { kind: 'list' }>;
    assert.deepEqual(list.items.map((i) => [i.checked, i.nested.length]), [[true, 0], [false, 1]]);
    assert.deepEqual(blocks[5], { kind: 'code', text: 'a < b' });
  });

  it('knows what is marked in a line', () => {
    assert.deepEqual(inline('a **b *c*** `d*e*` ~~f~~ snake_case_name _g_'), [
      'a ', { kind: 'strong', children: ['b ', { kind: 'em', children: ['c'] }] }, ' ', { kind: 'code', text: 'd*e*' }, ' ', { kind: 'del', children: ['f'] }, ' snake_case_name ', { kind: 'em', children: ['g'] },
    ]);
    assert.deepEqual(inline('see https://nas.lan/a?b=c, or [here](https://x.y/(z))'), [
      'see ', { kind: 'link', href: 'https://nas.lan/a?b=c', children: ['https://nas.lan/a?b=c'] }, ', or ', { kind: 'link', href: 'https://x.y/(z)', children: ['here'] },
    ]);
    assert.deepEqual(inline('2 * 3 * 4 and 5*'), ['2 * 3 * 4 and 5*']);
  });

  it('follows no address that could run something', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', '//evil.example', 'vbscript:x', ' https://x', 'https://x"onclick=']) assert.equal(safeHref(bad), null, bad);
    assert.deepEqual(inline('[x](javascript:alert)'), ['[x](javascript:alert)']);
    assert.deepEqual(parseMarkdown('<script>alert(1)</script>'), [{ kind: 'paragraph', children: ['<script>alert(1)</script>'] }]);
    assert.equal(safeHref('/servers'), '/servers');
  });

  it('comes to an end with anything', () => {
    for (const text of ['*'.repeat(3_000), '['.repeat(3_000), '_a'.repeat(2_000), '> '.repeat(500), '- '.repeat(500), '```', '**a', '`'.repeat(999), ' - \n  - \n    - x']) {
      const started = performance.now();
      parseMarkdown(text);
      assert.ok(performance.now() - started < 1_000, text.slice(0, 5));
    }
  });
});

describe('boards', () => {
  const variables: BoardVariable[] = [{ name: 'host', label: '', kind: 'host', default: 'nas' }, { name: 'box', label: '', kind: 'container', default: 'nas/plex' }];
  const container = (name: string) => ({ name, running: true, image: '', ports: [], health: '', project: '' });
  const places: PlaceHost[] = [{ key: 'nas', id: '1', name: 'NAS 1', online: true, containers: [container('plex')] }, { key: 'pi', id: '2', name: 'pi', online: true, containers: [container('dns'), container('web')] }];
  const names = (k: string) => places.find((p) => p.key === k)?.name;
  const row = (key: string, more: object): BoardHost => ({ key, id: key, name: key, status: 'online', isVirtual: false, cpu: 10, ramPct: 50, ramTotalGb: 8, diskPct: 10, diskTotalGb: 0, temp: null, netDown: 5, netUp: 1, load: 1, ...more }) as unknown as BoardHost;

  it('start every widget as the Core wants it', () => {
    for (const type of WIDGET_TYPES) {
      const w = makeWidget(type, 'w1', { x: 0, y: 0 });
      assert.ok(w.w >= WIDGETS[type].min.w && w.h >= WIDGETS[type].min.h && w.w <= COLUMNS, type);
      assert.notEqual(w.options, WIDGETS[type].options, 'its own copy');
    }
    assert.equal(freshId([{ id: 'w1' }, { id: 'w3' }]), 'w4');
    assert.equal(titleOf({ ...makeWidget('stat', 'a', { x: 0, y: 0 }), title: 'Mine' }), 'Mine');
  });

  it('fill in variables as the Core does', () => {
    const fill = (q: string, values = { host: 'nas', box: 'nas/plex' }) => fillQuery(q, variables, values, names);
    assert.equal(fill('host:$host container:${box} -level:debug $nothing'), 'host:"NAS 1" container:plex -level:debug $nothing');
    assert.equal(fillQuery('host:$host', variables, {}, names), 'host:*');
  });

  it('offer the containers of the host that is picked', () => {
    const values = (picked: Record<string, string>) => currentValues(variables, (n) => picked[n] ?? null, places);
    assert.deepEqual(values({}), { host: 'nas', box: 'nas/plex' });
    assert.deepEqual(values({ host: 'pi' }), { host: 'pi', box: 'pi/dns' });
    assert.deepEqual(values({ host: 'pi', box: 'pi/web' }), { host: 'pi', box: 'pi/web' });
    assert.deepEqual(choicesFor(variables[1], variables, { host: 'pi' }, places).map((c) => c.name), ['dns', 'web']);
    assert.deepEqual(choicesFor(variables[1], variables, { host: '' }, places).length, 3);
  });

  it('follow a variable that gets another name', () => {
    const board: Board = {
      name: 'x', description: '', range: '1h', variables,
      widgets: [
        { ...makeWidget('chart', 'a', { x: 0, y: 0 }), options: { metric: 'cpu', agg: 'avg', hosts: ['$host', 'pi'], range: null, compare: false } } as never,
        { ...makeWidget('logs', 'b', { x: 0, y: 0 }), options: { query: 'host:$host $hostile ${typo}', limit: 5, wrap: false } } as never,
      ],
    };
    assert.deepEqual(unknownVariables(board), ['hostile', 'typo']);
    const renamed = renameVariable(board, 'host', 'machine');
    assert.deepEqual(renamed.widgets.map((w) => (w.options as { hosts?: string[]; query?: string }).hosts ?? (w.options as { query?: string }).query), [['$machine', 'pi'], 'host:$machine $hostile ${typo}']);
    const gone = renameVariable(board, 'host', null);
    assert.deepEqual((gone.widgets[0].options as { hosts: string[] }).hosts, ['pi']);
    assert.equal((gone.widgets[1].options as { query: string }).query, 'host:* $hostile ${typo}');
    assert.equal(gone.variables.length, 1);
  });

  it('make one figure out of many hosts', () => {
    const rows = [row('a', { cpu: 20 }), row('b', { cpu: 40 }), row('c', { cpu: 99, status: 'offline' })];
    assert.deepEqual(combine(rows, 'cpu', 'avg'), { value: 30, count: 2, from: null });
    assert.equal(combine(rows, 'cpu', 'max').from!.name, 'b');
    assert.deepEqual(combine(rows, 'temp', 'avg'), { value: null, count: 0, from: null });
    assert.equal(combine(rows, 'netDown', 'sum').value, 10);
    assert.deepEqual([showValue('cpu', 30.4), showValue('temp', 41.6), showValue('netUp', 0.25), showValue('netDown', 2_500), showValue('load', 1.5), showValue('cpu', null)], ['30%', '42 °C', '0.3 Mb/s', '2.5 Gb/s', '1.50', '—']);
    assert.equal(pickHosts([], {}, rows).length, 3);
    assert.equal(pickHosts(['$host'], { host: '' }, rows).length, 3);
    assert.deepEqual(pickHosts(['$host'], { host: 'gone' }, rows), []);
  });

  it('show uptime without flattering', () => {
    assert.deepEqual(slices([100, 100, 0, null], 0, 10, 2), [{ value: 100, from: 0, to: 20 }, { value: 0, from: 20, to: 40 }]);
    assert.equal(slices([1, 2], 0, 10, 30).length, 2);
    assert.equal(slices([null], 0, 10, 5)[0].value, null);
    assert.deepEqual([99.999, 100, null].map(formatUptimePercent), ['99.99%', '100%', '—']);
    assert.deepEqual([100, 97, 10, null].map(uptimeTone), ['up', 'partial', 'down', 'none']);
  });

  it('travel as files', () => {
    const board: Board = { name: 'Lab & more', description: '', range: '1h', variables: [], widgets: [] };
    assert.equal(fromFile(toFile(board)).name, 'Lab & more');
    assert.equal(fileName(board.name), 'lab-more.nexora.json');
    assert.throws(() => fromFile('{'), /not a JSON file/);
    for (const other of ['[]', 'null', '{"panels":[]}']) assert.throws(() => fromFile(other), /not a dashboard from Nexora/);
  });
});
