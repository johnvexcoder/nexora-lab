import { METRIC_LABEL } from '@/lib/alerts';
import { fleetSeries, formatRate, type HostRow } from '@/lib/fleetModel';
import type { Board, BoardMetric, BoardVariable, Box, Calc, PlaceHost, StatSubject, TableColumn, Widget, WidgetOf, WidgetOptions, WidgetType } from '@/types/boards';
import type { HistoryMetric } from '@/types';

/**
 * What boards are made of. The Core checks and keeps them; its half of this is
 * backend/src/boards/model.ts, and both read variables the same way.
 */

export { METRIC_LABEL };
export const BOARD_METRICS = Object.keys(METRIC_LABEL) as BoardMetric[];
export const CALC_LABEL: Record<Calc, string> = { avg: 'Average', max: 'Highest', min: 'Lowest', sum: 'Total' };
export const COLUMN_LABEL: Record<TableColumn, string> = { status: 'Status', os: 'System', ip: 'Address', ...METRIC_LABEL, uptime: 'Up for' };
export const SUBJECT_LABEL: Record<StatSubject, string> = { ...METRIC_LABEL, hosts: 'Hosts online', guests: 'VMs and LXC', containers: 'Containers', incidents: 'Open incidents' };

/** A total only says something about what adds up. */
export const canSum = (show: StatSubject): boolean => show === 'netDown' || show === 'netUp' || show === 'load';
export const isMetric = (show: StatSubject): show is BoardMetric => show in METRIC_LABEL;

interface Definition<T extends WidgetType> {
  label: string;
  hint: string;
  size: { w: number; h: number };
  min: { w: number; h: number };
  options: WidgetOptions[T];
}

export const WIDGETS: { [T in WidgetType]: Definition<T> } = {
  stat: { label: 'Number', hint: 'One figure, large', size: { w: 3, h: 2 }, min: { w: 2, h: 2 }, options: { show: 'cpu', calc: 'avg', hosts: [], trend: true } },
  gauge: { label: 'Gauge', hint: 'How full something is', size: { w: 2, h: 4 }, min: { w: 2, h: 3 }, options: { metric: 'cpu', calc: 'avg', hosts: [] } },
  chart: { label: 'Chart', hint: 'A metric over time', size: { w: 6, h: 5 }, min: { w: 3, h: 4 }, options: { metric: 'cpu', agg: 'avg', hosts: [], range: null, compare: false } },
  top: { label: 'Ranking', hint: 'Who uses the most', size: { w: 4, h: 5 }, min: { w: 3, h: 3 }, options: { metric: 'cpu', of: 'all', hosts: [], limit: 5 } },
  table: { label: 'Host table', hint: 'Hosts side by side', size: { w: 12, h: 6 }, min: { w: 4, h: 3 }, options: { hosts: [], columns: ['status', 'cpu', 'ram', 'disk', 'uptime'] } },
  host: { label: 'Host', hint: 'All about one machine', size: { w: 4, h: 4 }, min: { w: 3, h: 3 }, options: { host: '' } },
  container: { label: 'Container', hint: 'Whether one container runs', size: { w: 4, h: 3 }, min: { w: 3, h: 2 }, options: { container: '' } },
  uptime: { label: 'Uptime', hint: 'When hosts were there', size: { w: 4, h: 5 }, min: { w: 3, h: 2 }, options: { hosts: [], range: '7d' } },
  alerts: { label: 'Incidents', hint: 'What is wrong right now', size: { w: 4, h: 5 }, min: { w: 3, h: 3 }, options: { severity: null, host: '', resolved: false, limit: 10 } },
  logs: { label: 'Logs', hint: 'The latest lines of a search', size: { w: 8, h: 6 }, min: { w: 4, h: 3 }, options: { query: '', limit: 50, wrap: false } },
  topology: { label: 'Topology', hint: 'How it all hangs together', size: { w: 8, h: 8 }, min: { w: 4, h: 5 }, options: {} },
  links: { label: 'Links', hint: 'Your services, one click away', size: { w: 6, h: 4 }, min: { w: 2, h: 2 }, options: { links: [] } },
  text: { label: 'Note', hint: 'Text, lists and links', size: { w: 4, h: 4 }, min: { w: 2, h: 2 }, options: { text: '' } },
  clock: { label: 'Clock', hint: 'Time and date, here or elsewhere', size: { w: 3, h: 2 }, min: { w: 2, h: 2 }, options: { timeZone: '', seconds: false } },
};
export const WIDGET_TYPES = Object.keys(WIDGETS) as WidgetType[];

/** On a phone two of these fit next to each other. */
export const isSmall = (type: WidgetType): boolean => type === 'stat' || type === 'gauge';

/** An id no other widget has. */
export function freshId(taken: Array<{ id: string }>): string {
  for (let i = taken.length + 1; ; i++) if (!taken.some((t) => t.id === `w${i}`)) return `w${i}`;
}

export function makeWidget(type: WidgetType, id: string, at: { x: number; y: number }): Widget {
  return { id, type, title: '', ...at, ...WIDGETS[type].size, options: structuredClone(WIDGETS[type].options) } as Widget;
}

/* ── Variables ──────────────────────────────────────────────────────── */

export const VARIABLE = /\$(?:\{([a-z][a-z0-9_]*)\}|([a-z][a-z0-9_]*))/g;

export type Values = Record<string, string>;
type NameOf = (key: string) => string | undefined;

/** The value behind `$name`; anything else is what it says. */
export const fillRef = (ref: string, values: Values): string => (ref.startsWith('$') ? (values[ref.slice(1)] ?? '') : ref);

const quote = (word: string) => (/^[\w.*-]+$/.test(word) ? word : `"${word.replace(/["\\]/g, '')}"`);

/** A log query with the names filled in. A variable without a value matches everything. */
export function fillQuery(query: string, variables: BoardVariable[], values: Values, hostName: NameOf): string {
  return query.replace(VARIABLE, (whole, a: string | undefined, b: string | undefined) => {
    const v = variables.find((x) => x.name === (a ?? b));
    if (!v) return whole;
    const value = values[v.name];
    if (!value) return '*';
    return quote(v.kind === 'container' ? value.slice(value.lastIndexOf('/') + 1) : (hostName(value) ?? value));
  });
}

/** What a container is called in a board: its host's key and its name. */
export function splitContainer(value: string): { host: string; name: string } {
  const at = value.lastIndexOf('/');
  return { host: value.slice(0, Math.max(0, at)), name: value.slice(at + 1) };
}

/** What can be picked for a variable: hosts, or containers of the host picked on the same board. */
export function choicesFor(variable: BoardVariable, variables: BoardVariable[], values: Values, places: PlaceHost[]): Array<{ key: string; name: string; group: string }> {
  if (variable.kind === 'host') return places.map((h) => ({ key: h.key, name: h.name, group: '' }));
  const host = variables.find((v) => v.kind === 'host');
  const only = host && values[host.name];
  return places
    .filter((h) => !only || h.key === only)
    .flatMap((h) => h.containers.map((c) => ({ key: `${h.key}/${c.name}`, name: c.name, group: h.name })));
}

/** What every variable stands for: what was picked, or its default. */
export function currentValues(variables: BoardVariable[], picked: (name: string) => string | null, places: PlaceHost[] | undefined): Values {
  const values: Values = {};
  // Hosts first: they decide which containers there are
  for (const v of [...variables].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'host' ? -1 : 1))) {
    values[v.name] = picked(v.name) ?? v.default;
    if (v.kind !== 'container' || !places) continue;
    const choices = choicesFor(v, variables, values, places);
    // Another host was picked: go on with a container it has
    if (choices.length > 0 && !choices.some((c) => c.key === values[v.name]) && variables.some((o) => o.kind === 'host' && values[o.name])) values[v.name] = choices[0].key;
  }
  return values;
}

/** Names that are used on the board but not defined, for a hint in the editor. */
export function unknownVariables(board: Board): string[] {
  const known = new Set(board.variables.map((v) => v.name));
  const used = board.widgets.flatMap((w) => {
    const o = w.options as { hosts?: string[]; host?: string; container?: string; query?: string };
    const refs = [...(o.hosts ?? []), o.host ?? '', o.container ?? ''].filter((r) => r.startsWith('$')).map((r) => r.slice(1));
    return [...refs, ...[...(o.query ?? '').matchAll(VARIABLE)].map((m) => m[1] ?? m[2])];
  });
  return [...new Set(used)].filter((n) => !known.has(n));
}

/** The board after a variable got another name, or was taken away. */
export function renameVariable(board: Board, from: string, to: string | null): Board {
  const ref = (r: string) => (r === `$${from}` ? (to === null ? '' : `$${to}`) : r);
  const widgets = board.widgets.map((w) => {
    const o: Record<string, unknown> = { ...w.options };
    if (Array.isArray(o.hosts)) o.hosts = (o.hosts as string[]).map(ref).filter(Boolean);
    if (typeof o.host === 'string') o.host = ref(o.host);
    if (typeof o.container === 'string') o.container = ref(o.container);
    if (typeof o.query === 'string') o.query = o.query.replace(VARIABLE, (whole, a?: string, b?: string) => ((a ?? b) !== from ? whole : to === null ? '*' : `$${to}`));
    return { ...w, options: o } as unknown as Widget;
  });
  return { ...board, widgets, variables: to === null ? board.variables.filter((v) => v.name !== from) : board.variables.map((v) => (v.name === from ? { ...v, name: to } : v)) };
}

/* ── Figures ────────────────────────────────────────────────────────── */

/** A host of the fleet, with the key boards call it by. */
export type BoardHost = HostRow & { key: string };

/** The hosts a widget is about. Naming none means all of them. */
export function pickHosts(refs: string[], values: Values, all: BoardHost[]): BoardHost[] {
  const keys = refs.map((r) => fillRef(r, values)).filter(Boolean);
  return keys.length === 0 ? all : all.filter((h) => keys.includes(h.key));
}

export function readMetric(row: HostRow, metric: BoardMetric): number | null {
  switch (metric) {
    case 'ram':
      return row.ramTotalGb > 0 ? row.ramPct : null;
    case 'disk':
      return row.diskTotalGb > 0 ? row.diskPct : null;
    case 'temp':
      return row.temp;
    default:
      return row[metric];
  }
}

export interface Figure {
  value: number | null;
  /** How many hosts it is made of. */
  count: number;
  /** The one it is from, for the highest and the lowest. */
  from: HostRow | null;
}

/** One number out of many hosts. Those that are offline say nothing. */
export function combine(rows: HostRow[], metric: BoardMetric, calc: Calc): Figure {
  const known = rows.filter((r) => r.status !== 'offline').flatMap((row) => { const value = readMetric(row, metric); return value === null || !Number.isFinite(value) ? [] : [{ row, value }]; });
  if (known.length === 0) return { value: null, count: 0, from: null };
  const sum = known.reduce((n, k) => n + k.value, 0);
  if (calc === 'sum' || calc === 'avg') return { value: calc === 'sum' ? sum : sum / known.length, count: known.length, from: known.length === 1 ? known[0].row : null };
  const best = known.reduce((a, b) => ((calc === 'max' ? b.value > a.value : b.value < a.value) ? b : a));
  return { value: best.value, count: known.length, from: best.row };
}

/** Which hosts to add up: guests' traffic also goes through their host. */
export function addable(rows: HostRow[], everyHost: boolean): HostRow[] {
  const physical = rows.filter((r) => !r.isVirtual);
  return everyHost && physical.length > 0 ? physical : rows;
}

/** The last few minutes of a figure, for a small line. */
export const recent = (rows: HostRow[], metric: BoardMetric, calc: Calc, from: HostRow | null): number[] =>
  fleetSeries(from ? [from] : rows, metric, calc === 'sum' ? 'sum' : 'avg', 60);

/** A value and its unit apart, to write one larger than the other. */
export function splitValue(metric: BoardMetric, value: number | null): { value: string; unit: string } {
  if (value === null || !Number.isFinite(value)) return { value: '—', unit: '' };
  switch (metric) {
    case 'load':
      return { value: value.toFixed(value >= 100 ? 0 : 2), unit: '' };
    case 'temp':
      return { value: String(Math.round(value)), unit: '°C' };
    case 'netDown':
    case 'netUp': {
      const [number, unit] = (Math.abs(value) < 10 ? `${value.toFixed(1)} Mb/s` : formatRate(value)).split(' ');
      return { value: number, unit };
    }
    default:
      return { value: String(Math.round(value)), unit: '%' };
  }
}

export const showValue = (metric: BoardMetric, value: number | null): string => {
  const v = splitValue(metric, value);
  return v.unit ? `${v.value}${v.unit === '%' ? '' : ' '}${v.unit}` : v.value;
};

/* ── Uptime ─────────────────────────────────────────────────────────── */

export interface Slice {
  /** Percent of the time it was there; null when nobody looked. */
  value: number | null;
  from: number;
  to: number;
}

/** Many points in a few cells. A cell shows the average of what lies in it. */
export function slices(values: Array<number | null>, from: number, stepMs: number, cells: number): Slice[] {
  const count = Math.min(cells, values.length);
  return Array.from({ length: count }, (_, i) => {
    const [a, b] = [Math.floor((i * values.length) / count), Math.floor(((i + 1) * values.length) / count)];
    const known = values.slice(a, b).filter((v): v is number => v !== null);
    return { value: known.length === 0 ? null : known.reduce((n, v) => n + v, 0) / known.length, from: from + a * stepMs, to: from + b * stepMs };
  });
}

/** Never "100%" for something that was down. */
export function formatUptimePercent(value: number | null): string {
  if (value === null) return '—';
  return value >= 100 ? '100%' : `${(Math.floor(value * 100) / 100).toFixed(2)}%`;
}

export type UptimeTone = 'up' | 'partial' | 'down' | 'none';
export const uptimeTone = (value: number | null): UptimeTone => (value === null ? 'none' : value >= 99.9 ? 'up' : value >= 95 ? 'partial' : 'down');

/* ── Titles ─────────────────────────────────────────────────────────── */

/** What a widget is called when nobody gave it a title. '' for those that speak for themselves. */
export function defaultTitle(w: Widget): string {
  switch (w.type) {
    case 'stat':
      return isMetric(w.options.show) ? `${METRIC_LABEL[w.options.show]}${w.options.calc === 'avg' ? '' : `, ${CALC_LABEL[w.options.calc].toLowerCase()}`}` : SUBJECT_LABEL[w.options.show];
    case 'gauge':
      return METRIC_LABEL[w.options.metric];
    case 'chart':
      return `${METRIC_LABEL[w.options.metric]}${w.options.agg === 'max' ? ', peaks' : ''}`;
    case 'top':
      return `Most ${{ cpu: 'CPU', ram: 'memory', disk: 'storage', temp: 'heat', netDown: 'traffic in', netUp: 'traffic out', load: 'load' }[w.options.metric]}`;
    case 'table':
      return 'Hosts';
    case 'alerts':
      return w.options.resolved ? 'Incidents' : 'Open incidents';
    case 'logs':
      return 'Logs';
    case 'uptime':
      return 'Uptime';
    case 'topology':
      return 'Topology';
    case 'links':
      return 'Links';
    default:
      return '';
  }
}

export const titleOf = (w: Widget): string => w.title || defaultTitle(w);

/** For a list of widgets, where each needs some name. */
export const nameOf = (w: Widget): string => titleOf(w) || WIDGETS[w.type].label;

/* ── Files ──────────────────────────────────────────────────────────── */

export const toFile = (board: Board): string => `${JSON.stringify({ format: 'nexora-board', formatVersion: 1, ...board }, null, 2)}\n`;

export const fileName = (name: string): string => `${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'dashboard'}.nexora.json`;

/** A board from a file. The Core looks at it closely; this tells other files apart. */
export function fromFile(text: string): Board {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This is not a JSON file.');
  }
  const board = data as (Board & { format?: string }) | null;
  if (typeof board !== 'object' || board === null || !Array.isArray(board.widgets) || typeof board.name !== 'string') throw new Error('This is not a dashboard from Nexora.');
  return board;
}

/** One widget as a small box, for a preview of the layout. */
export type Thumb = Omit<Box, 'id'> & { type: WidgetType };
export type AnyWidget<T extends WidgetType> = WidgetOf<T>;
/** Metrics a chart can ask the history for. */
export const asHistory = (m: BoardMetric): HistoryMetric => m;
