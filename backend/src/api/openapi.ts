import { API, SCOPES } from './catalog';

/** The public API as an OpenAPI 3.1 document. */
export function openApi(server: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of API) {
    const problem = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } } });
    (paths[r.path] ??= {})[r.method] = {
      tags: [r.tag],
      summary: r.summary,
      description: `Needs the scope \`${r.scope}\`.`,
      operationId: `${r.method}${r.path.replace(/\{(\w+)\}/g, 'By-$1').replace(/[^A-Za-z0-9]+(\w)/g, (_m, c: string) => c.toUpperCase()).replace(/[^A-Za-z0-9]/g, '')}`,
      security: [{ token: [] }],
      ...(r.params && { parameters: r.params }),
      ...(r.body && { requestBody: { required: true, content: { 'application/json': { schema: r.body } } } }),
      responses: {
        [r.path === '/operate/actions' || r.path.endsWith('/run') || (r.method === 'post' && r.path === '/alerts/mutes') ? '201' : '200']: { description: r.returns, content: { [r.type ?? 'application/json']: { schema: r.type ? { type: 'string' } : {} } } },
        ...((r.params || r.body) && { '400': problem('Something about the request is wrong; `message` says what.') }),
        '401': problem('No token, or one that is not valid any more.'),
        '403': problem('The token lacks the scope, or its owner lacks the right.'),
        ...(r.params?.some((p) => p.in === 'path') && { '404': problem('Not there.') }),
        ...(r.method !== 'get' && { '409': problem('Not possible right now; `message` says why.'), '423': problem('Nexora is locked, read-only or in safe mode.') }),
        '429': problem('Too many requests. `Retry-After` says how many seconds to wait.'),
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Nexora Lab API',
      version: '1',
      description: `Create a token under Settings → API & agents and send it as \`Authorization: Bearer nxr_…\`. A token can do what its scopes say, and never more than the person it belongs to.\n\n${Object.entries(SCOPES).map(([id, s]) => `- \`${id}\`: ${s.description}`).join('\n')}\n\nLive updates: open a WebSocket at \`/ws\` with the same header. Messages look like \`{"type": "telemetry", "data": […]}\`. The types \`alerts\`, \`operate\` and \`boards\` carry no data: they say that something changed and is worth fetching. Answer \`{"type": "ping"}\` with \`{"type": "pong"}\`, or the connection is closed after a minute.`,
    },
    servers: [{ url: server }],
    tags: [...new Set(API.map((r) => r.tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
      schemas: { Problem: { type: 'object', required: ['error'], properties: { error: { type: 'string', description: 'A short code for programs.' }, message: { type: 'string', description: 'The same for people.' } } } },
    },
  };
}
