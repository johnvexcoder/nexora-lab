import { motion, type HTMLMotionProps } from 'motion/react';
import { cn } from '@/lib/utils';

type Variant = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger' | 'warning';
type Size = 'xs' | 'sm' | 'md' | 'lg' | 'icon';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover',
  secondary: 'border border-surface-border bg-surface-hover text-text-primary hover:bg-surface-active',
  ghost: 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary',
  outline: 'border border-surface-border bg-transparent text-text-primary hover:border-text-faint hover:bg-surface-hover',
  danger: 'border border-crit/30 bg-crit/12 text-crit hover:bg-crit/20',
  warning: 'border border-warn/30 bg-warn/12 text-warn hover:bg-warn/20',
};

const SIZES: Record<Size, string> = {
  xs: 'h-6 gap-1 px-2 text-[11px] [&_svg]:size-3',
  sm: 'h-7 gap-1.5 px-2.5 text-xs [&_svg]:size-3.5',
  md: 'h-8 gap-2 px-3 text-[13px] [&_svg]:size-4',
  lg: 'h-9 gap-2 px-4 text-sm [&_svg]:size-4',
  icon: 'size-8 [&_svg]:size-4',
};

interface ButtonProps extends HTMLMotionProps<'button'> {
  variant?: Variant;
  size?: Size;
  icon?: React.ReactNode;
  children?: React.ReactNode;
}

export function Button({ variant = 'primary', size = 'md', icon, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <motion.button
      type={type}
      whileTap={{ scale: 0.98 }}
      transition={{ duration: 0.1 }}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-lg font-medium transition-colors',
        'disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0',
        SIZES[size],
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </motion.button>
  );
}
