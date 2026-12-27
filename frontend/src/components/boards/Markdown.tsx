import { createContext, Fragment, useContext, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { parseMarkdown, type Block, type Inline } from '@/lib/markdown';
import { cn } from '@/lib/utils';

const LINK = 'text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent';

/** Where a link leads, when whoever wrote it might not be trusted. */
const Shown = createContext(false);
const plain = (parts: Inline[]): string => parts.map((p) => (typeof p === 'string' ? p : p.kind === 'code' ? p.text : plain(p.children))).join('');

function Outside({ href, children }: { href: string; children: Inline[] }) {
  const show = useContext(Shown);
  const host = /^https?:\/\/([^/?#]+)/i.exec(href)?.[1] ?? href;
  return (
    <>
      <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}><Text parts={children} /></a>
      {show && plain(children) !== href && <span className="text-text-muted"> ({host})</span>}
    </>
  );
}

function Text({ parts }: { parts: Inline[] }) {
  return parts.map((p, i) => {
    if (typeof p === 'string') return <Fragment key={i}>{p}</Fragment>;
    switch (p.kind) {
      case 'code':
        return <code key={i} className="rounded-sm bg-surface-active px-1 py-px text-[0.88em]">{p.text}</code>;
      case 'link':
        return p.href.startsWith('/') ? (
          <Link key={i} to={p.href} className={LINK}><Text parts={p.children} /></Link>
        ) : (
          <Outside key={i} href={p.href} children={p.children} />
        );
      case 'strong':
        return <strong key={i} className="font-semibold text-text-primary"><Text parts={p.children} /></strong>;
      case 'em':
        return <em key={i}><Text parts={p.children} /></em>;
      case 'del':
        return <del key={i}><Text parts={p.children} /></del>;
    }
  });
}

const HEAD = { 1: 'text-lg font-semibold tracking-tight', 2: 'text-[15px] font-semibold tracking-tight', 3: 'text-[13px] font-semibold' } as const;

function Blocks({ blocks }: { blocks: Block[] }) {
  return blocks.map((b, i) => {
    switch (b.kind) {
      case 'heading': {
        // A page has its own first heading
        const Tag = `h${b.level + 2}` as 'h3' | 'h4' | 'h5';
        return <Tag key={i} className={cn(HEAD[b.level], 'text-text-primary not-first:mt-1')}><Text parts={b.children} /></Tag>;
      }
      case 'paragraph':
        return <p key={i} className="whitespace-pre-line"><Text parts={b.children} /></p>;
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return (
          <Tag key={i} start={b.ordered && b.start !== 1 ? b.start : undefined} className={cn('flex flex-col gap-1 pl-5 marker:text-text-faint', b.ordered ? 'list-decimal' : 'list-disc')}>
            {b.items.map((item, n) => (
              <li key={n} className={cn(item.checked !== null && '-ml-5 list-none')}>
                {item.checked !== null && <input type="checkbox" checked={item.checked} readOnly tabIndex={-1} aria-label={item.checked ? 'Done' : 'To do'} className="mr-2 size-3.5 translate-y-0.5 accent-accent" />}
                <Text parts={item.children} />
                {item.nested.length > 0 && <div className="mt-1"><Blocks blocks={item.nested} /></div>}
              </li>
            ))}
          </Tag>
        );
      }
      case 'quote':
        return <blockquote key={i} className="flex flex-col gap-2 border-l-2 border-surface-border pl-3 text-text-muted"><Blocks blocks={b.children} /></blockquote>;
      case 'code':
        return <pre key={i} className="overflow-x-auto rounded-lg border border-surface-border bg-surface-input p-3 text-xs">{b.text}</pre>;
      case 'table':
        return (
          <div key={i} className="overflow-x-auto rounded-lg border border-surface-border">
            <table className="w-full border-collapse text-xs tabular">
              <thead>
                <tr className="border-b border-surface-border bg-surface-input text-left text-text-muted">
                  {b.head.map((h, n) => (
                    <th key={n} scope="col" className={cn('px-2.5 py-1.5 font-medium', b.right[n] && 'text-right')}><Text parts={h} /></th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border/70">
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((c, n) => (
                      <td key={n} className={cn('px-2.5 py-1.5 align-top', b.right[n] && 'text-right')}><Text parts={c} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'rule':
        return <hr key={i} className="border-surface-border" />;
    }
  });
}

/** `showLinks` names the site behind each link: for text that an AI wrote, perhaps misled by what it read. */
export function Markdown({ text, className, showLinks = false }: { text: string; className?: string; showLinks?: boolean }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={cn('flex flex-col gap-2.5 text-[13px] leading-relaxed wrap-anywhere text-text-secondary', className)}>
      <Shown value={showLinks}>
        <Blocks blocks={blocks} />
      </Shown>
    </div>
  );
}
