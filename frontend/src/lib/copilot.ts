import type { AnswerPart, ChatEvent, ToolPart } from '@/types/ai';

const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** 1234 becomes 1.2K. */
export const compactCount = (n: number): string => COMPACT.format(n);

const DAY = new Intl.DateTimeFormat('en', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** `2026-12-28` in words. The day is that of Nexora, wherever one reads it. */
export function dayInWords(day: string): string {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) ? day : DAY.format(at);
}

/** The answer with one more event in it. */
export function withEvent(parts: AnswerPart[], e: ChatEvent): AnswerPart[] {
  if (e.type === 'text') {
    const last = parts.at(-1);
    return last?.type === 'text' ? [...parts.slice(0, -1), { type: 'text', text: last.text + e.delta }] : [...parts, { type: 'text', text: e.delta }];
  }
  if (e.type === 'tool') return [...parts, { type: 'tool', id: e.id, name: e.name, title: e.title, about: e.about, running: true, error: false }];
  if (e.type === 'tool-done') return parts.map((p) => (p.type === 'tool' && p.id === e.id ? ({ ...p, running: false, error: e.error, ...(e.suggestion && { suggestion: e.suggestion }) } satisfies ToolPart) : p));
  return parts;
}

type Group = { kind: 'text'; text: string } | { kind: 'tools'; tools: ToolPart[] };

/** Lookups that follow one another belong together. */
export function grouped(parts: AnswerPart[]): Group[] {
  const out: Group[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (p.type === 'text') {
      if (p.text.trim()) out.push({ kind: 'text', text: p.text });
    } else if (last?.kind === 'tools') last.tools.push(p);
    else out.push({ kind: 'tools', tools: [p] });
  }
  return out;
}
