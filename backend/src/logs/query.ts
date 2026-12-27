/**
 * The log query language, shared by search, live tail and saved queries.
 *
 *   timeout "connection refused" -healthcheck host:docker01 level:error,critical
 *
 * Words and "quoted phrases" must all appear in the line, in any case, also
 * inside longer words. `field:value` narrows by where a line came from; a
 * comma or a repeated field means "any of these", `*` matches any characters.
 * A leading `-` excludes. Anything that looks like a field but isn't one
 * (http://…, status:500) is plain text.
 */

export const LEVELS = ['critical', 'error', 'warning', 'info', 'debug'] as const;
export type Level = (typeof LEVELS)[number];

export const FIELDS = ['host', 'unit', 'container', 'level', 'source', 'project'] as const;
export type Field = (typeof FIELDS)[number];
export type StreamField = Exclude<Field, 'level'>;
const STREAM_FIELDS = FIELDS.filter((f): f is StreamField => f !== 'level');

const MAX_QUERY_LENGTH = 1_000;
const MAX_TERMS = 20;

/** Syslog severities 0-7 behind each level. */
const SEVERITIES: Record<Level, number[]> = { critical: [0, 1, 2], error: [3], warning: [4], info: [5, 6], debug: [7] };
const LEVEL_ALIASES: Record<string, Level> = {
  crit: 'critical', fatal: 'critical', emergency: 'critical', alert: 'critical',
  err: 'error', warn: 'warning', notice: 'info', information: 'info', trace: 'debug',
};

export function levelOf(severity: number): Level {
  if (severity <= 2) return 'critical';
  return (['error', 'warning', 'info', 'info', 'debug'] as const)[severity - 3] ?? 'debug';
}

export class LogQueryError extends Error {}

export interface Term {
  text: string;
  negate: boolean;
}

export interface ParsedQuery {
  terms: Term[];
  fields: Partial<Record<Field, { include: string[]; exclude: string[] }>>;
}

/** Split into tokens, keeping quoted parts together and unquoting them. */
function tokenize(input: string): Array<{ negate: boolean; key: string | null; values: string[]; raw: string }> {
  const out = [];
  let i = 0;
  while (i < input.length) {
    if (/\s/.test(input[i])) {
      i++;
      continue;
    }
    const negate = input[i] === '-' && i + 1 < input.length && !/\s/.test(input[i + 1]);
    if (negate) i++;
    let key: string | null = null;
    const field = /^([A-Za-z]+):(?=\S)/.exec(input.slice(i));
    if (field && (FIELDS as readonly string[]).includes(field[1].toLowerCase())) {
      key = field[1].toLowerCase();
      i += field[0].length;
    }
    const values: string[] = [];
    let value = '';
    while (i < input.length && !/\s/.test(input[i])) {
      if (input[i] === '"' && (key !== null || value === '')) {
        const end = input.indexOf('"', i + 1);
        value += input.slice(i + 1, end === -1 ? undefined : end);
        i = end === -1 ? input.length : end + 1;
        if (key === null) break;
      } else if (key !== null && input[i] === ',') {
        values.push(value);
        value = '';
        i++;
      } else {
        value += input[i++];
      }
    }
    values.push(value);
    out.push({ negate, key, values: values.filter((v) => v !== ''), raw: value });
  }
  return out;
}

export function parseLogQuery(input: string): ParsedQuery {
  if (input.length > MAX_QUERY_LENGTH) throw new LogQueryError(`A query can be ${MAX_QUERY_LENGTH} characters long at most`);
  const query: ParsedQuery = { terms: [], fields: {} };
  for (const t of tokenize(input)) {
    if (t.key === null) {
      if (t.raw !== '') query.terms.push({ text: t.raw, negate: t.negate });
      continue;
    }
    const field = t.key as Field;
    const values = field === 'level' ? t.values.map(parseLevel) : t.values;
    const slot = (query.fields[field] ??= { include: [], exclude: [] });
    slot[t.negate ? 'exclude' : 'include'].push(...values);
  }
  if (query.terms.length > MAX_TERMS) throw new LogQueryError(`A query can have ${MAX_TERMS} words at most`);
  return query;
}

function parseLevel(value: string): Level {
  const v = value.toLowerCase();
  const level = (LEVELS as readonly string[]).includes(v) ? (v as Level) : LEVEL_ALIASES[v];
  if (!level) throw new LogQueryError(`There is no level "${value.slice(0, 40)}". Use ${LEVELS.join(', ')}`);
  return level;
}

/* ── Compiled filter ────────────────────────────────────────────────── */

/** What a stream looks like to a query. `host` lists every name it goes by. */
export interface StreamFacts {
  host: string[];
  unit: string;
  container: string;
  source: string;
  project: string;
}

export interface LogFilter {
  terms: Term[];
  /** Severities to keep; null keeps all. */
  severities: ReadonlySet<number> | null;
  /** Which fields rule a stream out. Empty means it matches. */
  streamMisses(s: StreamFacts): StreamField[];
  messageMatches(message: string): boolean;
}

function valueMatcher(pattern: string): (v: string) => boolean {
  const p = pattern.toLowerCase();
  if (!p.includes('*')) return (v) => v.toLowerCase() === p;
  const parts = p.split('*');
  return (raw) => {
    // Walk the parts instead of building a regex: no backtracking to abuse
    const v = raw.toLowerCase();
    if (!v.startsWith(parts[0])) return false;
    let at = parts[0].length;
    for (const part of parts.slice(1, -1)) {
      const found = v.indexOf(part, at);
      if (found === -1) return false;
      at = found + part.length;
    }
    const last = parts[parts.length - 1];
    return v.length - last.length >= at && v.endsWith(last);
  };
}

export function compileLogQuery(query: ParsedQuery): LogFilter {
  const checks = STREAM_FIELDS.flatMap((field) => {
    const f = query.fields[field];
    if (!f) return [];
    const include = f.include.map(valueMatcher);
    const exclude = f.exclude.map(valueMatcher);
    const passes = (s: StreamFacts) => {
      const names = field === 'host' ? s.host : [s[field]];
      return (include.length === 0 || names.some((n) => include.some((m) => m(n)))) && !names.some((n) => exclude.some((m) => m(n)));
    };
    return [{ field, passes }];
  });

  let severities: Set<number> | null = null;
  if (query.fields.level) {
    const { include, exclude } = query.fields.level;
    const levels = (include.length ? (include as Level[]) : [...LEVELS]).filter((l) => !exclude.includes(l));
    severities = new Set(levels.flatMap((l) => SEVERITIES[l]));
  }
  const needles = query.terms.map((t) => ({ text: t.text.toLowerCase(), negate: t.negate }));

  return {
    terms: query.terms,
    severities,
    streamMisses: (s) => checks.filter((c) => !c.passes(s)).map((c) => c.field),
    messageMatches(message) {
      if (needles.length === 0) return true;
      const m = message.toLowerCase();
      return needles.every((n) => m.includes(n.text) !== n.negate);
    },
  };
}
