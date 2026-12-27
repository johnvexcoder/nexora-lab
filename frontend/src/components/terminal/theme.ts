import type { ITheme } from '@xterm/xterm';
import { resolveToken } from '@/lib/chartTheme';
import { useTheme } from '@/store/theme';

export const TERMINAL_FONT = '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace';

const DARK: ITheme = {
  black: '#23262d', red: '#f0716b', green: '#5fc98f', yellow: '#d9b45b', blue: '#6fa3ef', magenta: '#bd93e0', cyan: '#5cbfcc', white: '#c9ccd3',
  brightBlack: '#6b7078', brightRed: '#ff938d', brightGreen: '#84dfac', brightYellow: '#ecca7c', brightBlue: '#95bdf8', brightMagenta: '#d3b2ee', brightCyan: '#85d8e2', brightWhite: '#f3f4f6',
};
const LIGHT: ITheme = {
  black: '#24262b', red: '#b3261e', green: '#1b7446', yellow: '#7d5a00', blue: '#1d57b5', magenta: '#7a3aa8', cyan: '#0f6b78', white: '#6a6e76',
  brightBlack: '#5b5f67', brightRed: '#c4372f', brightGreen: '#218352', brightYellow: '#8a6500', brightBlue: '#2b67c9', brightMagenta: '#8c4cba', brightCyan: '#187a88', brightWhite: '#3a3d43',
};

/** The colours of a terminal in the theme that is on now. */
export function terminalTheme(): ITheme {
  return {
    ...(useTheme.getState().appearance === 'light' ? LIGHT : DARK),
    background: resolveToken('surface-input'),
    foreground: resolveToken('text-primary'),
    cursor: resolveToken('accent'),
    cursorAccent: resolveToken('surface-input'),
    selectionBackground: resolveToken('accent', 0.3),
  };
}

/** Measured before the font is there, every cell would have the wrong width. */
export async function terminalFont(): Promise<void> {
  await Promise.race([document.fonts?.load(`13px ${TERMINAL_FONT}`), new Promise((done) => setTimeout(done, 1_500))]).catch(() => undefined);
}
