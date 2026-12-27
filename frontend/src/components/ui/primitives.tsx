/**
 * Mission Control primitives: thin, styled wrappers over Radix so every
 * floating surface (tooltip, menu, popover) shares one look and is keyboard
 * and screen-reader correct by default.
 */
import type { ComponentProps, ReactNode } from 'react';
import { DropdownMenu, Popover as PopoverPrimitive, Tooltip as TooltipPrimitive, ToggleGroup } from 'radix-ui';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

const FLOATING =
  'z-50 rounded-xl border border-surface-border bg-surface-elevated text-text-primary shadow-popover outline-hidden ' +
  'data-[state=open]:animate-fade-in';

/* ── Kbd ─────────────────────────────────────────────────────────────── */

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-surface-border bg-surface-input px-1.5',
        'font-sans text-[10px] font-medium leading-none text-text-muted',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** Platform-aware modifier label: ⌘ on Apple, Ctrl elsewhere. */
export const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

/* ── Tooltip ─────────────────────────────────────────────────────────── */

export const TooltipProvider = TooltipPrimitive.Provider;

export function Tooltip({
  content,
  shortcut,
  side = 'bottom',
  children,
}: {
  content: ReactNode;
  shortcut?: string[];
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: ReactNode;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className={cn(FLOATING, 'flex items-center gap-2 rounded-lg px-2 py-1 text-xs font-medium')}
        >
          {content}
          {shortcut && (
            <span className="flex gap-0.5">
              {shortcut.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </span>
          )}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

/* ── Menu (dropdown) ─────────────────────────────────────────────────── */

export const Menu = DropdownMenu.Root;
export const MenuTrigger = DropdownMenu.Trigger;
export const MenuGroup = DropdownMenu.Group;
export const MenuRadioGroup = DropdownMenu.RadioGroup;

export function MenuContent({
  className,
  align = 'end',
  sideOffset = 6,
  ...props
}: ComponentProps<typeof DropdownMenu.Content>) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(FLOATING, 'min-w-[220px] p-1', className)}
        {...props}
      />
    </DropdownMenu.Portal>
  );
}

const ITEM =
  'relative flex h-8 cursor-pointer select-none items-center gap-2 rounded-lg px-2 text-[13px] text-text-secondary outline-hidden ' +
  'data-[highlighted]:bg-surface-hover data-[highlighted]:text-text-primary data-[disabled]:pointer-events-none data-[disabled]:opacity-50 ' +
  '[&_svg]:size-4 [&_svg]:shrink-0';

export function MenuItem({
  className,
  icon,
  shortcut,
  tone,
  children,
  ...props
}: ComponentProps<typeof DropdownMenu.Item> & { icon?: ReactNode; shortcut?: string; tone?: 'danger' }) {
  return (
    <DropdownMenu.Item
      className={cn(ITEM, tone === 'danger' && 'text-crit data-[highlighted]:bg-crit/10 data-[highlighted]:text-crit', className)}
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className="text-[11px] text-text-muted">{shortcut}</span>}
    </DropdownMenu.Item>
  );
}

export function MenuRadioItem({ className, children, ...props }: ComponentProps<typeof DropdownMenu.RadioItem>) {
  return (
    <DropdownMenu.RadioItem className={cn(ITEM, 'pr-8', className)} {...props}>
      {children}
      <DropdownMenu.ItemIndicator className="absolute right-2 text-accent">
        <Check />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.RadioItem>
  );
}

export function MenuCheckboxItem({ className, children, ...props }: ComponentProps<typeof DropdownMenu.CheckboxItem>) {
  return (
    <DropdownMenu.CheckboxItem className={cn(ITEM, 'pr-8', className)} {...props}>
      {children}
      <DropdownMenu.ItemIndicator className="absolute right-2 text-accent">
        <Check />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.CheckboxItem>
  );
}

export function MenuLabel({ className, ...props }: ComponentProps<typeof DropdownMenu.Label>) {
  return <DropdownMenu.Label className={cn('eyebrow px-2 pb-1 pt-2', className)} {...props} />;
}

export function MenuSeparator({ className }: { className?: string }) {
  return <DropdownMenu.Separator className={cn('-mx-1 my-1 h-px bg-surface-border', className)} />;
}

/* ── Popover ─────────────────────────────────────────────────────────── */

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverClose = PopoverPrimitive.Close;

export function PopoverContent({
  className,
  align = 'end',
  sideOffset = 6,
  ...props
}: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(FLOATING, className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

/* ── Segmented control ───────────────────────────────────────────────── */

export function Segmented<T extends string>({
  value,
  onValueChange,
  options,
  size = 'sm',
  label,
  className,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: Array<{ value: T; label: ReactNode; title?: string }>;
  size?: 'xs' | 'sm';
  label: string;
  className?: string;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      aria-label={label}
      onValueChange={(v) => v && onValueChange(v as T)}
      className={cn('inline-flex items-center gap-0.5 rounded-lg border border-surface-border bg-surface-input p-0.5', className)}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          title={o.title}
          className={cn(
            'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap text-text-muted transition-colors',
            'hover:text-text-primary data-[state=on]:bg-surface-active data-[state=on]:text-text-primary',
            size === 'xs' ? 'h-6 px-2 text-[11px]' : 'h-7 px-2.5 text-xs',
          )}
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
