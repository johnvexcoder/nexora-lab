import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Boards are laid out for a screen about this wide; larger ones get larger print. */
const DESIGNED_FOR = 1600;
const IDLE_MS = 3_000;

const zoomNow = () => Math.min(4, Math.max(1, window.innerWidth / DESIGNED_FOR));

/** A whole screen for a board. `awake` says that somebody is at the mouse. */
export function Stage({ fullScreen, onExit, children }: { fullScreen?: boolean; onExit?: () => void; children: (awake: boolean) => ReactNode }) {
  const [zoom, setZoom] = useState(zoomNow);
  const [awake, setAwake] = useState(true);
  const exit = useRef(onExit);
  useEffect(() => {
    exit.current = onExit;
  });

  useEffect(() => {
    const resize = () => setZoom(zoomNow());
    let timer = window.setTimeout(() => setAwake(false), IDLE_MS);
    const wake = () => {
      setAwake(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAwake(false), IDLE_MS);
    };
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, []);

  useEffect(() => {
    if (!fullScreen) return;
    // Some browsers refuse; then it fills the window
    document.documentElement.requestFullscreen?.().catch(() => undefined);
    let entered = false;
    const change = () => {
      if (document.fullscreenElement) entered = true;
      else if (entered) exit.current?.();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) exit.current?.();
    };
    document.addEventListener('fullscreenchange', change);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('fullscreenchange', change);
      window.removeEventListener('keydown', key);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [fullScreen]);

  return (
    <div className={cn('fixed inset-0 z-40 overflow-hidden bg-base', !awake && 'cursor-none')}>
      <div className="flex h-full w-full flex-col" style={{ zoom }}>
        {children(awake)}
      </div>
    </div>
  );
}
