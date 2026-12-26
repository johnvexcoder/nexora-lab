import { create } from 'zustand';

const SIDEBAR_KEY = 'nexora-sidebar-collapsed';

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

function saveCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0');
  } catch {
    /* private mode: preference is session-only */
  }
}

interface UiState {
  sidebarCollapsed: boolean;
  mobileSidebarOpen: boolean;
  commandPaletteOpen: boolean;
  notificationPanelOpen: boolean;
  shortcutsOpen: boolean;

  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;
  setNotificationPanelOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
}

export const useUiStore = create<UiState>((set) => ({
  sidebarCollapsed: loadCollapsed(),
  mobileSidebarOpen: false,
  commandPaletteOpen: false,
  notificationPanelOpen: false,
  shortcutsOpen: false,

  toggleSidebar: () =>
    set((s) => {
      saveCollapsed(!s.sidebarCollapsed);
      return { sidebarCollapsed: !s.sidebarCollapsed };
    }),
  setSidebarCollapsed: (collapsed) => {
    saveCollapsed(collapsed);
    set({ sidebarCollapsed: collapsed });
  },
  setMobileSidebarOpen: (open) => set({ mobileSidebarOpen: open }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  toggleCommandPalette: () => set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen })),
  setNotificationPanelOpen: (open) => set({ notificationPanelOpen: open }),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
}));
