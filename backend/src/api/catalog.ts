import type { Permission } from '../security/permissions';

/**
 * The public API: every route an API token may call, and nothing else. The
 * same list is the documentation (openapi.ts), so the two can't drift apart.
 */

export const SCOPES = {
  read: {
    label: 'See the lab',
    description: 'Hosts, containers, metrics, alerts, updates, runbooks and what was done.',
    permissions: ['dashboard.view', 'servers.view', 'containers.view', 'vms.view', 'services.view', 'notifications.view', 'runbooks.view'],
  },
  logs: {
    label: 'Read logs',
    description: 'Log lines and what commands printed. Programs sometimes write secrets there.',
    permissions: ['logs.view'],
  },
  respond: {
    label: 'Respond to alerts',
    description: 'Acknowledge and close incidents, write notes, silence alerts.',
    permissions: ['alerts.respond'],
  },
  act: {
    label: 'Carry out actions',
    description: 'Restart containers and services, install updates, start runbooks. Each host still decides what it allows.',
    permissions: ['servers.manage', 'containers.manage', 'vms.manage', 'services.manage', 'runbooks.run'],
  },
  agent: {
    label: 'Connect an AI agent',
    description: 'Use the MCP server. It offers what the other scopes of this token allow to read. It can suggest an action, and a person has to approve it here.',
    permissions: [],
  },
} as const satisfies Record<string, { label: string; description: string; permissions: readonly Permission[] }>;

export type Scope = keyof typeof SCOPES;
export const SCOPE_IDS = Object.keys(SCOPES) as Scope[];

interface Param {
  name: string;
  in: 'query' | 'path';
  description: string;
  required?: boolean;
  schema: Record<string, unknown>;
}

export interface ApiRoute {
  method: 'get' | 'post' | 'delete';
  /** Below `/api`, with parameters as `{name}`. */
  path: string;
  scope: Scope;
  tag: string;
  summary: string;
  params?: Param[];
  body?: Record<string, unknown>;
  returns: string;
  /** What comes back is not JSON. */
  type?: string;
}

const text = { type: 'string' };
const int = { type: 'integer' };
const oneOf = (...values: string[]) => ({ type: 'string', enum: values });
const q = (name: string, description: string, schema: Record<string, unknown> = text, required = false): Param => ({ name, in: 'query', description, required, schema });
const p = (name: string, description: string, schema: Record<string, unknown> = text): Param => ({ name, in: 'path', description, required: true, schema });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, ...(required.length > 0 && { required }) });
const about = (description: string, schema: Record<string, unknown> = text) => ({ ...schema, description });

const range = q('range', 'How far back, unless `from` and `to` are given.', oneOf('15m', '1h', '6h', '24h', '7d', '30d', '90d', '1y'));
const from = q('from', 'Start, in milliseconds since 1970.', int);
const to = q('to', 'End, in milliseconds since 1970.', int);
const limit = (max: number) => q('limit', `At most ${max}.`, int);
const before = q('before', 'Only entries older than this one: pass the last id or time you got.', int);
const hostId = p('id', 'Id of the host, as in `GET /servers`.');
const host = about('Key or id of the host.');
const action = object({ host, action: about('For example `container.restart`, `service.restart`, `updates.install`, `host.restart`.'), args: { type: 'object', description: 'What the action needs, for example `{"name": "plex"}`.' } }, ['host', 'action']);
const start = object({ hosts: { type: 'array', items: text, description: 'Leave out to use those of the runbook.' }, inputs: { type: 'object', additionalProperties: text } });

export const API: ApiRoute[] = [
  { method: 'get', path: '/servers', scope: 'read', tag: 'Hosts', summary: 'All hosts with their latest readings', returns: 'An array of hosts. Machines, their VMs and LXC containers are all hosts; `spec.parentId` says what runs on what.' },
  { method: 'get', path: '/servers/{id}', scope: 'read', tag: 'Hosts', summary: 'One host', params: [hostId], returns: 'The host, with its containers and sensors.' },
  { method: 'get', path: '/servers/{id}/history', scope: 'read', tag: 'Hosts', summary: 'The history of one host', params: [hostId, range], returns: 'Points over time for every metric.' },
  { method: 'get', path: '/clusters', scope: 'read', tag: 'Hosts', summary: 'Clusters', returns: 'Clusters and their members.' },
  { method: 'get', path: '/network', scope: 'read', tag: 'Hosts', summary: 'What is connected to what', returns: 'Nodes and links of the map.' },
  { method: 'get', path: '/sites', scope: 'read', tag: 'Hosts', summary: 'Sites and how they are doing', returns: 'Sites with their hosts, how many are down, and open incidents.' },
  { method: 'get', path: '/docker/containers', scope: 'read', tag: 'Hosts', summary: 'Containers Nexora reads from Docker itself', returns: 'Containers. Those reported by agents are part of their host.' },
  { method: 'get', path: '/health/global', scope: 'read', tag: 'Hosts', summary: 'How the lab is doing', returns: 'Averages over all hosts and the number of active alerts.' },
  { method: 'get', path: '/stats', scope: 'read', tag: 'Hosts', summary: 'Totals', returns: 'Counts of hosts, containers and guests, and totals.' },
  { method: 'get', path: '/stats/history', scope: 'read', tag: 'Hosts', summary: 'Totals over time', params: [range], returns: 'Points over time for the whole lab.' },

  { method: 'get', path: '/metrics/catalog', scope: 'read', tag: 'Metrics', summary: 'Which metrics there are', returns: 'Metrics with their units, and the ranges there is history for.' },
  { method: 'get', path: '/metrics/query', scope: 'read', tag: 'Metrics', summary: 'One metric of some or all hosts over time', params: [q('metric', 'A key from the catalog, such as `cpu`.', text, true), range, from, to, q('host', 'Id of a host; repeat it for several.', { type: 'array', items: text }), q('agg', 'What each point is.', oneOf('avg', 'max')), q('compare', '`1` adds the period before.', oneOf('0', '1'))], returns: 'A grid of times and one list of values per host.' },
  { method: 'get', path: '/metrics/usual', scope: 'read', tag: 'Metrics', summary: 'What is usual at that time of day', params: [q('metric', 'A key from the catalog.', text, true), { ...from, required: true }, { ...to, required: true }, q('stepMs', 'Distance between points.', int, true), q('host', 'Id of a host; repeat it for several.', { type: 'array', items: text }, true), q('band', 'Host to return the range for.')], returns: 'Unusual periods per host, and the usual range of one.' },

  { method: 'get', path: '/logs/search', scope: 'logs', tag: 'Logs', summary: 'Search log lines', params: [q('q', 'The search, as on the Logs page: `host:nas level:error "out of space"`.'), range, from, to, before, limit(1_000)], returns: 'Lines, newest first. Pass `next` as `before` for more.' },
  { method: 'get', path: '/logs/stats', scope: 'logs', tag: 'Logs', summary: 'Count log lines over time', params: [q('q', 'The search.'), range, from, to], returns: 'Counts per level over time, and the busiest hosts and sources.' },
  { method: 'get', path: '/logs/context', scope: 'logs', tag: 'Logs', summary: 'Lines around one line', params: [q('id', 'Id of the line.', int, true), q('stream', 'Stream of the line.', int, true), q('scope', 'Lines of the same source or of the whole host.', oneOf('stream', 'host')), q('count', 'Lines before and after.', int)], returns: 'The lines around it.' },
  { method: 'get', path: '/logs/tail', scope: 'logs', tag: 'Logs', summary: 'Follow log lines as they come in', params: [q('q', 'The search.')], returns: 'Server-sent events. Ends after five minutes; connect again to go on.', type: 'text/event-stream' },

  { method: 'get', path: '/alerts/incidents', scope: 'read', tag: 'Alerts', summary: 'Incidents', params: [q('status', 'Which ones.', oneOf('active', 'resolved', 'all')), q('severity', 'Only these.', oneOf('info', 'warning', 'critical')), q('host', 'Only those that touch this host.'), before, limit(100)], returns: 'Incidents, newest first, and how many are open.' },
  { method: 'get', path: '/alerts/incidents/{id}', scope: 'read', tag: 'Alerts', summary: 'One incident', params: [p('id', 'Its number.', int)], returns: 'Its alerts, its timeline, and its summary if there is one.' },
  { method: 'post', path: '/alerts/incidents/{id}/acknowledge', scope: 'respond', tag: 'Alerts', summary: 'Take on an incident', params: [p('id', 'Its number.', int)], returns: '`{"ok": true}`, or 409 when it has changed meanwhile.' },
  { method: 'post', path: '/alerts/incidents/{id}/unacknowledge', scope: 'respond', tag: 'Alerts', summary: 'Give an incident back', params: [p('id', 'Its number.', int)], returns: '`{"ok": true}`.' },
  { method: 'post', path: '/alerts/incidents/{id}/close', scope: 'respond', tag: 'Alerts', summary: 'Close an incident by hand', params: [p('id', 'Its number.', int)], returns: '`{"ok": true}`.' },
  { method: 'post', path: '/alerts/incidents/{id}/notes', scope: 'respond', tag: 'Alerts', summary: 'Write a note on an incident', params: [p('id', 'Its number.', int)], body: object({ text: about('The note.') }, ['text']), returns: '`{"ok": true}`.' },
  { method: 'get', path: '/alerts/rules', scope: 'read', tag: 'Alerts', summary: 'Alert rules', returns: 'Rules, and how many alerts of each fire right now.' },
  { method: 'get', path: '/alerts/mutes', scope: 'read', tag: 'Alerts', summary: 'Silences and maintenance windows', returns: 'All that are planned or active.' },
  { method: 'post', path: '/alerts/mutes', scope: 'respond', tag: 'Alerts', summary: 'Silence alerts or plan maintenance', body: { type: 'object', description: 'As the Alerts page sends it: `kind`, `name`, `rules`, `hosts`, `startsAt`, `endsAt`.' }, returns: 'The new silence.' },
  { method: 'delete', path: '/alerts/mutes/{id}', scope: 'respond', tag: 'Alerts', summary: 'End a silence', params: [p('id', 'Its id.')], returns: 'Whether it was ended or deleted.' },
  { method: 'get', path: '/notifications', scope: 'read', tag: 'Alerts', summary: 'Notifications in the bell', params: [limit(100), q('offset', 'Skip this many.', int)], returns: 'Notifications, newest first.' },

  { method: 'get', path: '/operate/hosts', scope: 'read', tag: 'Actions', summary: 'What can be done on which host', returns: 'Hosts with what each allows, and why nothing can be done where that is so.' },
  { method: 'post', path: '/operate/actions/preview', scope: 'act', tag: 'Actions', summary: 'What an action would do', body: action, returns: 'What it affects, how dangerous it is, and what stands in the way. Nothing is done.' },
  { method: 'post', path: '/operate/actions', scope: 'act', tag: 'Actions', summary: 'Carry out an action', body: action, returns: 'The operation that was started. Follow it with `GET /operate/operations/{id}`.' },
  { method: 'get', path: '/operate/operations', scope: 'read', tag: 'Actions', summary: 'What was done', params: [q('host', 'Only on this host.'), before, limit(200)], returns: 'Actions, newest first.' },
  { method: 'get', path: '/operate/operations/{id}', scope: 'logs', tag: 'Actions', summary: 'One action and what it printed', params: [p('id', 'Its id.'), q('from', 'Position in the output to go on from.', int)], returns: 'The action, and its output from that position.' },
  { method: 'get', path: '/operate/updates', scope: 'read', tag: 'Actions', summary: 'Pending updates of all hosts', returns: 'Counts per host.' },
  { method: 'get', path: '/operate/updates/{host}', scope: 'read', tag: 'Actions', summary: 'Pending updates of one host', params: [p('host', 'Key or id of the host.')], returns: 'The packages.' },
  { method: 'post', path: '/operate/updates/check', scope: 'act', tag: 'Actions', summary: 'Look for updates now', returns: 'On how many hosts it was started.' },
  { method: 'get', path: '/operate/runbooks', scope: 'read', tag: 'Runbooks', summary: 'Runbooks', returns: 'Runbooks with their steps, triggers and last run.' },
  { method: 'post', path: '/operate/runbooks/{id}/run', scope: 'act', tag: 'Runbooks', summary: 'Start a runbook', params: [p('id', 'Its id.')], body: start, returns: 'The number of the run. If the runbook asks for approval, the run waits until an administrator agrees.' },
  { method: 'get', path: '/operate/runs', scope: 'read', tag: 'Runbooks', summary: 'Runs', params: [q('runbook', 'Only of this runbook.'), before, limit(200)], returns: 'Runs, newest first.' },
  { method: 'get', path: '/operate/runs/{id}', scope: 'read', tag: 'Runbooks', summary: 'One run, step by step', params: [p('id', 'Its number.', int)], returns: 'How far each host is.' },
  { method: 'post', path: '/operate/runs/{id}/cancel', scope: 'act', tag: 'Runbooks', summary: 'Cancel a run', params: [p('id', 'Its number.', int)], returns: '`{"ok": true}`.' },

  { method: 'post', path: '/mcp', scope: 'agent', tag: 'AI agents', summary: 'MCP server for AI agents', body: { type: 'object', description: 'A JSON-RPC 2.0 message of the Model Context Protocol (Streamable HTTP).' }, returns: 'The answer as JSON-RPC.' },
];

const routes = API.map((r) => ({
  route: r,
  method: r.method.toUpperCase(),
  pattern: new RegExp(`^/api${r.path.replace(/[.]/g, '\\.').replace(/\{\w+\}/g, '[^/]+')}/?$`),
}));

/** The entry for a request, or null when tokens have no business there. */
export function routeFor(method: string, path: string): ApiRoute | null {
  const wanted = method === 'HEAD' ? 'GET' : method;
  return routes.find((r) => r.method === wanted && r.pattern.test(path))?.route ?? null;
}
