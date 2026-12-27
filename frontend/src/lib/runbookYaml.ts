import { LineCounter, parseDocument, stringify } from 'yaml';
import { bookOf, CHECKS, ACTIONS, DAYS, newBook, hereZone } from '@/lib/operate';
import type { Book, BookInput, Schedule, Step, StepArgs } from '@/types/operate';

/**
 * Runbooks as YAML: the same words the API takes, with what is usual left out.
 * Whether it makes sense is for the Core to say; here it only has to have the
 * right shape, so the editor can show it.
 */

export function bookToYaml(book: Book): string {
  const b = bookOf(book);
  const out: Record<string, unknown> = { name: b.name };
  if (b.description) out.description = b.description;
  if (b.hosts.length > 0) out.hosts = b.hosts;
  if (b.order !== 'one-by-one') out.order = b.order;
  if (b.approval !== 'none') out.approval = b.approval;
  if (b.inputs.length > 0) {
    out.inputs = b.inputs.map((i) => ({ name: i.name, ...(i.label && { label: i.label }), ...(i.kind !== 'text' && { kind: i.kind }), ...(i.default && { default: i.default }) }));
  }
  if (b.schedule) {
    const { monthly, ...schedule } = b.schedule;
    out.schedule = { ...schedule, ...(monthly && { monthly }) };
  }
  if (b.alert) out.alert = b.alert;
  out.steps = b.steps.map((s) => {
    if ('do' in s) return { do: s.do, ...(Object.keys(s.with).length > 0 && { with: s.with }), ...(s.onFailure !== 'stop' && { onFailure: s.onFailure }) };
    if ('check' in s) return { check: s.check, ...(Object.keys(s.with).length > 0 && { with: s.with }), ...(s.within && { within: s.within }), ...(s.otherwise !== 'stop' && { otherwise: s.otherwise }) };
    return s;
  });
  return stringify(out, { lineWidth: 0 });
}

class Wrong extends Error {}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);

function only(o: Plain, allowed: string[], where: string): void {
  const extra = Object.keys(o).find((k) => !allowed.includes(k));
  if (extra !== undefined) throw new Wrong(`${where}: "${extra}" means nothing here. It can have ${allowed.join(', ')}.`);
}
function text(v: unknown, where: string, usual?: string): string {
  if (v === undefined || v === null) {
    if (usual !== undefined) return usual;
    throw new Wrong(`${where} is missing.`);
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw new Wrong(`${where} must be a text.`);
  return String(v);
}
function number(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Wrong(`${where} must be a number.`);
  return v;
}
function list(v: unknown, where: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Wrong(`${where} must be a list.`);
  return v;
}
function plain(v: unknown, where: string): Plain {
  if (!isPlain(v)) throw new Wrong(`${where} must have names and values.`);
  return v;
}
function oneOf<T extends string>(v: unknown, choices: readonly T[], where: string, usual?: T): T {
  if (v === undefined && usual !== undefined) return usual;
  if (!choices.includes(v as T)) throw new Wrong(`${where} must be one of ${choices.join(', ')}.`);
  return v as T;
}

/** YAML 1.2 reads 02:30 as a text, but people also write 2:30. */
const clock = (v: unknown, where: string) => text(v, where).replace(/^(\d):/, '0$1:');

function argsOf(v: unknown, where: string): StepArgs {
  if (v === undefined || v === null) return {};
  const out: StepArgs = {};
  for (const [k, value] of Object.entries(plain(v, where))) {
    // Unquoted, {{name}} is a map in a map to YAML
    if (typeof value === 'object') throw new Wrong(`${where}, ${k}: put {{…}} in quotes, like "{{container}}".`);
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Wrong(`${where}, ${k} must be a text, a number, true or false.`);
    out[k] = value;
  }
  return out;
}

function stepOf(v: unknown, n: number): Step {
  const where = `Step ${n}`;
  const s = plain(v, where);
  if ('do' in s) {
    only(s, ['do', 'with', 'onFailure'], where);
    return { do: oneOf(s.do, Object.keys(ACTIONS) as Array<keyof typeof ACTIONS>, `${where}, do`), with: argsOf(s.with, `${where}, with`), onFailure: oneOf(s.onFailure, ['stop', 'continue'], `${where}, onFailure`, 'stop') };
  }
  if ('check' in s) {
    only(s, ['check', 'with', 'within', 'otherwise'], where);
    return {
      check: oneOf(s.check, Object.keys(CHECKS) as Array<keyof typeof CHECKS>, `${where}, check`),
      with: argsOf(s.with, `${where}, with`),
      ...(s.within !== undefined && { within: number(s.within, `${where}, within`) }),
      otherwise: oneOf(s.otherwise, ['stop', 'finish'], `${where}, otherwise`, 'stop'),
    };
  }
  if ('wait' in s) {
    only(s, ['wait'], where);
    return { wait: number(s.wait, `${where}, wait`) };
  }
  if ('window' in s) {
    only(s, ['window'], where);
    const w = plain(s.window, `${where}, window`);
    only(w, ['from', 'to', 'timeZone'], `${where}, window`);
    return { window: { from: clock(w.from, `${where}, from`), to: clock(w.to, `${where}, to`), timeZone: text(w.timeZone, `${where}, timeZone`, hereZone()) } };
  }
  if ('approval' in s) {
    only(s, ['approval'], where);
    return { approval: text(s.approval, `${where}, approval`) };
  }
  throw new Wrong(`${where} must begin with do, check, wait, window or approval.`);
}

const INPUT_KINDS = ['container', 'stack', 'service', 'pool', 'script', 'text'] as const;

function inputOf(v: unknown, n: number): BookInput {
  const where = `Input ${n}`;
  const i = plain(v, where);
  only(i, ['name', 'label', 'kind', 'default'], where);
  return { name: text(i.name, `${where}, name`), label: text(i.label, `${where}, label`, ''), kind: oneOf(i.kind, INPUT_KINDS, `${where}, kind`, 'text'), default: text(i.default, `${where}, default`, '') };
}

function scheduleOf(v: unknown): Schedule | null {
  if (v === undefined || v === null) return null;
  const s = plain(v, 'schedule');
  only(s, ['days', 'at', 'timeZone', 'monthly'], 'schedule');
  if (s.monthly !== undefined && typeof s.monthly !== 'boolean') throw new Wrong('schedule, monthly must be true or false.');
  return {
    days: list(s.days, 'schedule, days').map((d) => oneOf(typeof d === 'string' ? d.toLowerCase().slice(0, 3) : d, DAYS, 'schedule, days')),
    at: clock(s.at, 'schedule, at'),
    timeZone: text(s.timeZone, 'schedule, timeZone', hereZone()),
    monthly: s.monthly === true,
  };
}

function alertOf(v: unknown): Book['alert'] {
  if (v === undefined || v === null) return null;
  const a = plain(v, 'alert');
  only(a, ['rules', 'cooldown'], 'alert');
  return { rules: list(a.rules, 'alert, rules').map((r) => text(r, 'alert, rules')), cooldown: a.cooldown === undefined ? 30 : number(a.cooldown, 'alert, cooldown') };
}

/** Reads what somebody typed. Returns a sentence about the first thing that is wrong with it. */
export function yamlToBook(source: string): { book: Book } | { problem: string } {
  const lines = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lines, prettyErrors: false, logLevel: 'error' });
  const error = doc.errors[0];
  if (error) return { problem: `Line ${lines.linePos(error.pos[0]).line}: ${error.message}` };
  try {
    // Aliases can make a small file huge
    const b = plain(doc.toJS({ maxAliasCount: 20 }) ?? {}, 'A runbook');
    only(b, Object.keys(newBook()), 'Runbook');
    return {
      book: {
        name: text(b.name, 'name', ''),
        description: text(b.description, 'description', ''),
        hosts: list(b.hosts, 'hosts').map((h) => text(h, 'hosts')),
        order: oneOf(b.order, ['one-by-one', 'together'], 'order', 'one-by-one'),
        approval: oneOf(b.approval, ['none', 'required'], 'approval', 'none'),
        inputs: list(b.inputs, 'inputs').map((v, i) => inputOf(v, i + 1)),
        schedule: scheduleOf(b.schedule),
        alert: alertOf(b.alert),
        steps: list(b.steps, 'steps').map((v, i) => stepOf(v, i + 1)),
      },
    };
  } catch (e) {
    return { problem: e instanceof Error ? e.message : 'This can not be read.' };
  }
}
