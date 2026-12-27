import type { ReactNode } from 'react';

/** A page with one thing to say. */
export function Alone({ icon, title, text, children }: { icon: ReactNode; title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-3 py-20 text-center">
      <span className="flex size-12 items-center justify-center rounded-xl border border-surface-border bg-surface text-text-muted [&>svg]:size-6" aria-hidden="true">{icon}</span>
      <h1 className="text-lg font-semibold tracking-tight text-text-primary">{title}</h1>
      <p className="text-sm text-text-muted">{text}</p>
      {children}
    </div>
  );
}
