import { BellRing, BookOpenCheck, Boxes, ChartLine, LayoutDashboard, LayoutGrid, Network, PackageCheck, ScrollText, Server, Settings, SquareTerminal, type LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Second key of the `g <key>` navigation chord. */
  chord: string;
  end?: boolean;
  /** Short line shown in the command palette. */
  hint: string;
  /** Left out for people without it. */
  permission?: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

/** Single source of truth for the sidebar, bottom nav, ⌘K and shortcuts. */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Monitor',
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard, chord: 'o', end: true, hint: 'Fleet health at a glance' },
      { to: '/boards', label: 'Dashboards', icon: LayoutGrid, chord: 'd', hint: 'Boards you put together, wallboards and the status page', permission: 'dashboard.view' },
      { to: '/servers', label: 'Fleet', icon: Server, chord: 'f', hint: 'Hosts, hypervisors and appliances' },
      { to: '/workloads', label: 'Workloads', icon: Boxes, chord: 'w', hint: 'VMs, LXC and containers' },
      { to: '/explore', label: 'Metrics', icon: ChartLine, chord: 'm', hint: 'Compare hosts over time' },
      { to: '/logs', label: 'Logs', icon: ScrollText, chord: 'l', hint: 'Search hosts and containers, live' },
      { to: '/network', label: 'Topology', icon: Network, chord: 't', hint: 'Live network map' },
    ],
  },
  {
    label: 'Respond',
    items: [{ to: '/alerts', label: 'Alerts', icon: BellRing, chord: 'a', hint: 'Incidents, rules, silences and channels' }],
  },
  {
    label: 'Operate',
    items: [
      { to: '/runbooks', label: 'Runbooks', icon: BookOpenCheck, chord: 'r', hint: 'Routine work, runs and everything that was done', permission: 'runbooks.view' },
      { to: '/updates', label: 'Updates', icon: PackageCheck, chord: 'u', hint: 'Pending packages on every host', permission: 'runbooks.view' },
      { to: '/terminal', label: 'Terminal', icon: SquareTerminal, chord: 'c', hint: 'A shell on a host or in a container', permission: 'terminal.open' },
    ],
  },
  {
    label: 'Configure',
    items: [{ to: '/settings', label: 'Settings', icon: Settings, chord: 's', hint: 'Agents, users, integrations, backups' }],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** Page title for the topbar breadcrumb. */
export function sectionFor(pathname: string): NavItem | undefined {
  return [...NAV_ITEMS]
    .sort((a, b) => b.to.length - a.to.length)
    .find((item) => (item.end ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`)));
}

/** Routes whose content reads the global time range. */
export function routeUsesTimeRange(pathname: string): boolean {
  return pathname === '/explore' || pathname === '/logs' || routeShowsTimeRange(pathname);
}

/** Routes where the top bar carries the picker; Metrics and Logs have their own. */
export function routeShowsTimeRange(pathname: string): boolean {
  return /^\/servers\/[^/]+$/.test(pathname);
}
