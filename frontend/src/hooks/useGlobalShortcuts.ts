import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { NAV_ITEMS } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';
import { useUiStore } from '@/store/ui';

const CHORD_TIMEOUT_MS = 900;

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** Shortcut reference rendered by the shortcuts dialog. */
export const SHORTCUTS: Array<{ group: string; items: Array<{ keys: string[]; label: string }> }> = [
  {
    group: 'General',
    items: [
      { keys: ['mod', 'K'], label: 'Open command palette' },
      { keys: ['/'], label: 'Search' },
      { keys: ['['], label: 'Collapse or expand sidebar' },
      { keys: ['?'], label: 'Show keyboard shortcuts' },
    ],
  },
  {
    group: 'Go to',
    items: NAV_ITEMS.map((item) => ({ keys: ['G', item.chord.toUpperCase()], label: item.label })),
  },
];

/**
 * App-wide keyboard layer: ⌘K / Ctrl+K and `/` open the palette, `[` toggles
 * the sidebar, `?` opens the shortcut sheet, and `g` + key navigates.
 * Ignored while the user is typing in a field.
 */
export function useGlobalShortcuts(): void {
  const navigate = useNavigate();

  useEffect(() => {
    let chordAt = 0;

    function onKey(e: KeyboardEvent) {
      const ui = useUiStore.getState();

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        ui.toggleCommandPalette();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (ui.commandPaletteOpen || ui.shortcutsOpen) return;

      if (chordAt && Date.now() - chordAt < CHORD_TIMEOUT_MS) {
        chordAt = 0;
        const item = NAV_ITEMS.find((n) => n.chord === e.key.toLowerCase());
        if (item && (!item.permission || useAuthStore.getState().has(item.permission))) {
          e.preventDefault();
          navigate(item.to);
        }
        return;
      }

      switch (e.key) {
        case 'g':
          chordAt = Date.now();
          break;
        case '/':
          e.preventDefault();
          ui.setCommandPaletteOpen(true);
          break;
        case '[':
          e.preventDefault();
          ui.toggleSidebar();
          break;
        case '?':
          e.preventDefault();
          ui.setShortcutsOpen(true);
          break;
      }
    }

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);
}
