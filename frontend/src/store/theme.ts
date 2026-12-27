import { create } from 'zustand';

export type ThemeAppearance = 'dark' | 'light';
export type ThemeDensity = 'comfortable' | 'compact';
export type ThemeAccent = 'green' | 'purple' | 'blue' | 'orange' | 'red' | 'pink' | 'cyan';

export const ACCENTS: ThemeAccent[] = ['green', 'purple', 'blue', 'orange', 'red', 'pink', 'cyan'];

export const ACCENT_HEX: Record<ThemeAccent, string> = {
  green: '#34D399',
  purple: '#A78BFA',
  blue: '#3B82F6',
  orange: '#F97316',
  red: '#EF4444',
  pink: '#EC4899',
  cyan: '#22D3EE',
};

export const ACCENT_LABEL: Record<ThemeAccent, string> = {
  green: 'Green',
  purple: 'Purple',
  blue: 'Blue',
  orange: 'Orange',
  red: 'Red',
  pink: 'Pink',
  cyan: 'Cyan',
};

const STORAGE_KEY = 'nexora-theme';
const LEGACY_STORAGE_KEY = 'homelab-theme';

interface ThemePrefs {
  appearance: ThemeAppearance;
  accent: ThemeAccent;
  density: ThemeDensity;
}

interface ThemeState extends ThemePrefs {
  setAppearance: (appearance: ThemeAppearance) => void;
  setAccent: (accent: ThemeAccent) => void;
  setDensity: (density: ThemeDensity) => void;
  /** Dark or light for as long as this page is open, without remembering it. */
  showAs: (appearance: ThemeAppearance) => void;
}

function loadInitial(): ThemePrefs {
  const fallback: ThemePrefs = { appearance: 'dark', accent: 'green', density: 'comfortable' };
  try {
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ThemePrefs>;
    return {
      appearance: parsed.appearance === 'light' ? 'light' : 'dark',
      accent: ACCENTS.includes(parsed.accent as ThemeAccent) ? (parsed.accent as ThemeAccent) : 'green',
      density: parsed.density === 'compact' ? 'compact' : 'comfortable',
    };
  } catch {
    return fallback;
  }
}

function applyTheme({ appearance, accent, density }: ThemePrefs): void {
  const root = document.documentElement;
  root.dataset.theme = appearance;
  root.dataset.accent = accent;
  root.dataset.density = density;
  root.classList.toggle('dark', appearance === 'dark');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', appearance === 'dark' ? '#090A0C' : '#F6F6F7');
}

/** Whether somebody picked a theme in this browser. */
export const hasThemePreference = (): boolean => {
  try {
    return (localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY)) !== null;
  } catch {
    return false;
  }
};

export function initTheme(): void {
  applyTheme(loadInitial());
}

export const useTheme = create<ThemeState>((set, get) => {
  const initial = loadInitial();
  applyTheme(initial);

  function update(patch: Partial<ThemePrefs>) {
    const { appearance, accent, density } = get();
    const prefs: ThemePrefs = { appearance, accent, density, ...patch };
    // Apply to the DOM first: subscribers (e.g. canvas chart themes) read the
    // CSS variables during the re-render that set() triggers.
    applyTheme(prefs);
    set(patch);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  }

  return {
    ...initial,
    setAppearance: (appearance) => update({ appearance }),
    setAccent: (accent) => update({ accent }),
    setDensity: (density) => update({ density }),
    showAs: (appearance) => {
      const { accent, density } = get();
      applyTheme({ appearance, accent, density });
      set({ appearance });
    },
  };
});
