import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';
import { Kbd, MOD_KEY } from '@/components/ui/primitives';
import { SHORTCUTS } from '@/hooks/useGlobalShortcuts';
import { useUiStore } from '@/store/ui';

export function ShortcutsDialog() {
  const open = useUiStore((s) => s.shortcutsOpen);
  const setOpen = useUiStore((s) => s.setShortcutsOpen);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="fixed left-1/2 top-[14vh] z-50 w-[min(520px,calc(100vw-1.5rem))] -translate-x-1/2 rounded-2xl border border-surface-border bg-surface-elevated shadow-popover outline-hidden data-[state=open]:animate-fade-in">
          <div className="flex h-12 items-center justify-between border-b border-surface-border px-4">
            <Dialog.Title className="text-sm font-semibold text-text-primary">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close className="flex size-7 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary" aria-label="Close">
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Keyboard shortcuts available across Nexora Lab</Dialog.Description>
          <div className="grid gap-5 p-4 sm:grid-cols-2">
            {SHORTCUTS.map((group) => (
              <section key={group.group}>
                <h3 className="eyebrow mb-2">{group.group}</h3>
                <ul className="flex flex-col gap-1.5">
                  {group.items.map((s) => (
                    <li key={s.label} className="flex items-center justify-between gap-3 text-[13px] text-text-secondary">
                      <span>{s.label}</span>
                      <span className="flex shrink-0 gap-0.5">
                        {s.keys.map((k) => (
                          <Kbd key={k}>{k === 'mod' ? MOD_KEY : k}</Kbd>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
