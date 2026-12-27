import { z } from 'zod';
import { config } from '../config';
import { getDb } from '../db/database';
import type { MetricsProvider } from '../providers/types';
import { agentStreams } from '../services/agentStream';
import type { ServerRuntime } from '../types';
import { keyFingerprint } from './channel';
import * as demo from './demo';

/** Hosts as places where something can be done: what each allows, and if not, why. */

/** What an operator can allow. The names are the agent's (internal/operator/config.go). */
export const CAPABILITIES = ['containers', 'services', 'updates', 'power', 'guests', 'maintenance', 'scripts', 'terminal', 'container-terminal'] as const;
export type Capability = (typeof CAPABILITIES)[number];

const text = (max: number) => z.string().transform((s) => s.slice(0, max));
const listOf = <T extends z.ZodType>(item: T, max: number) => z.array(item).nullish().transform((v) => (v ?? []).slice(0, max));

export const descriptionSchema = z.object({
  version: text(64).default(''),
  allow: z.record(z.string().max(64), z.array(z.string().max(256)).max(1_000)).default({}),
  terminalUser: text(64).default(''),
  init: text(32).default(''),
  packages: text(32).default(''),
  docker: z.boolean().default(false),
  proxmox: z.boolean().default(false),
  pools: listOf(z.object({ name: text(128), health: text(32) }), 50),
  scripts: listOf(text(128), 500),
});
export type Description = z.output<typeof descriptionSchema>;

/**
 * `ready` is the only one in which something can be done there.
 * `agentless`: no agent. `offline`: no stream to the agent. `old`: an agent
 * from before there were actions. `off`: the host allows nothing.
 * `changed`: another identity key than the first time.
 */
export type OperatorState = 'ready' | 'agentless' | 'offline' | 'old' | 'off' | 'changed';

export interface Container {
  id: string;
  name: string;
  running: boolean;
  image: string;
  ports?: string[];
  health?: string;
  composeProject?: string;
  composeService?: string;
}

export interface OperateHost {
  /** As in alerts: stays the same when an agent's host is matched to a guest. */
  key: string;
  /** The dashboard's id right now. */
  id: string;
  name: string;
  online: boolean;
  server: ServerRuntime;
  agentId: string | null;
  state: OperatorState;
  description: Description | null;
  /** Its VM or CT number, and the host that runs it. */
  guest: { vmid: number; node: string } | null;
}

export const containersOf = (host: OperateHost): Container[] => (host.server.containers ?? []) as Container[];

interface OperatorRow {
  agent_id: string;
  key: string;
  new_key: string | null;
  description: string | null;
  seen_at: number;
}

export const operatorRow = (agentId: string) => getDb().prepare('SELECT * FROM operators WHERE agent_id = ?').get(agentId) as OperatorRow | undefined;

function guestOf(server: ServerRuntime): OperateHost['guest'] {
  if (!server.spec.parentId) return null;
  const vmid = /-g(\d+)$/.exec(server.spec.id)?.[1] ?? /\/ (?:VMID|CT) (\d+)$/.exec(server.spec.location)?.[1];
  return vmid ? { vmid: Number(vmid), node: server.spec.parentId } : null;
}

export class Hosts {
  private readonly list: OperateHost[];

  constructor(provider: MetricsProvider) {
    const agents = config.mockMode
      ? new Map<string, string>()
      : new Map((getDb().prepare('SELECT id, host_id FROM agents').all() as Array<{ id: string; host_id: string }>).map((a) => [a.host_id, a.id]));
    const operators = config.mockMode
      ? new Map<string, OperatorRow>()
      : new Map((getDb().prepare('SELECT * FROM operators').all() as OperatorRow[]).map((r) => [r.agent_id, r]));

    this.list = provider.getServers().map((server) => {
      const key = server.agentHostId ?? server.spec.id;
      const agentId = server.agentHostId ? (agents.get(server.agentHostId) ?? null) : null;
      const base = { key, id: server.spec.id, name: server.spec.name, online: server.status !== 'offline', server, guest: guestOf(server) };
      if (config.mockMode) return { ...base, agentId: null, ...demo.operatorOf(server) };
      const row = agentId ? operators.get(agentId) : undefined;
      const description = row?.description ? (JSON.parse(row.description) as Description) : null;
      return { ...base, agentId, description, state: stateOf(agentId, row) };
    });
  }

  all(): readonly OperateHost[] {
    return this.list;
  }

  /** By key, or by the dashboard's id. */
  get(ref: string): OperateHost | undefined {
    return this.list.find((h) => h.key === ref) ?? this.list.find((h) => h.id === ref);
  }

  guestsOf(host: OperateHost): OperateHost[] {
    return this.list.filter((h) => h.guest?.node === host.id);
  }
}

function stateOf(agentId: string | null, row: OperatorRow | undefined): OperatorState {
  if (!agentId) return 'agentless';
  if (!agentStreams.isConnected(agentId)) return 'offline';
  const ready = agentStreams.operatorReady(agentId);
  if (ready === undefined) return 'old';
  if (!ready) return 'off';
  if (row?.new_key) return 'changed';
  // It runs, but hasn't said yet what it allows
  return row?.description ? 'ready' : 'offline';
}

/** An agent's operator, for the people who look after the agents. */
export function operatorInfo(agentId: string): { state: OperatorState; allow: Description['allow']; terminalUser: string; fingerprint: string | null; changedTo: string | null } {
  const row = operatorRow(agentId);
  const description = row?.description ? (JSON.parse(row.description) as Description) : null;
  return {
    state: stateOf(agentId, row), allow: description?.allow ?? {}, terminalUser: description?.terminalUser ?? '',
    fingerprint: row ? keyFingerprint(row.key) : null, changedTo: row?.new_key ? keyFingerprint(row.new_key) : null,
  };
}

type Piece = '*' | ((c: string) => boolean);

/** A pattern in pieces; null when it is broken. */
function piecesOf(pattern: string): Piece[] | null {
  const p = [...pattern];
  const pieces: Piece[] = [];
  for (let i = 0; i < p.length; i++) {
    if (p[i] === '*') {
      if (pieces.at(-1) !== '*') pieces.push('*');
    } else if (p[i] === '?') pieces.push((c) => c !== '/');
    else if (p[i] === '[') {
      const negated = p[i + 1] === '^';
      const ranges: Array<[from: string, to: string]> = [];
      let at = i + (negated ? 2 : 1);
      const one = () => (p[at] === '\\' ? p[++at] : p[at] === '-' || p[at] === ']' ? undefined : p[at]);
      while (at < p.length && (p[at] !== ']' || ranges.length === 0)) {
        const from = one();
        at++;
        let to = from;
        if (p[at] === '-' && p[at + 1] !== undefined && p[at + 1] !== ']') {
          at++;
          to = one();
          at++;
        }
        if (from === undefined || to === undefined) return null;
        ranges.push([from, to]);
      }
      if (p[at] !== ']') return null;
      i = at;
      pieces.push((c) => ranges.some(([from, to]) => c >= from && c <= to) !== negated);
    } else {
      const literal = p[i] === '\\' ? p[++i] : p[i];
      if (literal === undefined) return null;
      pieces.push((c) => c === literal);
    }
  }
  return pieces;
}

/**
 * One pattern as the agent reads it (Go's path.Match on a name). Both come from
 * the host, so this goes back to the last star only: a regex with many of them
 * could keep the dashboard busy for minutes.
 */
export function matches(pattern: string, name: string): boolean {
  const pieces = piecesOf(pattern);
  if (!pieces) return false;
  const chars = [...name];
  let at = 0;
  let piece = 0;
  let star = -1;
  let from = 0;
  while (at < chars.length) {
    const p = pieces[piece];
    if (p === '*') {
      star = piece++;
      from = at;
    } else if (p !== undefined && p(chars[at])) {
      piece++;
      at++;
    } else if (star >= 0 && chars[from] !== '/') {
      piece = star + 1;
      at = ++from;
    } else return false;
  }
  while (pieces[piece] === '*') piece++;
  return piece === pieces.length;
}

/** Whether a host's list covers a name. The host itself has the last word. */
export function covers(description: Description | null, capability: Capability, name?: string): boolean {
  const patterns = description?.allow[capability];
  if (!patterns || patterns.length === 0) return false;
  if (name === undefined) return true;
  const without = patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  const only = patterns.filter((p) => !p.startsWith('!'));
  if (without.some((p) => matches(p, name))) return false;
  return only.length === 0 || only.some((p) => p === '*' || matches(p, name));
}

export const allowCommand = (capability: Capability) => `sudo nexora-agent operator allow ${capability}`;

/** Why nothing, or not this, can be done on a host; null when it can. */
export function obstacle(host: OperateHost, capability: Capability, name?: string): string | null {
  switch (host.state) {
    case 'agentless':
      return `There is no Nexora Agent on ${host.name}.`;
    case 'offline':
      return `The agent on ${host.name} is not connected.`;
    case 'old':
      return `The agent on ${host.name} is too old to carry out actions. Update it.`;
    case 'changed':
      return `${host.name} shows another identity than before. An administrator has to check it in Settings → Agents.`;
  }
  if (host.state === 'off' || !covers(host.description, capability)) return `${host.name} doesn't allow this. To allow it, run there: ${allowCommand(capability)}`;
  if (name !== undefined && !covers(host.description, capability, name)) return `The list of what ${host.name} allows leaves out ${name}.`;
  return null;
}
