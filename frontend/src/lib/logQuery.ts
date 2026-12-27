/**
 * Editing the log query as text. The query string is the one source of truth:
 * facets rewrite it, saved searches store it, links carry it. The language
 * itself is defined by the Core, in backend/src/logs/query.ts; this reads
 * just enough of it to change one field without touching the rest.
 */

export type LogField = 'host' | 'unit' | 'container' | 'level' | 'source' | 'project';
const FIELDS = new Set<string>(['host', 'unit', 'container', 'level', 'source', 'project']);

interface Token {
  /** The token exactly as typed. */
  text: string;
  negate: boolean;
  field: LogField | null;
  /** Field values, or the one word or phrase. */
  values: string[];
}

export function tokenize(input: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < input.length) {
    if (/\s/.test(input[i])) {
      i++;
      continue;
    }
    const start = i;
    const negate = input[i] === '-' && i + 1 < input.length && !/\s/.test(input[i + 1]);
    if (negate) i++;
    let field: LogField | null = null;
    const match = /^([A-Za-z]+):(?=\S)/.exec(input.slice(i));
    if (match && FIELDS.has(match[1].toLowerCase())) {
      field = match[1].toLowerCase() as LogField;
      i += match[0].length;
    }
    const values: string[] = [];
    let value = '';
    while (i < input.length && !/\s/.test(input[i])) {
      if (input[i] === '"' && (field !== null || value === '')) {
        const end = input.indexOf('"', i + 1);
        value += input.slice(i + 1, end === -1 ? undefined : end);
        i = end === -1 ? input.length : end + 1;
        if (field === null) break;
      } else if (field !== null && input[i] === ',') {
        values.push(value);
        value = '';
        i++;
      } else {
        value += input[i++];
      }
    }
    values.push(value);
    out.push({ text: input.slice(start, i), negate, field, values: values.filter(Boolean) });
  }
  return out;
}

function quote(value: string): string {
  // The language has no escape for a quote; no host, unit or container has one
  const clean = value.replaceAll('"', '');
  return /[\s,]/.test(clean) ? `"${clean}"` : clean;
}

/** `field:a,"b c"`, ready to put in a query. */
export function fieldFilter(field: LogField, ...values: string[]): string {
  return `${field}:${values.map(quote).join(',')}`;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What `field:` includes, or excludes, in this query. */
export function fieldValues(query: string, field: LogField, negate = false): string[] {
  return tokenize(query).flatMap((t) => (t.field === field && t.negate === negate ? t.values : []));
}

function setValues(query: string, field: LogField, negate: boolean, values: string[]): string {
  const tokens = tokenize(query);
  const at = tokens.findIndex((t) => t.field === field && t.negate === negate);
  const text = values.length > 0 ? `${negate ? '-' : ''}${fieldFilter(field, ...values)}` : '';
  const kept = tokens.flatMap((t, i) => (i === at ? [text] : t.field === field && t.negate === negate ? [] : [t.text]));
  if (at === -1) kept.push(text);
  return kept.filter(Boolean).join(' ');
}

/** Add a value to a field, or take it out if it's there. */
export function toggleValue(query: string, field: LogField, value: string, negate = false): string {
  const now = fieldValues(query, field, negate);
  const next = now.some((v) => same(v, value)) ? now.filter((v) => !same(v, value)) : [...now, value];
  const cleared = setValues(query, field, !negate, fieldValues(query, field, !negate).filter((v) => !same(v, value)));
  return setValues(cleared, field, negate, next);
}

/** Show only this value of a field. */
export function onlyValue(query: string, field: LogField, value: string): string {
  return setValues(setValues(query, field, true, []), field, false, [value]);
}

/** Drop a field altogether. */
export function clearField(query: string, field: LogField): string {
  return setValues(setValues(query, field, true, []), field, false, []);
}

/** The words and phrases a line has to contain. */
export function searchTerms(query: string): string[] {
  return tokenize(query).flatMap((t) => (t.field === null && !t.negate ? t.values : []));
}

/** Cut a message at every hit, so the hits can be marked. */
export function splitHits(message: string, terms: string[]): Array<{ text: string; hit: boolean }> {
  const lower = message.toLowerCase();
  // Some letters change length in lower case; then positions don't line up
  if (terms.length === 0 || lower.length !== message.length) return [{ text: message, hit: false }];
  const out: Array<{ text: string; hit: boolean }> = [];
  const needles = terms.map((t) => t.toLowerCase());
  let at = 0;
  while (at < message.length) {
    let next = -1;
    let length = 0;
    for (const n of needles) {
      const found = lower.indexOf(n, at);
      if (found !== -1 && (next === -1 || found < next || (found === next && n.length > length))) {
        next = found;
        length = n.length;
      }
    }
    if (next === -1) break;
    if (next > at) out.push({ text: message.slice(at, next), hit: false });
    out.push({ text: message.slice(next, next + length), hit: true });
    at = next + length;
  }
  if (at < message.length) out.push({ text: message.slice(at), hit: false });
  return out;
}
