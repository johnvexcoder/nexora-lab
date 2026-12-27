import { useMemo, useRef, useState } from 'react';
import { ExplorerChart, type PlottedHost } from '@/components/charts/ExplorerChart';
import { useMetricsQuery } from '@/hooks/useMetrics';
import { useSize } from '@/hooks/useSize';
import { titleOf } from '@/lib/boards';
import { assignSlots, defaultHosts, EMPTY_SLOTS, isComparable, MAX_PLOTTED, type Slots } from '@/lib/explorer';
import { TIME_RANGES } from '@/store/timeRange';
import type { WidgetOf } from '@/types/boards';
import { Frame, Hint, Loading, Trouble } from './Frame';
import { useHosts, useScene } from './scene';

/** Lines wide enough for a name at their end. */
const NAMES_FROM = 640;

export function ChartWidget({ widget }: { widget: WidgetOf<'chart'> }) {
  const { metric, agg, hosts: refs, compare } = widget.options;
  const scene = useScene();
  const range = widget.options.range ?? scene.range;
  const rows = useHosts(refs);
  const box = useRef<HTMLDivElement>(null);
  const { width } = useSize(box);
  const { data, error, isPlaceholderData } = useMetricsQuery(metric, agg, { range, custom: null }, compare);

  // Which hosts: those that were asked for, or the busiest. Picked once per
  // question, so that no line changes its colour while somebody reads it.
  const wanted = rows.map((r) => r.id).join('\n');
  const question = `${metric}|${agg}|${range}|${wanted}`;
  const [picked, setPicked] = useState<{ question: string; slots: Slots }>({ question: '', slots: EMPTY_SLOTS });
  if (data && !isPlaceholderData && rows.length > 0 && picked.question !== question) {
    const ids = new Set(rows.map((r) => r.id));
    const list = data.series.filter((s) => ids.has(s.hostId));
    setPicked({ question, slots: assignSlots(picked.slots, defaultHosts(metric, list)) });
  }

  const plotted = useMemo<PlottedHost[]>(() => {
    const now = new Map(data?.series.map((s) => [s.hostId, s]));
    const before = new Map(data?.previous?.series.map((s) => [s.hostId, s]));
    return picked.slots.flatMap((id, slot) => {
      const s = id === null ? undefined : now.get(id);
      if (!s) return [];
      const old = before.get(s.hostId);
      return [{ hostId: s.hostId, name: s.name, slot, values: s.values, previous: old && isComparable(s, old) ? old.values : null }];
    });
  }, [data, picked]);

  const title = titleOf(widget);
  const left = rows.length - plotted.length;
  const when = TIME_RANGES.find((r) => r.value === range)?.long ?? range;
  return (
    <Frame title={title} meta={plotted.length === 1 ? `${plotted[0].name}, ${when.toLowerCase()}` : when} flush>
      <div ref={box} className="flex h-full min-h-0 flex-col px-1.5 pb-1.5">
        {!data || !scene.ready ? (
          <div className="h-full px-2 pb-2">{error ? <Trouble error={error} /> : <Loading />}</div>
        ) : plotted.length === 0 ? (
          <Hint>{rows.length === 0 ? 'This host is not there any more.' : 'Nothing was recorded in this time.'}</Hint>
        ) : (
          <>
            {(plotted.length > 1 || plotted.some((p) => p.previous)) && (
              <ul className="flex max-h-9 flex-wrap items-center gap-x-3.5 gap-y-0.5 overflow-hidden px-2 text-xs text-text-secondary" aria-label="Legend">
                {plotted.map((h) => (
                  <li key={h.hostId} className="flex min-w-0 items-center gap-1.5">
                    <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: `rgb(var(--series-${h.slot + 1}))` }} aria-hidden="true" />
                    <span className="truncate">{h.name}</span>
                  </li>
                ))}
                {plotted.some((p) => p.previous) && (
                  <li className="flex items-center gap-1.5 text-text-muted">
                    <span className="h-0.5 w-3.5 bg-[repeating-linear-gradient(90deg,currentColor_0_3px,transparent_3px_5.5px)]" aria-hidden="true" />
                    before that
                  </li>
                )}
                {left > 0 && rows.length > MAX_PLOTTED && <li className="text-text-muted">busiest {plotted.length} of {rows.length}</li>}
              </ul>
            )}
            <div className="min-h-0 flex-1">
              <ExplorerChart result={data} hosts={plotted} directLabels={width >= NAMES_FROM && plotted.length > 1 && plotted.length <= 4} height="100%" label={`${title} of ${plotted.map((p) => p.name).join(', ')}. ${when}.`} />
            </div>
          </>
        )}
      </div>
    </Frame>
  );
}
