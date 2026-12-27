import type { Place, SiteInput, SitesResponse } from '@/types/sites';

/** In addresses, for hosts nobody has put anywhere. */
export const ELSEWHERE = 'none';

/** The hosts of a site chosen in the address; null for all of them. */
export function hostsAt(data: SitesResponse | undefined, site: string | null): ReadonlySet<string> | null {
  if (!data || !site) return null;
  const found = site === ELSEWHERE ? data.elsewhere : data.sites.find((s) => s.id === site);
  return found ? new Set(found.hosts) : null;
}

/** Hosts in the order to choose them in: each machine, followed by what runs on it. */
export function inOrder(places: Place[]): Array<Place & { depth: number }> {
  const known = new Set(places.map((p) => p.id));
  const under = (parent: string | null, depth: number): Array<Place & { depth: number }> =>
    depth > 6
      ? []
      : places
          .filter((p) => (parent === null ? !p.parent || !known.has(p.parent) || p.parent === p.id : p.parent === parent && p.parent !== p.id))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
          .flatMap((p) => [{ ...p, depth }, ...under(p.id, depth + 1)]);
  const listed = under(null, 0);
  const seen = new Set(listed.map((p) => p.id));
  // Machines that say they run on each other
  return [...listed, ...places.filter((p) => !seen.has(p.id)).map((p) => ({ ...p, depth: 0 }))];
}

/** Where a host ends up with these choices: put there itself, or along with the machine it runs on. */
export function comesAlong(place: Place, places: Place[], chosen: ReadonlySet<string>): Place | null {
  let at = places.find((p) => p.id === place.parent);
  for (let depth = 0; at && depth < 6; depth++) {
    if (chosen.has(at.key)) return at;
    const parent: string | null = at.parent;
    at = places.find((p) => p.id === parent);
  }
  return null;
}

export const EMPTY_SITE: SiteInput = { name: '', note: '', hosts: [] };
