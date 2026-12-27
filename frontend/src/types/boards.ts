import type { HistoryRange } from './index';

export type BoardMetric = 'cpu' | 'ram' | 'disk' | 'temp' | 'netDown' | 'netUp' | 'load';
export type StatSubject = BoardMetric | 'hosts' | 'guests' | 'containers' | 'incidents';
export type Calc = 'avg' | 'max' | 'min' | 'sum';
export type TableColumn = 'status' | 'os' | 'ip' | BoardMetric | 'uptime';

export interface BoardLink {
  name: string;
  url: string;
  description: string;
  icon: string;
  /** What its dot is about: '', `host:<key>` or `container:<key>/<name>`. */
  watch: string;
}

/**
 * What each kind of widget can be told. Hosts are named by their key, or by
 * `$name` of a variable; an empty list means every host.
 */
export interface WidgetOptions {
  stat: { show: StatSubject; calc: Calc; hosts: string[]; trend: boolean };
  gauge: { metric: 'cpu' | 'ram' | 'disk' | 'temp'; calc: 'avg' | 'max'; hosts: string[] };
  chart: { metric: BoardMetric; agg: 'avg' | 'max'; hosts: string[]; range: HistoryRange | null; compare: boolean };
  table: { hosts: string[]; columns: TableColumn[] };
  top: { metric: BoardMetric; of: 'all' | 'hosts' | 'guests'; hosts: string[]; limit: number };
  host: { host: string };
  container: { container: string };
  logs: { query: string; limit: number; wrap: boolean };
  topology: Record<string, never>;
  alerts: { severity: 'critical' | 'warning' | 'info' | null; host: string; resolved: boolean; limit: number };
  uptime: { hosts: string[]; range: HistoryRange | null };
  links: { links: BoardLink[] };
  text: { text: string };
  clock: { timeZone: string; seconds: boolean };
}
export type WidgetType = keyof WidgetOptions;

/** Place and size on a grid. */
export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type WidgetOf<T extends WidgetType> = T extends WidgetType ? Box & { type: T; title: string; options: WidgetOptions[T] } : never;
export type Widget = WidgetOf<WidgetType>;

export interface BoardVariable {
  /** `$name` stands for it. */
  name: string;
  label: string;
  kind: 'host' | 'container';
  default: string;
}

export interface Board {
  name: string;
  description: string;
  range: HistoryRange;
  variables: BoardVariable[];
  widgets: Widget[];
}

/** What somebody may do with a board, and who changed it last. */
export interface BoardMeta {
  id: string;
  version: number;
  shared: boolean;
  mine: boolean;
  owner: string | null;
  canEdit: boolean;
  updatedBy: string;
  updatedAt: number;
}

export interface BoardSummary extends BoardMeta {
  name: string;
  description: string;
  widgets: Array<Omit<Box, 'id'> & { type: WidgetType }>;
}

export interface BoardDetail extends BoardMeta {
  board: Board;
}

export interface BoardTemplate {
  id: string;
  board: Board;
}

export interface PlaceContainer {
  name: string;
  running: boolean;
  image: string;
  ports: string[];
  /** '' when it has no health check. */
  health: string;
  /** Compose project, or ''. */
  project: string;
}

/** A host with its containers, to pick from and to look at. */
export interface PlaceHost {
  key: string;
  id: string;
  name: string;
  online: boolean;
  containers: PlaceContainer[];
}

/* ── Wallboards ─────────────────────────────────────────────────────── */

export interface WallInput {
  name: string;
  boards: string[];
  /** How long each board stays. */
  seconds: number;
  theme: 'dark' | 'light';
}

export interface Wall extends WallInput {
  id: string;
  createdBy: string;
  createdAt: number;
  seenAt: number | null;
}

/** What a screen shows. */
export interface WallShow {
  name: string;
  seconds: number;
  theme: 'dark' | 'light';
  boards: Array<{ id: string; board: Board }>;
}

/* ── Status page ────────────────────────────────────────────────────── */

export type ItemState = 'up' | 'degraded' | 'down' | 'maintenance' | 'unknown';
export type NoticeKind = 'info' | 'problem' | 'maintenance';

export interface StatusItem {
  id: string;
  name: string;
  description: string;
  kind: 'host' | 'container' | 'stack';
  /** A host's key, or `<host key>/<container or compose project>`. */
  target: string;
}

export interface StatusNotice {
  id: string;
  kind: NoticeKind;
  title: string;
  text: string;
  startsAt: number;
  endsAt: number | null;
  items: string[];
}

export interface StatusPageInput {
  enabled: boolean;
  title: string;
  intro: string;
  timeZone: string;
  days: 30 | 60 | 90;
  groups: Array<{ name: string; items: StatusItem[] }>;
  notices: StatusNotice[];
}

export interface PublicStatusItem {
  name: string;
  description: string;
  state: ItemState;
  uptime: number | null;
  /** Percent per day, oldest first. */
  days: Array<number | null>;
}

export type PublicNotice = Omit<StatusNotice, 'id'>;

export interface PublicStatusPage {
  title: string;
  intro: string;
  timeZone: string;
  days: string[];
  groups: Array<{ name: string; items: PublicStatusItem[] }>;
  notices: PublicNotice[];
  updatedAt: number;
}
