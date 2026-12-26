import { motion, type HTMLMotionProps } from 'motion/react';
import { cn } from '@/lib/utils';

interface CardProps extends HTMLMotionProps<'div'> {
  hover?: boolean;
  glow?: boolean;
  padded?: boolean;
}

export function Card({ className, hover, glow, padded = true, children, ...rest }: CardProps) {
  return (
    <motion.div
      className={cn(
        'card',
        hover && 'card-hover',
        glow && 'glow-accent',
        padded && 'p-4',
        className,
      )}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

export function CardHeader({
  title,
  subtitle,
  icon,
  action,
  className,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-3 flex flex-wrap items-start justify-between gap-x-3 gap-y-2', className)}>
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && (
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-surface-border bg-surface-input text-text-secondary [&_svg]:size-3.5">
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <h3 className="truncate text-[13px] font-semibold text-text-primary">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-text-muted">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}
