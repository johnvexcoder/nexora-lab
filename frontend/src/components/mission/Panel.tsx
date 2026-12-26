import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Mission Control panel: hairline card with a 40px header. `flush` drops body
 * padding for tables and lists that run edge to edge.
 */
export function Panel({
  title,
  meta,
  actions,
  children,
  footer,
  flush,
  className,
  bodyClassName,
  id,
}: {
  title: ReactNode;
  /** Quiet text after the title, e.g. a count or time window. */
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section className={cn('card flex min-w-0 flex-col', className)} aria-labelledby={headingId}>
      <header className="flex min-h-10 items-center gap-2 border-b border-surface-border px-4 py-2">
        <h2 id={headingId} className="truncate text-[13px] font-medium text-text-primary">
          {title}
        </h2>
        {meta != null && <span className="truncate text-xs text-text-muted tabular">{meta}</span>}
        {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
      </header>
      <div className={cn('min-h-0 flex-1', !flush && 'p-4', bodyClassName)}>{children}</div>
      {footer && <footer className="border-t border-surface-border px-4 py-2 text-xs text-text-muted">{footer}</footer>}
    </section>
  );
}

/** Page title row: H1, one status sentence, trailing actions. */
export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-text-primary">{title}</h1>
        {children && <div className="mt-1 text-sm text-text-muted">{children}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
