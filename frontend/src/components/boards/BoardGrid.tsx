import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { GripHorizontal } from 'lucide-react';
import { useSize } from '@/hooks/useSize';
import { isSmall, nameOf, WIDGETS } from '@/lib/boards';
import { COLUMNS, GAP, grow, heightOf, isArrow, moveTo, nudge, resizeTo, ROW, tidy, twoColumns } from '@/lib/grid';
import { cn } from '@/lib/utils';
import type { Box, Widget } from '@/types/boards';
import { WidgetView } from './WidgetView';

/** From this width on a board looks as it was laid out. */
const WIDE = 780;
/** From this one on, two larger widgets fit next to each other. */
const MEDIUM = 600;
/** Rows get no lower than this to fit a screen. */
const LOWEST = 30;

export interface GridEditing {
  selected: string | null;
  onSelect: (id: string | null) => void;
  onChange: (widgets: Widget[]) => void;
  onRemove: (id: string) => void;
  /** Off on small screens: there the board is not laid out as it is. */
  canArrange: boolean;
}

interface Drag {
  id: string;
  kind: 'move' | 'resize';
  /** Where the pointer took hold of it. */
  hold: { x: number; y: number };
  start: Widget[];
  layout: Widget[];
  /** The widget itself, following the pointer. */
  free: { left: number; top: number; width: number; height: number };
}

/** The widgets of a board, each in its place. */
export function BoardGrid({ widgets, fit, editing }: { widgets: Widget[]; fit?: boolean; editing?: GridEditing }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The same, for listeners that cannot wait for the next render. */
  const live = useRef<Drag | null>(null);
  const update = (d: Drag | null) => {
    live.current = d;
    setDrag(d);
  };
  const [said, setSaid] = useState('');
  const pointer = useRef({ x: 0, y: 0 });

  const arranged = Boolean(editing?.canArrange) || size.width >= WIDE;
  const tidied = useMemo(() => tidy(widgets), [widgets]);
  const layout = useMemo<Widget[]>(() => {
    if (drag) return drag.layout;
    return arranged ? tidied : twoColumns(tidied, (w) => (size.width >= MEDIUM ? w.w <= 6 : isSmall(w.type)));
  }, [drag, arranged, tidied, size.width]);

  const columns = arranged ? COLUMNS : 2;
  const rows = heightOf(layout);
  const unit = Math.max(0, (size.width - (columns - 1) * GAP) / columns);
  // On a phone there is nothing to fit: it scrolls
  const fits = Boolean(fit) && arranged && rows > 0;
  const row = fits ? Math.max(LOWEST, (size.height - (rows - 1) * GAP) / rows) : ROW;
  const place = (b: Box) => ({ left: b.x * (unit + GAP), top: b.y * (row + GAP), width: b.w * unit + (b.w - 1) * GAP, height: b.h * row + (b.h - 1) * GAP });

  const follow = (d: Drag): Drag => {
    const at = box.current!.getBoundingClientRect();
    const item = d.start.find((w) => w.id === d.id)!;
    const was = place(item);
    const [px, py] = [pointer.current.x - at.left, pointer.current.y - at.top];
    if (d.kind === 'move') {
      const free = { ...was, left: px - d.hold.x, top: py - d.hold.y };
      return { ...d, free, layout: moveTo(d.start, d.id, { x: free.left / (unit + GAP), y: free.top / (row + GAP) }) };
    }
    const min = WIDGETS[item.type].min;
    const free = { ...was, width: Math.max(min.w * unit, px - was.left + d.hold.x), height: Math.max(min.h * row, py - was.top + d.hold.y) };
    return { ...d, free, layout: resizeTo(d.start, d.id, { w: (free.width + GAP) / (unit + GAP), h: (free.height + GAP) / (row + GAP) }, min) };
  };
  const followRef = useRef(follow);
  useEffect(() => {
    followRef.current = follow;
  });

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const cancel = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      live.current = null;
      setDrag(null);
    };
    // At the edge of what scrolls, scroll on
    let scroller = box.current?.parentElement ?? null;
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    let frame = requestAnimationFrame(function step() {
      if (scroller) {
        const edge = scroller.getBoundingClientRect();
        const up = pointer.current.y - edge.top - 48;
        const down = pointer.current.y - edge.bottom + 48;
        const by = up < 0 ? up / 4 : down > 0 ? down / 4 : 0;
        if (by !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop += by;
          if (scroller.scrollTop !== before && live.current) setDrag((live.current = followRef.current(live.current)));
        }
      }
      frame = requestAnimationFrame(step);
    });
    window.addEventListener('keydown', cancel, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', cancel, true);
    };
  }, [dragging]);

  /** Take hold of a widget. It only moves once the pointer has gone a little way. */
  function grab(e: ReactPointerEvent<HTMLElement>, id: string, kind: Drag['kind']) {
    if (!editing || e.button !== 0) return;
    const target = e.currentTarget;
    const from = { x: e.clientX, y: e.clientY };
    const at = box.current!.getBoundingClientRect();
    const item = tidied.find((w) => w.id === id)!;
    const was = place(item);
    const hold = kind === 'move' ? { x: from.x - at.left - was.left, y: from.y - at.top - was.top } : { x: was.left + was.width - (from.x - at.left), y: was.top + was.height - (from.y - at.top) };
    let going = false;
    // Fingers scroll the page unless they are on a handle
    const canDrag = editing.canArrange && (e.pointerType !== 'touch' || target.dataset.handle !== undefined);
    // At once: a quick move is outside of it with the first event
    if (canDrag) target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      pointer.current = { x: ev.clientX, y: ev.clientY };
      if (!going) {
        if (!canDrag || Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 4) return;
        going = true;
        update(followRef.current({ id, kind, hold, start: tidied, layout: tidied, free: was }));
      } else if (live.current) {
        // Nothing after Escape: then it stays where it was
        update(followRef.current(live.current));
      }
    };
    const stop = (ev: PointerEvent) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
      const done = live.current;
      if (!going || !done) return;
      update(null);
      if (ev.type === 'pointercancel') return;
      editing.onSelect(id);
      if (done.layout.some((w, i) => w !== done.start[i])) editing.onChange(done.layout);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
  }

  function onKey(e: KeyboardEvent, w: Widget) {
    if (!editing) return;
    if (isArrow(e.key) && editing.canArrange) {
      e.preventDefault();
      const next = e.shiftKey ? resizeTo(tidied, w.id, grow(w, e.key), WIDGETS[w.type].min) : nudge(tidied, w.id, e.key);
      const now = next.find((x) => x.id === w.id)!;
      setSaid(e.shiftKey ? `${now.w} columns wide, ${now.h} rows high` : `Column ${now.x + 1}, row ${now.y + 1}`);
      if (next !== tidied) editing.onChange(next);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      editing.onRemove(w.id);
    } else if (e.key === 'Escape') {
      editing.onSelect(null);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      editing.onSelect(w.id);
    }
  }

  const ghost = drag && layout.find((w) => w.id === drag.id);
  return (
    <div
      ref={box}
      className={cn('relative w-full', fits && 'h-full', editing?.canArrange && 'min-h-64')}
      style={fits ? undefined : { height: rows * (row + GAP) - (rows > 0 ? GAP : 0) + (editing ? 80 : 0) }}
      onPointerDown={(e) => { if (editing && e.target === e.currentTarget) editing.onSelect(null); }}
    >
      {ghost && <div className="absolute rounded-card border border-dashed border-accent/60 bg-accent/10" style={place(ghost)} aria-hidden="true" />}
      {size.width > 0 &&
        layout.map((w) => {
          const held = drag?.id === w.id;
          const { left, top, width, height } = held ? drag.free : place(w);
          const selected = editing?.selected === w.id;
          return (
            <div
              key={w.id}
              id={editing ? `widget-${w.id}` : undefined}
              className={cn('absolute top-0 left-0', editing && !held && 'transition-[transform,width,height] duration-200 ease-out-quint motion-reduce:transition-none', held ? 'z-20 opacity-90 shadow-popover' : 'hover:z-10 focus-within:z-10')}
              style={{ transform: `translate(${left}px, ${top}px)`, width, height }}
            >
              <WidgetView widget={w} />
              {editing && (
                <div className="group/edit absolute inset-0">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected}
                    aria-label={`${nameOf(w)}. ${WIDGETS[w.type].label}, column ${w.x + 1}, row ${w.y + 1}`}
                    aria-describedby={editing.canArrange ? 'board-keys' : undefined}
                    onPointerDown={(e) => grab(e, w.id, 'move')}
                    onClick={() => editing.onSelect(w.id)}
                    onKeyDown={(e) => onKey(e, w)}
                    className={cn(
                      'absolute inset-0 rounded-card outline-hidden transition-shadow select-none focus-visible:ring-2 focus-visible:ring-accent',
                      editing.canArrange && (held ? 'cursor-grabbing' : 'cursor-grab'),
                      selected ? 'ring-2 ring-accent' : 'hover:ring-1 hover:ring-text-faint',
                    )}
                  />
                  {editing.canArrange && (
                    <>
                      <span
                        data-handle
                        aria-hidden="true"
                        onPointerDown={(e) => grab(e, w.id, 'move')}
                        className={cn('absolute top-0 left-1/2 flex h-5 w-12 -translate-x-1/2 cursor-grab touch-none items-center justify-center rounded-b-lg bg-surface-elevated text-text-muted', selected ? 'opacity-100' : 'opacity-0 group-hover/edit:opacity-100')}
                      >
                        <GripHorizontal className="size-3.5" />
                      </span>
                      <span
                        data-handle
                        aria-hidden="true"
                        onPointerDown={(e) => grab(e, w.id, 'resize')}
                        className={cn('absolute right-0 bottom-0 size-6 cursor-nwse-resize touch-none after:absolute after:right-1.5 after:bottom-1.5 after:size-2.5 after:rounded-br-sm after:border-r-2 after:border-b-2 after:border-text-muted', selected ? 'after:border-accent' : 'opacity-0 group-hover/edit:opacity-100')}
                      />
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      {editing && (
        <>
          <p id="board-keys" className="sr-only">Arrow keys move it, Shift and arrow keys change its size, Delete takes it away.</p>
          <p className="sr-only" role="status">{said}</p>
        </>
      )}
    </div>
  );
}
