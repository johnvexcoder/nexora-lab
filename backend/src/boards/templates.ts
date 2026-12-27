import { listQuickActions } from '../services/quickActions';
import { boardSchema, type Board, type WidgetType } from './model';

/** Boards to start from. They name no host, so they work in every lab. */

export interface Template {
  id: string;
  board: Board;
}

/** Where a widget is, and what it shows. */
type Placed = [type: WidgetType, x: number, y: number, w: number, h: number, options?: object, title?: string];

export function draft(b: { name: string; description: string; range?: string; variables?: object[] }, widgets: Placed[]): Board {
  return boardSchema.parse({ ...b, widgets: widgets.map(([type, x, y, w, h, options = {}, title = ''], i) => ({ id: `w${i + 1}`, type, title, x, y, w, h, options })) });
}

export const labBoard = (): Board =>
  draft({ name: 'Lab overview', description: 'How everything is doing, on one screen.', range: '6h' }, [
    ['stat', 0, 0, 3, 2, { show: 'hosts' }],
    ['stat', 3, 0, 3, 2, { show: 'containers' }],
    ['stat', 6, 0, 3, 2, { show: 'cpu' }],
    ['stat', 9, 0, 3, 2, { show: 'incidents' }],
    ['chart', 0, 2, 8, 5, { metric: 'cpu' }],
    ['alerts', 8, 2, 4, 5],
    ['chart', 0, 7, 8, 5, { metric: 'netDown' }],
    ['top', 8, 7, 4, 5, { metric: 'ram' }],
    ['table', 0, 12, 12, 7, { columns: ['status', 'os', 'cpu', 'ram', 'disk', 'temp', 'uptime'] }],
  ]);

export const hostBoard = (host = '', container = ''): Board =>
  draft(
    {
      name: 'One host', description: 'Pick a host at the top. Everything on the board follows.', range: '24h',
      variables: [{ name: 'host', label: 'Host', kind: 'host', default: host }, { name: 'container', label: 'Container', kind: 'container', default: container }],
    },
    [
      ['host', 0, 0, 4, 4, { host: '$host' }],
      ['gauge', 4, 0, 2, 4, { metric: 'cpu', hosts: ['$host'] }],
      ['gauge', 6, 0, 2, 4, { metric: 'ram', hosts: ['$host'] }],
      ['gauge', 8, 0, 2, 4, { metric: 'disk', hosts: ['$host'] }],
      ['stat', 10, 0, 2, 2, { show: 'netDown', hosts: ['$host'] }],
      ['stat', 10, 2, 2, 2, { show: 'load', hosts: ['$host'] }],
      ['chart', 0, 4, 6, 5, { metric: 'cpu', hosts: ['$host'], compare: true }],
      ['chart', 6, 4, 6, 5, { metric: 'ram', hosts: ['$host'], compare: true }],
      ['container', 0, 9, 4, 3, { container: '$container' }],
      ['uptime', 0, 12, 4, 3, { hosts: ['$host'], range: '30d' }],
      ['logs', 4, 9, 8, 6, { query: 'host:$host' }],
    ],
  );

export const screenBoard = (): Board =>
  draft({ name: 'Big screen', description: 'To read from across the room.', range: '1h' }, [
    ['clock', 0, 0, 3, 2],
    ['stat', 3, 0, 3, 2, { show: 'hosts' }],
    ['stat', 6, 0, 3, 2, { show: 'netDown', calc: 'sum' }],
    ['stat', 9, 0, 3, 2, { show: 'incidents' }],
    ['topology', 0, 2, 8, 8],
    ['alerts', 8, 2, 4, 4],
    ['uptime', 8, 6, 4, 4],
  ]);

const ownLinks = () =>
  listQuickActions()
    .filter((a) => a.enabled && /^https?:\/\//i.test(a.href ?? ''))
    .map((a) => ({ name: a.label.replace(/^Open /, ''), url: a.href, icon: a.icon }));

export const startBoard = (links: object[] = ownLinks()): Board =>
  draft({ name: 'Start page', description: 'Everything you run, one click away.', range: '24h' }, [
    ['clock', 0, 0, 4, 2],
    ['stat', 4, 0, 4, 2, { show: 'hosts' }],
    ['stat', 8, 0, 4, 2, { show: 'incidents' }],
    ['links', 0, 2, 8, 6, { links }, 'Services'],
    ['text', 8, 2, 4, 6, { text: '## Good to know\n\n- Write down here what others at home should know.\n- **Bold**, *italic*, `code`, lists and [links](https://www.markdownguide.org/basic-syntax/) work.' }, 'Notes'],
  ]);

export function templates(): Template[] {
  return [
    { id: 'lab', board: labBoard() },
    { id: 'start', board: startBoard() },
    { id: 'host', board: hostBoard() },
    { id: 'screen', board: screenBoard() },
  ];
}
