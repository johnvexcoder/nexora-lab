import type { ReactNode } from 'react';
import { useClock } from '@/hooks/useClock';

/** The line above a board that fills the screen. */
export function StageBar({ name, children }: { name: string; children?: ReactNode }) {
  const now = useClock(5_000);
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 px-4 text-[13px]">
      <h1 className="truncate font-medium text-text-secondary">{name}</h1>
      <div className="ml-auto flex items-center gap-3">
        {children}
        <time className="text-text-muted tabular">{now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
      </div>
    </header>
  );
}
