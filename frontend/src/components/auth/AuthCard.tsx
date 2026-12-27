import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { BrandMark } from '@/components/branding/BrandMark';
import { cn } from '@/lib/utils';

/** The card everything about signing in is on. */
export function AuthCard({ title = 'Nexora Lab', subtitle, children, footer }: { title?: string; subtitle: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }} className="w-full max-w-md">
      <div className="card p-5 sm:p-8">
        <div className="mb-8 flex flex-col items-center text-center">
          <BrandMark variant="detailed" className="h-20 w-20" />
          <h1 className="mt-4 fluid-h1 font-display font-bold tracking-tight text-text-primary">{title}</h1>
          <p className="mt-1 text-sm text-text-muted">{subtitle}</p>
        </div>
        {children}
      </div>
      {footer && <div className="mt-4 text-center text-xs text-text-muted">{footer}</div>}
    </motion.div>
  );
}

/** A page with nothing but such a card. */
export function AuthPage({ children }: { children: ReactNode }) {
  return <main className="flex min-h-dvh items-center justify-center overflow-y-auto bg-base px-4 py-8">{children}</main>;
}

export function AuthNote({ children, good }: { children: ReactNode; good?: boolean }) {
  return (
    <p role={good ? 'status' : 'alert'} className={cn('rounded-xl border px-3.5 py-2.5 text-xs', good ? 'border-accent/25 bg-accent/10 text-accent' : 'border-crit/25 bg-crit/10 text-crit')}>
      {children}
    </p>
  );
}
