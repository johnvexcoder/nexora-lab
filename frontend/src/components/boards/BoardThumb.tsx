import type { Thumb } from '@/lib/boards';
import { COLUMNS } from '@/lib/grid';
import { cn } from '@/lib/utils';

const ROWS = 12;

/** The layout of a board as small boxes. */
export function BoardThumb({ widgets, className }: { widgets: Thumb[]; className?: string }) {
  return (
    <svg viewBox={`0 0 ${COLUMNS * 10} ${ROWS * 6}`} preserveAspectRatio="xMidYMin slice" className={cn('block w-full', className)} aria-hidden="true">
      {widgets
        .filter((w) => w.y < ROWS)
        .map((w, i) => (
          <rect key={i} x={w.x * 10 + 0.7} y={w.y * 6 + 0.7} width={w.w * 10 - 1.4} height={Math.min(w.h, ROWS + 2 - w.y) * 6 - 1.4} rx={1.2} className={w.type === 'chart' || w.type === 'topology' ? 'fill-accent/25' : 'fill-text-faint/30'} />
        ))}
    </svg>
  );
}
