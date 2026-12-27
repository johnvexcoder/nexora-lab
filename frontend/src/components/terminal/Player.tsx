import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { formatMoment } from '@/lib/alerts';
import { parseCast, type Cast } from '@/lib/cast';
import type { TerminalSession } from '@/types/operate';
import { TERMINAL_FONT, terminalFont, terminalTheme } from './theme';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function PlayerDialog({ session: s, now, onClose }: { session: TerminalSession; now: number; onClose: () => void }) {
  const { data, error } = useQuery({
    queryKey: ['operate', 'recording', s.id],
    queryFn: async () => {
      const [text] = await Promise.all([endpoints.operate.recording(s.id), terminalFont()]);
      return { cast: parseCast(text) };
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  return (
    <Modal open onClose={onClose} title={s.container ? `${s.container} on ${s.hostName}` : s.hostName} subtitle={`${s.by}, ${formatMoment(s.startedAt, now)}. What was printed, not what was typed.`} size="xl" className="max-w-5xl!">
      {data?.cast ? data.cast.events.length > 0 ? <Player cast={data.cast} /> : <p className="text-[13px] text-text-muted">Nothing was printed.</p> : data ? <p className="text-[13px] text-text-muted">This recording can not be read.</p> : !error && <Skeleton className="h-80" />}
      <Problem error={error} />
    </Modal>
  );
}

function Player({ cast }: { cast: Cast }) {
  const place = useRef<HTMLDivElement>(null);
  const screen = useRef<{ term: Terminal; next: number } | null>(null);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<'1' | '2' | '4'>('1');
  const over = at >= cast.duration;

  useEffect(() => {
    const box = place.current!;
    // As large as fits, with the buttons still in sight: a big terminal gets smaller letters
    const sizes = [cast, ...cast.events.filter((e) => e.kind === 'size')];
    const [cols, rows] = [Math.max(...sizes.map((s) => s.cols)), Math.max(...sizes.map((s) => s.rows))];
    const fontSize = Math.min(13, Math.max(6, Math.min((box.clientWidth - 26) / (cols * 0.602), (window.innerHeight * 0.7 - 150) / (rows * 1.32))));
    const term = new Terminal({ cols: cast.cols, rows: cast.rows, fontFamily: TERMINAL_FONT, fontSize, lineHeight: 1.2, theme: terminalTheme(), minimumContrastRatio: 4.5, scrollback: 5_000, disableStdin: true, cursorInactiveStyle: 'outline' });
    term.open(box);
    // Nothing to type here, and it must not keep the focus
    if (term.textarea) term.textarea.disabled = true;
    screen.current = { term, next: 0 };
    return () => {
      screen.current = null;
      term.dispose();
    };
  }, [cast]);

  // Shows what had been printed by then. Going back starts over from an empty screen.
  useEffect(() => {
    const s = screen.current;
    if (!s) return;
    if (s.next > 0 && cast.events[s.next - 1].at > at) {
      s.term.reset();
      s.term.resize(cast.cols, cast.rows);
      s.next = 0;
    }
    let text = '';
    const show = () => {
      if (text) s.term.write(text);
      text = '';
    };
    for (; s.next < cast.events.length && cast.events[s.next].at <= at; s.next++) {
      const e = cast.events[s.next];
      if (e.kind === 'output') text += e.text;
      else {
        show();
        s.term.resize(e.cols, e.rows);
      }
    }
    show();
  }, [cast, at]);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(time) {
      const passed = ((time - last) / 1_000) * Number(speed);
      last = time;
      setAt((t) => Math.min(cast.duration, t + Math.max(0, passed)));
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, cast]);

  useEffect(() => {
    if (over) setPlaying(false);
  }, [over]);

  function toggle() {
    if (over) setAt(0);
    setPlaying(over || !playing);
  }

  return (
    <div className="flex flex-col gap-3">
      <div ref={place} className="max-h-[calc(70dvh-7rem)] overflow-auto rounded-lg border border-surface-border bg-surface-input p-3" />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" icon={over ? <RotateCcw /> : playing ? <Pause /> : <Play />} onClick={toggle}>
          {over ? 'Again' : playing ? 'Pause' : 'Play'}
        </Button>
        <input
          type="range"
          aria-label="Position"
          aria-valuetext={`${clock(at)} of ${clock(cast.duration)}`}
          min={0}
          max={cast.duration}
          step="any"
          value={at}
          onChange={(e) => {
            setPlaying(false);
            setAt(e.target.valueAsNumber);
          }}
          className="min-w-32 flex-1 accent-accent"
        />
        <span className="text-xs text-text-muted tabular">
          {clock(at)} / {clock(cast.duration)}
        </span>
        <Segmented<'1' | '2' | '4'> label="Speed" size="xs" value={speed} onValueChange={setSpeed} options={[{ value: '1', label: '1×' }, { value: '2', label: '2×' }, { value: '4', label: '4×' }]} />
      </div>
      <p className="text-xs text-text-muted">Pauses are shortened to two seconds.</p>
    </div>
  );
}
