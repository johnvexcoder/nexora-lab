import { memo } from 'react';
import type { Widget } from '@/types/boards';
import { ChartWidget } from './Chart';
import { ClockWidget, LinksWidget, TextWidget } from './content';
import { AlertsWidget, LogsWidget, TopologyWidget } from './feeds';
import { GaugeWidget, StatWidget, TopWidget } from './figures';
import { Guard } from './Frame';
import { ContainerWidget, HostWidget, TableWidget, UptimeWidget } from './hosts';

function pick(widget: Widget) {
  switch (widget.type) {
    case 'stat':
      return <StatWidget widget={widget} />;
    case 'gauge':
      return <GaugeWidget widget={widget} />;
    case 'chart':
      return <ChartWidget widget={widget} />;
    case 'table':
      return <TableWidget widget={widget} />;
    case 'top':
      return <TopWidget widget={widget} />;
    case 'host':
      return <HostWidget widget={widget} />;
    case 'container':
      return <ContainerWidget widget={widget} />;
    case 'logs':
      return <LogsWidget widget={widget} />;
    case 'topology':
      return <TopologyWidget widget={widget} />;
    case 'alerts':
      return <AlertsWidget widget={widget} />;
    case 'uptime':
      return <UptimeWidget widget={widget} />;
    case 'links':
      return <LinksWidget widget={widget} />;
    case 'text':
      return <TextWidget widget={widget} />;
    case 'clock':
      return <ClockWidget widget={widget} />;
  }
}

/** One widget. It draws itself again when it changes, not when it moves. */
export const WidgetView = memo(
  function WidgetView({ widget }: { widget: Widget }) {
    return <Guard about={widget.options}>{pick(widget)}</Guard>;
  },
  (a, b) => a.widget.type === b.widget.type && a.widget.title === b.widget.title && a.widget.options === b.widget.options,
);
