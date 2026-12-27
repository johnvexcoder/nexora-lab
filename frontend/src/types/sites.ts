import type { AlertSeverity } from './alerts';

/** How a place is doing. */
export interface SiteSummary {
  /** The hosts there, by the id they have on their pages. */
  hosts: string[];
  total: number;
  offline: number;
  degraded: number;
  alerts: number;
  worst: AlertSeverity | null;
}

export interface Site extends SiteSummary {
  id: string;
  name: string;
  note: string;
  /** Hosts put there themselves, by key. Others are there with the machine they run on. Only for who may change sites. */
  own?: string[];
}

export interface Place {
  key: string;
  id: string;
  name: string;
  parent: string | null;
}

export interface SitesResponse {
  sites: Site[];
  /** Hosts nobody has put anywhere. */
  elsewhere: SiteSummary;
  places?: Place[];
}

export interface SiteInput {
  name: string;
  note: string;
  hosts: string[];
}
