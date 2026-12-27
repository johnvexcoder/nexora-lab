import { getDb } from '../db/database';
import type { ServerRuntime } from '../types';

/**
 * Which agent belongs to which Proxmox node or guest.
 *
 * An agent says itself which guest it runs in and which address it has. Taken
 * at its word, a host somebody broke into could pass for another one: its
 * figures would hide what happens there, and what people do or type "on" that
 * host would go to the wrong machine. So the first agent at a place keeps it,
 * and another one only gets it once an administrator removes the first.
 */

export interface RefusedPlace {
  /** The node or guest it says it is. */
  name: string;
  /** The agent that has that place. */
  heldBy: string;
}

/** Agents that say they are a host which another agent belongs to, as of the last look. */
export const refusedPlaces = new Map<string, RefusedPlace>();

interface Match {
  kind: 'host' | 'guest' | 'none';
  parentServer?: ServerRuntime;
  guest?: { vmid: string; name: string };
}

export class Places {
  private readonly holders: Map<string, string>;
  private readonly refused = new Map<string, RefusedPlace>();

  constructor() {
    const rows = getDb().prepare('SELECT place, agent_id FROM agent_places').all() as Array<{ place: string; agent_id: string }>;
    this.holders = new Map(rows.map((r) => [r.place, r.agent_id]));
  }

  allows(agent: { id: string; host_name: string }, match: Match): boolean {
    const place = match.kind === 'guest' ? `guest:${match.guest!.vmid}` : `node:${match.parentServer!.spec.id}`;
    const holder = this.holders.get(place);
    if (holder === agent.id) return true;
    if (holder === undefined) {
      const db = getDb();
      db.transaction(() => {
        db.prepare('DELETE FROM agent_places WHERE agent_id = ?').run(agent.id);
        db.prepare('INSERT INTO agent_places (place, agent_id, since) VALUES (?, ?, ?)').run(place, agent.id, Date.now());
      })();
      for (const [p, id] of this.holders) if (id === agent.id) this.holders.delete(p);
      this.holders.set(place, agent.id);
      return true;
    }
    const name = match.kind === 'guest' ? match.guest!.name || `guest ${match.guest!.vmid}` : match.parentServer!.spec.name;
    const heldBy = (getDb().prepare('SELECT host_name FROM agents WHERE id = ?').pluck().get(holder) as string | undefined) ?? 'another agent';
    if (!refusedPlaces.has(agent.id)) console.warn(`[identity] agent "${agent.host_name}" (${agent.id}) says it runs on "${name}", which belongs to another agent. It is shown on its own.`);
    this.refused.set(agent.id, { name, heldBy });
    return false;
  }

  /** After the last agent. */
  done(): void {
    refusedPlaces.clear();
    for (const [id, r] of this.refused) refusedPlaces.set(id, r);
  }
}
