import { ChevronRight, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { Markdown } from '@/components/boards/Markdown';
import { grouped } from '@/lib/copilot';
import { cn } from '@/lib/utils';
import type { AnswerPart, ToolPart } from '@/types/ai';
import { SuggestionById } from './SuggestionCard';

export function Answer({ parts, busy }: { parts: AnswerPart[]; busy: boolean }) {
  const groups = grouped(parts);
  const last = groups.at(-1);
  const waiting = busy && !(last?.kind === 'text') && !(last?.kind === 'tools' && last.tools.some((t) => t.running));
  return (
    <div className="flex flex-col gap-3">
      {groups.map((g, i) => (g.kind === 'text' ? <Markdown key={i} text={g.text} showLinks /> : <Lookups key={i} tools={g.tools} />))}
      {waiting && <Thinking />}
    </div>
  );
}

export function Thinking() {
  return (
    <p className="flex items-center gap-2 text-xs text-text-muted">
      <LoaderCircle className="size-3.5 text-accent motion-safe:animate-spin" aria-hidden="true" />
      Thinking…
    </p>
  );
}

function Lookups({ tools }: { tools: ToolPart[] }) {
  const running = tools.some((t) => t.running);
  const suggested = tools.flatMap((t) => (t.suggestion ? [t.suggestion] : []));
  const rows = tools.map((t) => <Lookup key={t.id} tool={t} />);
  return (
    <>
      {tools.length <= 2 || running ? (
        <ul className="flex flex-col gap-1">{rows.slice(-3)}</ul>
      ) : (
        <details className="group text-xs text-text-muted">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xs hover:text-text-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
            Looked at {tools.length} things
          </summary>
          <ul className="mt-1.5 ml-[7px] flex flex-col gap-1 border-l border-surface-border pl-3.5">{rows}</ul>
        </details>
      )}
      {[...new Set(suggested)].map((id) => (
        <SuggestionById key={id} id={id} />
      ))}
    </>
  );
}

function Lookup({ tool: t }: { tool: ToolPart }) {
  const Icon = t.running ? LoaderCircle : t.error ? EyeOff : Eye;
  return (
    <li className="flex items-start gap-2 text-xs text-text-muted">
      <Icon className={cn('mt-px size-3.5 shrink-0', t.running && 'text-accent motion-safe:animate-spin')} aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">
        {t.title}
        {t.about && <span className="text-text-faint"> · {t.about}</span>}
        {t.error && <span className="text-text-faint"> · nothing came back</span>}
      </span>
    </li>
  );
}
