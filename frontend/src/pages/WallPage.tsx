import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ChevronLeft, ChevronRight, CloudOff, LayoutGrid, MonitorOff, Pause, Play } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { ROW_BUTTON } from '@/components/alerts/parts';
import { Alone } from '@/components/boards/Alone';
import { BoardGrid } from '@/components/boards/BoardGrid';
import { SceneProvider } from '@/components/boards/SceneProvider';
import { Stage } from '@/components/boards/Stage';
import { StageBar } from '@/components/boards/StageBar';
import { TooltipProvider } from '@/components/ui/primitives';
import { useWallShow } from '@/hooks/useBoards';
import { useTelemetry } from '@/hooks/useTelemetry';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useTheme } from '@/store/theme';
import type { WallShow } from '@/types/boards';

const DAY_MS = 86_400_000;
/** Lists that are longer than their box turn a page this often. */
const PAGE_MS = 8_000;

type Key = 'starting' | 'ready' | 'refused' | 'offline';

/**
 * A screen on the wall. Its link carries a token after the `#`, where it stays
 * out of server logs; the Core gives a cookie for it, and the address is clean again.
 */
export default function WallPage() {
  const [params] = useSearchParams();
  const preview = params.get('preview');
  const [token] = useState(() => (preview === null ? location.hash.slice(1) : ''));
  const [key, setKey] = useState<Key>(token ? 'starting' : 'ready');
  const bootstrap = useAuthStore((s) => s.bootstrap);

  // Somebody may be signed in here too; without knowing, some widgets wait
  useEffect(() => void bootstrap(), [bootstrap]);

  useEffect(() => {
    if (!token) return;
    let timer: number | undefined;
    let gone = false;
    const start = () =>
      endpoints.wall.start(token).then(
        () => {
          history.replaceState(null, '', '/wall');
          if (!gone) setKey('ready');
        },
        (err: unknown) => {
          if (gone) return;
          if (err instanceof ApiError && err.status === 401) return setKey('refused');
          // A screen that starts faster than the server tries again
          setKey('offline');
          timer = window.setTimeout(start, 10_000);
        },
      );
    void start();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [token]);

  if (key === 'refused') return <NotSetUp old />;
  if (key === 'offline') return <Unreachable />;
  if (key === 'starting') return <div className="h-dvh bg-base" />;
  return <Screen preview={preview} />;
}

const Page = ({ children }: { children: React.ReactNode }) => <div className="flex h-dvh items-center justify-center bg-base px-4">{children}</div>;

const NotSetUp = ({ old }: { old?: boolean }) => (
  <Page>
    <Alone icon={<MonitorOff />} title={old ? 'This link no longer works' : 'This screen is not set up'} text={<>Open Nexora on another device, go to Dashboards, then Wallboards, and make a {old ? 'new ' : ''}link for it.</>} />
  </Page>
);
const Unreachable = () => (
  <Page>
    <Alone icon={<CloudOff />} title="Nexora does not answer" text="This screen tries again every few seconds." />
  </Page>
);

function Screen({ preview }: { preview: string | null }) {
  const { data, error } = useWallShow(preview, true);
  const status = error instanceof ApiError ? error.status : null;
  const showAs = useTheme((s) => s.showAs);
  const theme = data?.theme;
  useEffect(() => {
    if (theme) showAs(theme);
  }, [theme, showAs]);

  // Before what it showed last: a screen that was taken away goes dark
  if (status === 401 || status === 403 || status === 404) {
    return preview === null ? <NotSetUp /> : (
      <Page><Alone icon={<MonitorOff />} title="There is nothing to preview" text={status === 404 ? 'This wallboard was deleted.' : 'Sign in to Nexora in this browser first.'} /></Page>
    );
  }
  if (!data) return error ? <Unreachable /> : <div className="h-dvh bg-base" />;
  if (data.boards.length === 0) {
    return (
      <Page><Alone icon={<LayoutGrid />} title="Nothing to show" text="The dashboards of this wallboard were deleted, or are no longer shared." /></Page>
    );
  }
  return (
    <TooltipProvider>
      <Rotation show={data} />
    </TooltipProvider>
  );
}

function Rotation({ show }: { show: WallShow }) {
  useTelemetry();
  useAwake();
  const [current, setCurrent] = useState(show.boards[0].id);
  const [paused, setPaused] = useState(false);
  /** Counts the turns, so that the bar at the top starts again. */
  const [turn, setTurn] = useState(0);
  // The one it was at may have been taken away
  const at = Math.max(0, show.boards.findIndex((b) => b.id === current));
  const { board, id } = show.boards[at];
  const several = show.boards.length > 1;

  const list = useRef(show.boards);
  useEffect(() => {
    list.current = show.boards;
  });
  const go = useCallback((by: number) => {
    setCurrent((was) => {
      const boards = list.current;
      const now = Math.max(0, boards.findIndex((b) => b.id === was));
      return boards[(now + by + boards.length) % boards.length].id;
    });
    setTurn((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!several || paused) return;
    const timer = window.setTimeout(() => go(1), show.seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [several, paused, show.seconds, turn, go]);

  useEffect(() => {
    if (!several) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === ' ') setPaused((p) => !p);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [several, go]);

  /** Hosts and incidents link into the app, where a screen may not go. */
  function stay(e: MouseEvent) {
    const link = e.target instanceof Element && e.target.closest('a');
    if (link && link.origin === location.origin) e.preventDefault();
  }

  return (
    <Stage>
      {(awake) => (
        <div className="flex h-full flex-col" onClickCapture={stay}>
          <StageBar name={board.name}>
            {several && (
              <>
                <span className={cn('flex items-center transition-opacity duration-300 focus-within:opacity-100', awake ? 'opacity-100' : 'opacity-0')}>
                  <button type="button" onClick={() => go(-1)} className={ROW_BUTTON} aria-label="Previous dashboard"><ChevronLeft className="size-4" /></button>
                  <button type="button" onClick={() => setPaused(!paused)} className={ROW_BUTTON} aria-label={paused ? 'Go on' : 'Stay on this one'}>{paused ? <Play className="size-4" /> : <Pause className="size-4" />}</button>
                  <button type="button" onClick={() => go(1)} className={ROW_BUTTON} aria-label="Next dashboard"><ChevronRight className="size-4" /></button>
                </span>
                <ol className="flex items-center gap-1.5" aria-label={`Dashboard ${at + 1} of ${show.boards.length}`}>
                  {show.boards.map((b, i) => (
                    <li key={b.id} className={cn('h-1 overflow-hidden rounded-full bg-surface-active transition-[width] duration-300', i === at ? 'w-8' : 'w-2')}>
                      {i === at && <span key={turn} className="block h-full origin-left bg-text-muted" style={paused ? undefined : { animation: `wall-turn ${show.seconds}s linear both` }} />}
                    </li>
                  ))}
                </ol>
              </>
            )}
          </StageBar>
          <TurnPages key={`pages ${id}`} off={awake} />
          <main id="wall-board" key={id} className="min-h-0 flex-1 animate-fade-in overflow-y-auto px-4 pb-4">
            <SceneProvider range={board.range} variables={board.variables}>
              <BoardGrid widgets={board.widgets} fit />
            </SceneProvider>
          </main>
        </div>
      )}
    </Stage>
  );
}

/** Nobody is there to scroll: long lists do it by themselves, unless somebody is at the mouse. */
function TurnPages({ off }: { off: boolean }) {
  useEffect(() => {
    if (off) return;
    const timer = window.setInterval(() => {
      const board = document.getElementById('wall-board');
      for (const box of board ? [board, ...board.querySelectorAll('.overflow-y-auto, .overflow-auto')] : []) {
        const left = box.scrollHeight - box.clientHeight - box.scrollTop;
        if (box.scrollHeight - box.clientHeight < 8) continue;
        // A little of the page before stays in sight
        box.scrollTo({ top: left < 4 ? 0 : box.scrollTop + Math.max(40, box.clientHeight - 48), behavior: 'smooth' });
      }
    }, PAGE_MS);
    return () => window.clearInterval(timer);
  }, [off]);
  return null;
}

/** Keeps the screen on, and loads the page anew once a day for updates of Nexora itself. */
function useAwake(): void {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const hold = () => {
      // Only over HTTPS; otherwise the screen's own settings decide
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock?.request('screen').then((l) => { lock = l; }, () => undefined);
    };
    hold();
    document.addEventListener('visibilitychange', hold);
    const reload = window.setInterval(() => {
      // Never onto an error page nobody is there to close
      void fetch('/', { method: 'HEAD', cache: 'no-store' }).then((res) => { if (res.ok) location.reload(); }, () => undefined);
    }, DAY_MS);
    return () => {
      document.removeEventListener('visibilitychange', hold);
      window.clearInterval(reload);
      void lock?.release().catch(() => undefined);
    };
  }, []);
}
