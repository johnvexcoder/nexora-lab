import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';

const FONT_FAMILY = "'Inter Variable', ui-sans-serif, system-ui, sans-serif";

export function chartOption(series: EChartsOption['series'], extra: Partial<EChartsOption> = {}): EChartsOption {
  return {
    backgroundColor: 'transparent',
    animationDuration: 400,
    animationDurationUpdate: 300,
    animationEasing: 'cubicOut',
    animationEasingUpdate: 'cubicOut',
    textStyle: { fontFamily: FONT_FAMILY },
    ...extra,
    series,
  };
}

interface EChartProps {
  option: EChartsOption;
  className?: string;
  /** Pixels, or '100%' of a box that has a height. */
  height?: number | '100%';
  notMerge?: boolean;
  /** Text alternative for the canvas. */
  label?: string;
  /** Drag across the plot to pick an x-axis span. Needs `brush` in the option. */
  onSelectRange?: (from: number, to: number) => void;
  /** Series to bring forward, by name. */
  highlight?: string | null;
}

export function EChart({ option, className, height = 260, notMerge = true, label, onSelectRange, highlight }: EChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const selectRef = useRef(onSelectRange);
  const selectable = Boolean(onSelectRange);

  useEffect(() => {
    selectRef.current = onSelectRange;
  }, [onSelectRange]);

  useEffect(() => {
    if (!containerRef.current) return;
    // On a wallboard the whole page is enlarged; lines have to stay sharp
    const zoom = (containerRef.current as { currentCSSZoom?: number }).currentCSSZoom ?? 1;
    const chart = echarts.init(containerRef.current, undefined, { renderer: 'canvas', devicePixelRatio: window.devicePixelRatio * zoom });
    chartRef.current = chart;

    chart.on('brushEnd', (event) => {
      const span = (event as { areas?: Array<{ coordRange?: [number, number] }> }).areas?.[0]?.coordRange;
      chart.dispatchAction({ type: 'brush', areas: [] });
      if (span) selectRef.current?.(Math.round(Math.min(...span)), Math.round(Math.max(...span)));
    });

    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(containerRef.current);

    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(option, { notMerge });
    if (selectable) {
      chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'lineX', brushMode: 'single' } });
    }
  }, [option, notMerge, selectable]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !highlight) return;
    chart.dispatchAction({ type: 'highlight', seriesName: highlight });
    return () => {
      if (!chart.isDisposed()) chart.dispatchAction({ type: 'downplay', seriesName: highlight });
    };
  }, [highlight, option]);

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ height, width: '100%' }}
      {...(label ? { role: 'img', 'aria-label': label } : {})}
    />
  );
}
