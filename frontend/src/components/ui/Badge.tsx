import { cn } from '@/lib/utils';

type BadgeTone = 'accent' | 'warn' | 'crit' | 'info' | 'neutral' | 'success';

const TONES: Record<BadgeTone, string> = {
  accent: 'bg-accent/10 text-accent border-accent/25',
  success: 'bg-success/10 text-success border-success/25',
  warn: 'bg-warn/10 text-warn border-warn/25',
  crit: 'bg-crit/10 text-crit border-crit/25',
  info: 'bg-info/10 text-info border-info/25',
  neutral: 'bg-overlay/[0.04] text-text-secondary border-surface-border',
};

export function Badge({
  tone = 'neutral',
  dot,
  size = 'md',
  className,
  children,
}: {
  tone?: BadgeTone;
  dot?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-md border font-medium whitespace-nowrap',
        size === 'sm' ? 'h-[18px] px-1.5 text-[10px]' : 'h-5 px-2 text-[11px]',
        TONES[tone],
        className,
      )}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}
