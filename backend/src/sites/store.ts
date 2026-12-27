import crypto from 'node:crypto';
import { z } from 'zod';
import { simulated } from '../alerts/store';
import { getDb } from '../db/database';
import type { Hosts, OperateHost } from '../operate/hosts';

/**
 * Sites: where hosts are, for labs in more than one place. A host belongs to
 * the site it was put in, or else to the one of the machine it runs on.
 */

const MAX_SITES = 50;

export const siteSchema = z
  .object({
    name: z.string().trim().min(1, 'give it a name').max(60),
    note: z.string().trim().max(200).default(''),
    /** Keys of the hosts that were put here themselves. */
    hosts: z.array(z.string().min(1).max(256)).max(500).default([]),
  })
  .strict();
export type SiteInput = z.output<typeof siteSchema>;

export interface Site {
  id: string;
  name: string;
  note: string;
  hosts: string[];
}

export function listSites(): Site[] {
  const db = getDb();
  const own = db.prepare('SELECT host, site_id FROM site_hosts').all() as Array<{ host: string; site_id: string }>;
  return (db.prepare('SELECT id, name, note FROM sites WHERE simulated = ? ORDER BY name COLLATE NOCASE').all(simulated()) as Array<Omit<Site, 'hosts'>>)
    .map((s) => ({ ...s, hosts: own.filter((h) => h.site_id === s.id).map((h) => h.host) }));
}

/** Which site every host is in, itself or through the machine underneath. */
export function siteMap(hosts: Hosts): Map<string, Site> {
  const sites = listSites();
  const own = new Map(sites.flatMap((s) => s.hosts.map((h) => [h, s] as const)));
  const found = new Map<string, Site>();
  for (const h of hosts.all()) {
    let place: OperateHost | undefined = h;
    for (let depth = 0; place && depth < 6; depth++) {
      const site = own.get(place.key);
      if (site) {
        found.set(h.key, site);
        break;
      }
      place = place.server.spec.parentId ? hosts.get(place.server.spec.parentId) : undefined;
    }
  }
  return found;
}

function put(id: string, input: SiteInput): void {
  const db = getDb();
  db.prepare('DELETE FROM site_hosts WHERE site_id = ?').run(id);
  // A host is in one place: putting it here takes it from there
  const add = db.prepare('INSERT INTO site_hosts (host, site_id) VALUES (?, ?) ON CONFLICT (host) DO UPDATE SET site_id = excluded.site_id');
  for (const host of new Set(input.hosts)) add.run(host, id);
}

const nameTaken = (name: string, except = '') => Boolean(getDb().prepare('SELECT 1 FROM sites WHERE name = ? COLLATE NOCASE AND id <> ? AND simulated = ?').get(name, except, simulated()));

/** Returns the site, or why it can't be made. */
export function createSite(input: SiteInput, now = Date.now()): Site | string {
  const db = getDb();
  if ((db.prepare('SELECT COUNT(*) AS n FROM sites WHERE simulated = ?').get(simulated()) as { n: number }).n >= MAX_SITES) return 'There are too many sites.';
  if (nameTaken(input.name)) return 'There is a site with that name already.';
  const id = crypto.randomUUID();
  db.transaction(() => {
    db.prepare('INSERT INTO sites (id, name, note, created_at, simulated) VALUES (?, ?, ?, ?, ?)').run(id, input.name, input.note, now, simulated());
    put(id, input);
  })();
  return listSites().find((s) => s.id === id)!;
}

export function updateSite(id: string, input: SiteInput): Site | string | null {
  if (!listSites().some((s) => s.id === id)) return null;
  if (nameTaken(input.name, id)) return 'There is a site with that name already.';
  const db = getDb();
  db.transaction(() => {
    db.prepare('UPDATE sites SET name = ?, note = ? WHERE id = ?').run(input.name, input.note, id);
    put(id, input);
  })();
  return listSites().find((s) => s.id === id)!;
}

export function deleteSite(id: string): Site | null {
  const site = listSites().find((s) => s.id === id);
  if (site) getDb().prepare('DELETE FROM sites WHERE id = ?').run(id);
  return site ?? null;
}
