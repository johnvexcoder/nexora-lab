import { z } from 'zod';
import { isTimeZone } from '../alerts/mutes';
import { compileLogQuery, LogQueryError, parseLogQuery } from '../logs/query';
import { RANGES, type HistoryRange } from '../metrics/grid';
import { QUICK_ACTION_ICONS } from '../services/quickActions';

/** What a board can hold. The dashboard knows how to draw it (frontend/src/lib/boards.ts). */

export const COLUMNS = 12;
const MAX_WIDGETS = 60;

const METRICS = ['cpu', 'ram', 'disk', 'temp', 'netDown', 'netUp', 'load'] as const;
const CALCS = ['avg', 'max', 'min', 'sum'] as const;
const TABLE_COLUMNS = ['status', 'os', 'ip', 'cpu', 'ram', 'disk', 'temp', 'netDown', 'netUp', 'load', 'uptime'] as const;

/**
 * A host by its key (see `hostsOf`), or `$name` of a variable. Lists that are
 * empty mean every host; a single one that is empty still has to be picked.
 */
const host = z.string().max(256).default('');
const hosts = z.array(z.string().min(1).max(256)).max(50).transform((v) => [...new Set(v)]).default([]);
/** `<host key>/<name>`, or `$name` of a variable. */
const container = z.string().max(400).default('');
const text = (max: number) => z.string().trim().max(max).default('');

/** Anything else would be a script in disguise. */
export const webAddress = z.string().trim().max(2_000).regex(/^https?:\/\/[^\s]+$/i, 'must be an address like https://nas.lan');

const logQuery = z.string().trim().max(1_000).default('').superRefine((q, ctx) => {
  try {
    // A variable stands for a name
    compileLogQuery(parseLogQuery(q.replace(VARIABLE, 'x')));
  } catch (err) {
    if (!(err instanceof LogQueryError)) throw err;
    ctx.addIssue({ code: 'custom', message: err.message });
  }
});

const range = z.enum(RANGES as [HistoryRange, ...HistoryRange[]]);

/** What is left out gets its default. */
const options = <S extends z.ZodRawShape>(shape: S) => z.object(shape).strict().prefault({} as never);

const OPTIONS = {
  stat: options({ show: z.enum([...METRICS, 'hosts', 'guests', 'containers', 'incidents']).default('cpu'), calc: z.enum(CALCS).default('avg'), hosts, trend: z.boolean().default(true) }),
  gauge: options({ metric: z.enum(['cpu', 'ram', 'disk', 'temp']).default('cpu'), calc: z.enum(['avg', 'max']).default('avg'), hosts }),
  chart: options({ metric: z.enum(METRICS).default('cpu'), agg: z.enum(['avg', 'max']).default('avg'), hosts, range: range.nullable().default(null), compare: z.boolean().default(false) }),
  table: options({ hosts, columns: z.array(z.enum(TABLE_COLUMNS)).max(TABLE_COLUMNS.length).transform((v) => [...new Set(v)]).default(['status', 'cpu', 'ram', 'disk', 'uptime']) }),
  top: options({ metric: z.enum(METRICS).default('cpu'), of: z.enum(['all', 'hosts', 'guests']).default('all'), hosts, limit: z.number().int().min(3).max(20).default(5) }),
  host: options({ host }),
  container: options({ container }),
  logs: options({ query: logQuery, limit: z.number().int().min(5).max(200).default(50), wrap: z.boolean().default(false) }),
  topology: options({}),
  alerts: options({ severity: z.enum(['critical', 'warning', 'info']).nullable().default(null), host, resolved: z.boolean().default(false), limit: z.number().int().min(3).max(50).default(10) }),
  uptime: options({ hosts, range: range.nullable().default('7d') }),
  links: options({
    links: z
      .array(
        z
          .object({
            name: z.string().trim().min(1, 'give it a name').max(60),
            url: webAddress,
            description: text(120),
            icon: z.enum(QUICK_ACTION_ICONS).default('globe'),
            /** What its dot is about: nothing, a host or a container. */
            watch: z.union([z.literal(''), z.string().max(420).regex(/^(host:|container:).+/)]).default(''),
          })
          .strict(),
      )
      .max(60)
      .default([]),
  }),
  text: options({ text: z.string().max(10_000).default('') }),
  clock: options({ timeZone: z.union([z.literal(''), z.string().max(64).refine(isTimeZone, 'is not a known time zone')]).default(''), seconds: z.boolean().default(false) }),
};
export type WidgetType = keyof typeof OPTIONS;
export const WIDGET_TYPES = Object.keys(OPTIONS) as WidgetType[];

const placed = {
  id: z.string().regex(/^[\w-]{1,40}$/),
  title: text(80),
  x: z.number().int().min(0).max(COLUMNS - 1),
  y: z.number().int().min(0).max(1_000),
  w: z.number().int().min(1).max(COLUMNS),
  h: z.number().int().min(1).max(40),
};

const widget = <T extends WidgetType>(type: T) => z.object({ ...placed, type: z.literal(type), options: OPTIONS[type] }).strict();

const widgetSchema = z.discriminatedUnion('type', [
  widget('stat'), widget('gauge'), widget('chart'), widget('table'), widget('top'), widget('host'), widget('container'), widget('logs'),
  widget('topology'), widget('alerts'), widget('uptime'), widget('links'), widget('text'), widget('clock'),
]);
export type Widget = z.output<typeof widgetSchema>;

const variableSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/, 'is a short word like host'),
    label: text(40),
    kind: z.enum(['host', 'container']),
    /** What it stands for until somebody picks something else. */
    default: z.string().max(400).default(''),
  })
  .strict();
export type Variable = z.output<typeof variableSchema>;

export const boardSchema = z
  .object({
    /** In files, to tell them from other JSON. */
    format: z.literal('nexora-board').optional(),
    formatVersion: z.literal(1).optional(),
    name: z.string().trim().min(1, 'give it a name').max(80),
    description: text(300),
    range: range.default('1h'),
    variables: z.array(variableSchema).max(4).default([]),
    widgets: z.array(widgetSchema).max(MAX_WIDGETS, `a board holds ${MAX_WIDGETS} widgets at most`).default([]),
  })
  .strict()
  .superRefine((b, ctx) => {
    const twice = (list: string[]) => list.find((v, i) => list.indexOf(v) !== i);
    if (twice(b.widgets.map((w) => w.id))) ctx.addIssue({ code: 'custom', path: ['widgets'], message: 'two widgets have the same id' });
    if (twice(b.variables.map((v) => v.name))) ctx.addIssue({ code: 'custom', path: ['variables'], message: 'two of them have the same name' });
    b.widgets.forEach((w, i) => {
      if (w.x + w.w > COLUMNS) ctx.addIssue({ code: 'custom', path: ['widgets', i, 'w'], message: `reaches past column ${COLUMNS}` });
    });
  })
  .transform(({ format: _f, formatVersion: _v, ...board }) => board);
export type Board = z.output<typeof boardSchema>;

/* ── Variables ──────────────────────────────────────────────────────── */

/** `$name` or `${name}`, as in the dashboard (frontend/src/lib/boards.ts). */
export const VARIABLE = /\$(?:\{([a-z][a-z0-9_]*)\}|([a-z][a-z0-9_]*))/g;

/** The name of a host or container, for a log query. Container values are `<host>/<name>`. */
export const nameIn = (kind: Variable['kind'], value: string, hostName: (key: string) => string | undefined): string =>
  kind === 'container' ? value.slice(value.lastIndexOf('/') + 1) : (hostName(value) ?? value);

const quote = (word: string) => (/^[\w.*-]+$/.test(word) ? word : `"${word.replace(/["\\]/g, '')}"`);

/** A log query with the names filled in. A variable without a value matches everything. */
export function fillQuery(query: string, variables: Variable[], values: Record<string, string>, hostName: (key: string) => string | undefined): string {
  return query.replace(VARIABLE, (whole, a: string | undefined, b: string | undefined) => {
    const v = variables.find((x) => x.name === (a ?? b));
    if (!v) return whole;
    return values[v.name] ? quote(nameIn(v.kind, values[v.name], hostName)) : '*';
  });
}

/** The board as it is with every variable at its default: for places where nobody can pick. */
export function settle(board: Board, hostName: (key: string) => string | undefined): Board {
  const values = Object.fromEntries(board.variables.map((v) => [v.name, v.default]));
  const fill = (ref: string) => (ref.startsWith('$') ? (values[ref.slice(1)] ?? '') : ref);
  // No value: a list then means every host, as when nothing is picked
  const fillAll = (refs: string[]) => refs.map(fill).filter(Boolean);
  return {
    ...board,
    variables: [],
    widgets: board.widgets.map((w): Widget => {
      switch (w.type) {
        case 'host':
          return { ...w, options: { ...w.options, host: fill(w.options.host) } };
        case 'alerts':
          return { ...w, options: { ...w.options, host: fill(w.options.host) } };
        case 'container':
          return { ...w, options: { container: fill(w.options.container) } };
        case 'logs':
          return { ...w, options: { ...w.options, query: fillQuery(w.options.query, board.variables, values, hostName) } };
        case 'stat':
          return { ...w, options: { ...w.options, hosts: fillAll(w.options.hosts) } };
        case 'gauge':
          return { ...w, options: { ...w.options, hosts: fillAll(w.options.hosts) } };
        case 'chart':
          return { ...w, options: { ...w.options, hosts: fillAll(w.options.hosts) } };
        case 'table':
          return { ...w, options: { ...w.options, hosts: fillAll(w.options.hosts) } };
        case 'top':
          return { ...w, options: { ...w.options, hosts: fillAll(w.options.hosts) } };
        case 'uptime':
          return { ...w, options: { ...w.options, hosts: fillAll(w.options.hosts) } };
        default:
          return w;
      }
    }),
  };
}
