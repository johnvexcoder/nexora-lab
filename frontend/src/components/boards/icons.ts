import { Activity, BellRing, Box, ChartLine, Clock, Gauge, Hash, ListOrdered, Link, Network, ScrollText, Server, StickyNote, Table2, type LucideIcon } from 'lucide-react';
import type { WidgetType } from '@/types/boards';

export const WIDGET_ICON: Record<WidgetType, LucideIcon> = {
  stat: Hash, gauge: Gauge, chart: ChartLine, top: ListOrdered, table: Table2, host: Server, container: Box, uptime: Activity,
  alerts: BellRing, logs: ScrollText, topology: Network, links: Link, text: StickyNote, clock: Clock,
};
