import { Component, type ReactNode } from 'react';
import { Skeleton } from '@/components/ui/Status';
import { ApiError } from '@/api/client';
import { cn } from '@/lib/utils';

/** The box around a widget. Without a title there is only what is in it. */
export function Frame({ title, meta, flush, children }: { title?: string; meta?: ReactNode; flush?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title || undefined} className="card flex h-full min-w-0 flex-col overflow-hidden">
      {title && (
        <header className="flex h-9 shrink-0 items-center gap-2 px-3.5">
          <h3 className="min-w-0 shrink truncate text-xs font-medium text-text-secondary">{title}</h3>
          {meta != null && <span className="ml-auto min-w-0 truncate text-xs text-text-muted tabular">{meta}</span>}
        </header>
      )}
      <div className={cn('min-h-0 flex-1', !flush && (title ? 'px-3.5 pb-3.5' : 'p-3.5'))}>{children}</div>
    </section>
  );
}

/** A quiet line where a widget has nothing to show. */
export function Hint({ children }: { children: ReactNode }) {
  return <p className="flex h-full items-center justify-center px-3 text-center text-xs text-balance text-text-muted">{children}</p>;
}

export const Loading = () => <Skeleton className="h-full min-h-6 w-full" />;

/** Why a widget has no data, in words. */
export function Trouble({ error }: { error: unknown }) {
  const status = error instanceof ApiError ? error.status : 0;
  const code = error instanceof Error ? error.message : '';
  return (
    <Hint>
      {status === 401 || status === 403
        ? 'Your account may not see this.'
        : code === 'outside_retention'
          ? 'There is no history that far back.'
          : error instanceof ApiError && error.detail
            ? error.detail
            : 'No answer from Nexora. It tries again by itself.'}
    </Hint>
  );
}

/** One broken widget must not take the board with it. */
export class Guard extends Component<{ children: ReactNode; about: unknown }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(before: { about: unknown }) {
    if (this.state.failed && before.about !== this.props.about) this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? (
      <Frame>
        <Hint>This widget could not be shown.</Hint>
      </Frame>
    ) : (
      this.props.children
    );
  }
}
