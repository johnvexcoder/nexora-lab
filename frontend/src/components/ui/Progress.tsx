import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

interface ProgressRingProps {
  value: number; // 0..100
  size?: number;
  stroke?: number;
  color?: string;
  trackColor?: string;
  label?: string;
  sublabel?: string;
  className?: string;
}

export function toneColor(value: number): string {
  if (value >= 85) return 'rgb(var(--crit))';
  if (value >= 70) return 'rgb(var(--warn))';
  return 'rgb(var(--accent))';
}

/**
 * Color for *health* rings where higher is better. A perfect 100 reads as
 * light green ("all good"), degrading through amber to red as health drops.
 */
export function healthColor(value: number): string {
  if (value >= 80) return 'rgb(var(--success))';
  if (value >= 60) return 'rgb(var(--warn))';
  return 'rgb(var(--crit))';
}

export function ProgressRing({
  value,
  size = 132,
  stroke = 8,
  color,
  trackColor = 'rgb(var(--surface-border))',
  label,
  sublabel,
  className,
}: ProgressRingProps) {
  const [display, setDisplay] = useState(0);
  const displayRef = useRef(0);
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const resolvedColor = color ?? healthColor(value);

  useEffect(() => {
    const target = value;
    const start = displayRef.current;
    const startTime = performance.now();
    const duration = 900;

    let raf: number;
    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = start + (target - start) * eased;
      displayRef.current = next;
      setDisplay(next);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  const offset = useMemo(
    () => circumference - (display / 100) * circumference,
    [circumference, display],
  );

  return (
    <div
      className={cn('relative inline-flex items-center justify-center', className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="-rotate-90" style={{ overflow: 'visible' }}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={resolvedColor}
          strokeWidth={stroke}
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray="100 100"
          strokeDashoffset={offset / circumference * 100}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="tabular text-2xl font-semibold tracking-tight text-text-primary">
          {Math.round(display)}
        </span>
        {label && <span className="text-[11px] font-medium uppercase tracking-wider text-text-secondary mt-1">{label}</span>}
        {sublabel && <span className="text-[10px] text-text-muted mt-0.5">{sublabel}</span>}
      </div>
    </div>
  );
}

export function ProgressBar({
  value,
  className,
  color,
  showValue = true,
  height = 6,
}: {
  value: number;
  className?: string;
  color?: string;
  showValue?: boolean;
  height?: number;
}) {
  const resolvedColor = color ?? toneColor(value);
  return (
    <div className={cn('w-full', className)}>
      <div
        className="w-full overflow-hidden rounded-full bg-surface-active"
        style={{ height }}
        role="progressbar"
        aria-valuenow={Math.round(value)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <motion.div
          className="h-full rounded-full"
          style={{ backgroundColor: resolvedColor }}
          initial={false}
          animate={{ width: `${Math.min(100, Math.max(0, value))}%` }}
          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
        />
      </div>
      {showValue && (
        <div className="mt-1 text-right text-[11px] text-text-muted tabular">
          {Math.round(value)}%
        </div>
      )}
    </div>
  );
}
