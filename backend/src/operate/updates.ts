import { z } from 'zod';
import { getDb } from '../db/database';
import { simulated } from '../alerts/store';

/** Pending packages per host, as each host last said. */

export const SEVERITIES = ['critical', 'important', 'moderate', 'low'] as const;

const listSchema = z.object({
  manager: z.string().max(32),
  packages: z
    .array(
      z.object({
        name: z.string().max(256),
        from: z.string().max(256).default(''),
        to: z.string().max(256).default(''),
        security: z.boolean().default(false),
        severity: z.enum(SEVERITIES).optional().catch(undefined),
      }),
    )
    .nullish()
    .transform((p) => (p ?? []).slice(0, 5_000)),
  /** Whether this distribution says which updates are for security. */
  tellsSecurity: z.boolean().default(false),
  /** Updates that are installed already wait for a restart. */
  restart: z.boolean().default(false),
});
export type UpdateList = z.output<typeof listSchema>;
export type HostUpdates = UpdateList & { checkedAt: number };

export function noteUpdates(host: string, data: unknown, now = Date.now()): boolean {
  const parsed = listSchema.safeParse(data);
  if (!parsed.success) return false;
  getDb()
    .prepare('INSERT INTO host_updates (host, list, checked_at, simulated) VALUES (?, ?, ?, ?) ON CONFLICT (host) DO UPDATE SET list = excluded.list, checked_at = excluded.checked_at, simulated = excluded.simulated')
    .run(host, JSON.stringify(parsed.data), now, simulated());
  return true;
}

export function updatesOf(host: string): HostUpdates | null {
  const row = getDb().prepare('SELECT list, checked_at FROM host_updates WHERE host = ? AND simulated = ?').get(host, simulated()) as { list: string; checked_at: number } | undefined;
  return row ? { ...(JSON.parse(row.list) as UpdateList), checkedAt: row.checked_at } : null;
}
