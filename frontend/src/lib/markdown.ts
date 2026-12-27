/**
 * The part of Markdown that notes need: headings, lists, quotes, code, tables,
 * rules, bold, italic, code and links. It becomes data, never HTML, so nothing that
 * somebody writes can turn into a script.
 */

export type Inline = string | { kind: 'strong' | 'em' | 'del'; children: Inline[] } | { kind: 'code'; text: string } | { kind: 'link'; href: string; children: Inline[] };

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { kind: 'paragraph'; children: Inline[] }
  | { kind: 'list'; ordered: boolean; start: number; items: Array<{ children: Inline[]; checked: boolean | null; nested: Block[] }> }
  | { kind: 'quote'; children: Block[] }
  | { kind: 'code'; text: string }
  | { kind: 'table'; head: Inline[][]; right: boolean[]; rows: Inline[][][] }
  | { kind: 'rule' };

/** Addresses that may be followed: nothing that could run something. */
export function safeHref(href: string): string | null {
  return /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(href) && !/[\s<>"\\]/.test(href) ? href : null;
}

const INLINE: Array<{ re: RegExp; make: (m: RegExpExecArray, depth: number) => Inline | null }> = [
  { re: /`([^`]+)`/, make: (m) => ({ kind: 'code', text: m[1] }) },
  { re: /\[([^\]\n]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/, make: (m, d) => { const href = safeHref(m[2]); return href ? { kind: 'link', href, children: inline(m[1], d) } : null; } },
  { re: /\bhttps?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]*_]/i, make: (m) => { const href = safeHref(m[0]); return href ? { kind: 'link', href, children: [m[0]] } : null; } },
  { re: /\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)/, make: (m, d) => ({ kind: 'strong', children: inline(m[1], d) }) },
  { re: /~~(?=\S)([^\n]*?\S)~~/, make: (m, d) => ({ kind: 'del', children: inline(m[1], d) }) },
  { re: /\*(?=[^\s*])([^*\n]*[^\s*])\*/, make: (m, d) => ({ kind: 'em', children: inline(m[1], d) }) },
  // Not within a word: snake_case_names stay as they are
  { re: /(?<![\w])_(?=[^\s_])([^\n]*?[^\s_])_(?![\w])/, make: (m, d) => ({ kind: 'em', children: inline(m[1], d) }) },
];

/** Text with what is marked up in it. */
export function inline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  const say = (s: string) => {
    if (!s) return;
    if (typeof out.at(-1) === 'string') out[out.length - 1] += s;
    else out.push(s);
  };
  let rest = text;
  while (rest) {
    let best: { at: number; length: number; node: Inline } | null = null;
    if (depth < 8) {
      for (const { re, make } of INLINE) {
        const m = re.exec(rest);
        if (!m || (best && m.index >= best.at)) continue;
        const node = make(m, depth + 1);
        if (node) best = { at: m.index, length: m[0].length, node };
      }
    }
    if (!best) {
      say(rest);
      break;
    }
    say(rest.slice(0, best.at));
    out.push(best.node);
    rest = rest.slice(best.at + best.length);
  }
  return out;
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE = /^\s*```/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** The cells of one line of a table; `\\|` is a bar in the text. */
function cells(line: string): string[] {
  const parts = line.trim().replace(/^\|/, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
  if (parts.at(-1) === '') parts.pop();
  return parts;
}
const startsTable = (lines: string[], i: number) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && DIVIDER.test(lines[i + 1]) && cells(lines[i]).length === cells(lines[i + 1]).length;

export function parseMarkdown(text: string, depth = 0): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
    } else if (FENCE.test(line)) {
      const from = ++i;
      while (i < lines.length && !FENCE.test(lines[i])) i++;
      out.push({ kind: 'code', text: lines.slice(from, i++).join('\n') });
    } else if (RULE.test(line)) {
      out.push({ kind: 'rule' });
      i++;
    } else if (HEADING.test(line)) {
      const m = HEADING.exec(line)!;
      out.push({ kind: 'heading', level: Math.min(3, m[1].length) as 1 | 2 | 3, children: inline(m[2]) });
      i++;
    } else if (startsTable(lines, i)) {
      const head = cells(line);
      const right = cells(lines[i + 1]).map((c) => c.endsWith(':'));
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) {
        const row = cells(lines[i]);
        rows.push(head.map((_h, n) => inline(row[n] ?? '')));
      }
      out.push({ kind: 'table', head: head.map((h) => inline(h)), right, rows });
    } else if (/^\s*>/.test(line) && depth < 4) {
      const from = i;
      while (i < lines.length && /^\s*>/.test(lines[i])) i++;
      out.push({ kind: 'quote', children: parseMarkdown(lines.slice(from, i).map((l) => l.replace(/^\s*>\s?/, '')).join('\n'), depth + 1) });
    } else if (ITEM.test(line)) {
      const first = ITEM.exec(line)!;
      const ordered = /\d/.test(first[2]);
      const list: Extract<Block, { kind: 'list' }> = { kind: 'list', ordered, start: ordered ? Number.parseInt(first[2], 10) : 1, items: [] };
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || m[1].length > first[1].length + 1 || /\d/.test(m[2]) !== ordered || RULE.test(lines[i])) break;
        i++;
        // What is indented further belongs to it
        const from = i;
        while (i < lines.length && lines[i].trim() && /^\s*/.exec(lines[i])![0].length > first[1].length + 1) i++;
        const inside = lines.slice(from, i).map((l) => l.slice(first[1].length + 2));
        const startsList = inside.findIndex((l) => ITEM.test(l));
        const more = startsList === -1 ? inside : inside.slice(0, startsList);
        const box = /^\[([ xX])\]\s+/.exec(m[3]);
        list.items.push({
          children: inline([m[3].slice(box?.[0].length ?? 0), ...more.map((l) => l.trim())].join(' ')),
          checked: box ? box[1] !== ' ' : null,
          nested: startsList === -1 || depth >= 4 ? [] : parseMarkdown(inside.slice(startsList).join('\n'), depth + 1),
        });
      }
      out.push(list);
    } else {
      const from = i++;
      while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !RULE.test(lines[i]) && !ITEM.test(lines[i]) && !/^\s*>/.test(lines[i]) && !startsTable(lines, i)) i++;
      out.push({ kind: 'paragraph', children: inline(lines.slice(from, i).map((l) => l.trim()).join('\n')) });
    }
  }
  return out;
}
