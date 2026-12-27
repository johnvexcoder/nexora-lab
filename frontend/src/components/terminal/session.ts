import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { endpoints } from '@/api/endpoints';
import { queryClient } from '@/api/queryClient';
import { WS_URL } from '@/api/ws';
import { cleanSize } from '@/lib/cast';
import { useAuthStore } from '@/store/auth';
import { useTerminalStore, type TerminalTarget } from '@/store/terminals';
import { useTheme } from '@/store/theme';
import { TERMINAL_FONT, terminalFont, terminalTheme } from './theme';

/**
 * Open shells. They live outside of React, so they go on while somebody looks
 * at another page. What the Core says and expects is in its operate/terminal.ts.
 */

interface Shell {
  term: Terminal;
  fit: FitAddon;
  socket: WebSocket | null;
  /** Holds the terminal, and moves with it from page to page. */
  frame: HTMLDivElement;
}

const shells = new Map<string, Shell>();
const encoder = new TextEncoder();
/** Tell the Core after this many bytes that they are on the screen. It waits after 256 KiB. */
const TAKEN = 32 * 1024;
const PASTE = 64 * 1024;

let serial = 0;
/** What fit last time is the best guess for the next one. */
let size = { cols: 100, rows: 30 };

function send(socket: WebSocket | null, data: string | Uint8Array<ArrayBuffer>): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(data);
}

/** Opens a shell. Fails when the Core refuses, for one because it wants to be sure who is asking. */
export async function openShell(target: TerminalTarget): Promise<void> {
  const [{ ticket }] = await Promise.all([endpoints.operate.openTerminal({ host: target.host, container: target.container, ...size }), terminalFont()]);
  const { add, change } = useTerminalStore.getState();
  const id = `t${++serial}`;

  const term = new Terminal({ ...size, fontFamily: TERMINAL_FONT, fontSize: 13, lineHeight: 1.2, theme: terminalTheme(), minimumContrastRatio: 4.5, scrollback: 10_000, cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const frame = document.createElement('div');
  frame.className = 'h-full w-full';
  const shell: Shell = { term, fit, socket: new WebSocket(`${WS_URL}/terminal`), frame };
  const socket = shell.socket!;
  socket.binaryType = 'arraybuffer';
  shells.set(id, shell);
  add({ ...target, id, status: 'opening', login: '', recording: false, message: '' });
  guard();

  let taken = 0;
  let ended = false;
  const end = (message: string) => {
    if (ended) return;
    ended = true;
    shell.socket = null;
    term.options.cursorBlink = false;
    term.options.disableStdin = true;
    if (shells.has(id)) change(id, { status: 'closed', message });
    void queryClient.invalidateQueries({ queryKey: ['operate', 'terminals'] });
    guard();
  };

  socket.onopen = () => socket.send(JSON.stringify({ ticket }));
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
    if (typeof data !== 'string') {
      term.write(new Uint8Array(data), () => {
        taken += data.byteLength;
        if (taken < TAKEN) return;
        send(socket, JSON.stringify({ type: 'taken', bytes: taken }));
        taken = 0;
      });
      return;
    }
    const said = JSON.parse(data) as { type: 'opened'; login: string; recording: boolean } | { type: 'closed'; message: string };
    if (said.type === 'closed') return end(said.message);
    change(id, { status: 'open', login: said.login, recording: said.recording });
    // It was fitted to its place while the connection was made
    send(socket, JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    void queryClient.invalidateQueries({ queryKey: ['operate', 'terminals'] });
  };
  socket.onclose = ({ code }) => end(code === 4401 ? 'Nexora did not accept the request. Try again.' : 'The connection to Nexora was lost.');

  term.onData((text) => {
    const bytes = encoder.encode(text);
    for (let at = 0; at < bytes.length; at += PASTE) send(socket, bytes.slice(at, at + PASTE));
  });
  term.onBinary((text) => send(socket, Uint8Array.from(text, (c) => c.charCodeAt(0))));
  term.onResize((now) => {
    size = now;
    send(socket, JSON.stringify({ type: 'resize', ...now }));
  });
  term.attachCustomKeyEventHandler((e) => {
    if (!e.ctrlKey || !e.shiftKey || e.type !== 'keydown') return true;
    // Ctrl+C belongs to the shell, so copying is one key more, as in other terminals
    if (e.code === 'KeyC') {
      e.preventDefault();
      document.execCommand('copy');
      return false;
    }
    // Tab belongs to the shell, too: this is the way out with a keyboard
    if (e.code === 'KeyX') {
      e.preventDefault();
      document.getElementById(tabId(id))?.focus();
      return false;
    }
    return e.code !== 'KeyV';
  });
}

export const tabId = (id: string) => `terminal-tab-${id}`;

/** Puts a shell on the page. Returns how to take it off again without ending it. */
export function mountShell(id: string, place: HTMLElement): () => void {
  const shell = shells.get(id);
  if (!shell) return () => undefined;
  const { term, fit, frame } = shell;
  place.append(frame);
  if (!term.element) term.open(frame);
  const adjust = () => {
    const best = fit.proposeDimensions();
    if (!best || !Number.isFinite(best.cols) || !Number.isFinite(best.rows)) return;
    const { cols, rows } = cleanSize(best.cols, best.rows);
    if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
  };
  let frameId = 0;
  const watch = new ResizeObserver(() => {
    cancelAnimationFrame(frameId);
    frameId = requestAnimationFrame(adjust);
  });
  watch.observe(place);
  adjust();
  term.focus();
  return () => {
    watch.disconnect();
    cancelAnimationFrame(frameId);
    frame.remove();
  };
}

/** Keys a phone has no button for. */
export function pressKeys(id: string, keys: string): void {
  const shell = shells.get(id);
  if (!shell) return;
  shell.term.input(keys);
  shell.term.focus();
}

/** Ends a shell and takes its tab away. */
export function closeShell(id: string): void {
  const shell = shells.get(id);
  shells.delete(id);
  useTerminalStore.getState().remove(id);
  shell?.socket?.close(1000);
  shell?.term.dispose();
  shell?.frame.remove();
  guard();
}

const stay = (e: BeforeUnloadEvent) => e.preventDefault();

/** Reloading ends every shell, so the browser asks first while there is one. */
function guard(): void {
  const running = [...shells.values()].some((s) => s.socket !== null);
  if (running) window.addEventListener('beforeunload', stay);
  else window.removeEventListener('beforeunload', stay);
}

useTheme.subscribe(() => {
  for (const { term } of shells.values()) term.options.theme = terminalTheme();
});

useAuthStore.subscribe((s) => {
  if (s.status === 'anonymous') for (const id of [...shells.keys()]) closeShell(id);
});
