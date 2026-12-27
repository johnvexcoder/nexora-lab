import { useEffect, useRef, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { LogLine } from '@/types';
import { LogLineDetails } from './LogLineDetails';
import { LogRow } from './LogRow';

/** Lines newest first. Only what is on screen is in the page. */
export function LogList({
  lines,
  terms,
  query,
  withDay,
  wrap,
  expanded,
  onExpand,
  onQuery,
  onContext,
  onAtTop,
  onNearEnd,
  scrollKey,
  footer,
}: {
  lines: LogLine[];
  terms: string[];
  query: string;
  withDay: boolean;
  wrap: boolean;
  expanded: number | null;
  onExpand: (id: number | null) => void;
  onQuery: (query: string) => void;
  onContext: (line: LogLine) => void;
  onAtTop: (atTop: boolean) => void;
  onNearEnd: () => void;
  /** Changing it scrolls back to the newest line. */
  scrollKey: string;
  footer: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    getItemKey: (i) => lines[i].id,
    estimateSize: () => 28,
    overscan: 20,
  });
  const items = virtual.getVirtualItems();
  const last = items.at(-1)?.index ?? 0;

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [scrollKey]);

  const nearEnd = lines.length > 0 && last >= lines.length - 30;
  useEffect(() => {
    if (nearEnd) onNearEnd();
  }, [nearEnd, onNearEnd]);

  return (
    <div
      ref={scroller}
      onScroll={(e) => onAtTop(e.currentTarget.scrollTop < 8)}
      tabIndex={0}
      role="region"
      aria-label="Log lines, newest first"
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
    >
      <ol className="relative w-full" style={{ height: virtual.getTotalSize() }}>
        {items.map((item) => {
          const line = lines[item.index];
          const open = expanded === line.id;
          return (
            <li key={item.key} ref={virtual.measureElement} data-index={item.index} aria-setsize={-1} aria-posinset={item.index + 1} className="absolute top-0 left-0 w-full" style={{ transform: `translateY(${item.start}px)` }}>
              <LogRow line={line} terms={terms} withDay={withDay} wrap={wrap} expanded={open} onToggle={() => onExpand(open ? null : line.id)} />
              {open && <LogLineDetails line={line} terms={terms} query={query} onQuery={onQuery} onContext={() => onContext(line)} />}
            </li>
          );
        })}
      </ol>
      {footer}
    </div>
  );
}
