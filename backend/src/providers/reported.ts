/**
 * What agents report, made safe to work with. A host can be broken, old or
 * taken over, so nothing in its report is taken to have the right shape. This
 * is used when a report comes in and again when it is read, because what an
 * earlier version stored was not checked.
 */

const MAX_CONTAINERS = 1_000;
const MAX_NAME = 255;

export interface ReportedContainer {
  id: string;
  name: string;
  running: boolean;
  image: string;
  ports?: string[];
  health?: string;
  composeProject?: string;
  composeService?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

export function readJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A finite number, or what to take instead. */
export const finite = (v: unknown, otherwise = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : otherwise);

/** The containers in a report, from JSON or already parsed. What makes no sense is left out. */
export function readContainers(raw: unknown): ReportedContainer[] {
  const list = readJson(raw);
  if (!Array.isArray(list)) return [];
  const containers: ReportedContainer[] = [];
  for (const c of list as unknown[]) {
    if (containers.length === MAX_CONTAINERS) break;
    if (!isRecord(c)) continue;
    const name = text(c.name, MAX_NAME);
    if (!name) continue;
    containers.push({
      id: text(c.id, 128),
      name,
      running: c.running === true,
      image: text(c.image, 512),
      ...(Array.isArray(c.ports) && { ports: (c.ports as unknown[]).filter((p): p is string => typeof p === 'string').slice(0, 100).map((p) => p.slice(0, 128)) }),
      ...(typeof c.health === 'string' && { health: text(c.health, 32) }),
      ...(typeof c.composeProject === 'string' && { composeProject: text(c.composeProject, MAX_NAME) }),
      ...(typeof c.composeService === 'string' && { composeService: text(c.composeService, MAX_NAME) }),
    });
  }
  return containers;
}

/** Which software was found on a host, by the id of its tag. */
export function readTags(raw: unknown): Record<string, { installed: boolean; running: boolean }> {
  const report = readJson(raw);
  if (!isRecord(report)) return {};
  return Object.fromEntries(
    Object.entries(report)
      .slice(0, 200)
      .filter((e): e is [string, Record<string, unknown>] => isRecord(e[1]))
      .map(([id, s]) => [id.slice(0, 64), { installed: s.installed === true, running: s.running === true }]),
  );
}
