import { memo } from 'react';
import { detectDistro, distroLabel, type Distro } from '@/lib/distro';
import { cn } from '@/lib/utils';

/** Relative luminance (0–1) of a #RRGGBB colour. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/**
 * Distro brand mark in a hairline tile. Very dark brand colours are blended
 * toward the text colour so they stay legible on graphite and on white.
 */
export const DistroIcon = memo(function DistroIcon({
  os,
  distro,
  size = 'md',
  className,
  title,
}: {
  os?: string;
  distro?: Distro;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
  title?: string;
}) {
  const d = distro ?? detectDistro(os);
  const box = { xs: 'size-4 rounded-[4px]', sm: 'size-5 rounded-md', md: 'size-7 rounded-lg', lg: 'size-10 rounded-xl' }[size];
  const glyph = { xs: 'size-2.5', sm: 'size-3', md: 'size-4', lg: 'size-6' }[size];
  const label = title ?? distroLabel(d);

  if (!d.mark) {
    return (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center border border-surface-border bg-surface-input font-semibold text-text-muted', box, size === 'lg' ? 'text-sm' : 'text-[9px]', className)}
        title={label}
        role="img"
        aria-label={label}
      >
        {d.name.slice(0, 1).toUpperCase()}
      </span>
    );
  }

  const dark = luminance(d.mark.hex) < 0.09;
  const color = dark ? `color-mix(in oklab, ${d.mark.hex} 45%, rgb(var(--text-primary)))` : d.mark.hex;

  return (
    <span
      className={cn('inline-flex shrink-0 items-center justify-center border border-surface-border bg-surface-input', box, className)}
      title={label}
      role="img"
      aria-label={label}
    >
      <svg viewBox="0 0 24 24" className={glyph} fill={color} aria-hidden="true">
        <path d={d.mark.path} />
      </svg>
    </span>
  );
});
