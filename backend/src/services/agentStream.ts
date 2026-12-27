/**
 * Agent stream channel (Phase 2b): one outbound WebSocket per agent.
 *
 * Agents connect to `/api/agent/stream` with the `nexora.agent.v1`
 * subprotocol, on the mTLS listener (client certificate) or through the main
 * port (X-Agent-Key). Messages are JSON text frames:
 *
 *   Core → agent  {type:'welcome', agentId, hostId, heartbeatMs, serverTime, auth}
 *                 {type:'ping', ts}          agent answers {type:'pong', ts}
 *                 {type:'collect'}           report now
 *                 {type:'rotate'}            renew the client certificate
 *                 {type:'ack', id, status, body}
 *                 {type:'op.open'|'op.data'|'op.close', ch, data}
 *   agent → Core  {type:'report', id, payload}   payload = the v0 report body
 *                 {type:'events', id, payload}   payload = the v0 events body
 *                 {type:'logs', id, payload}     payload = see logs/ingest.ts
 *                 {type:'pong', ts}
 *                 {type:'op.ready', ready}       whether an operator runs there
 *                 {type:'op.data'|'op.close', ch, data, reason}
 *
 * The op.* messages carry sealed frames between the Core and the operator on
 * that host (src/operate/channel.ts); the agent only passes them on.
 *
 * Unknown types are acknowledged with status 400 and otherwise ignored, so
 * either side can add message types without breaking the other. Reports,
 * events and logs go through the same ingestion code as HTTP; before each one the
 * credential the stream authenticated with is checked again, so revoking a
 * key or certificate closes an open stream at its next message.
 */
import crypto from 'node:crypto';
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { authenticateAgent, credentialStillValid, ingestEvents, ingestReport, type AgentAuth } from '../routes/agent';
import { ingestLogs } from '../logs/ingest';
import { sha256 } from '../security/crypto';

export const STREAM_PATH = '/api/agent/stream';
export const SUBPROTOCOL = 'nexora.agent.v1';
const HEARTBEAT_MS = 20_000;
const IDLE_TIMEOUT_MS = 65_000;
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 100;
/** Operator traffic is counted by size: a terminal is many small messages. */
const RATE_MAX_RELAY_BYTES = 64 * 1024 * 1024;

/** Close codes agents act on (4000-4999 are application-defined). */
export const CLOSE = {
  replaced: 4000,
  revoked: 4001,
  idle: 4002,
} as const;

interface Conn {
  ws: WebSocket;
  agentId: string;
  method: 'mtls' | 'key';
  fingerprint?: string;
  keyHash: string;
  req: IncomingMessage;
  connectedAt: number;
  lastSeen: number;
  windowStart: number;
  windowCount: number;
  windowRelay: number;
  /** Whether the host has an operator; undefined: this agent never says. */
  operator?: boolean;
  channels: Map<string, ChannelEvents>;
}

/** What comes back on a channel to an operator. */
export interface ChannelEvents {
  frame(data: Buffer): void;
  closed(reason: string): void;
}

export interface AgentChannel {
  send(data: Buffer): void;
  close(): void;
}

function reject(socket: Duplex, status: number, error: string): void {
  const body = JSON.stringify({ error });
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? 'Error'}\r\n` +
      'Connection: close\r\nContent-Type: application/json\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
  socket.destroy();
}

export class AgentStreamHub {
  private readonly wss = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: MAX_MESSAGE_BYTES,
    handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false),
  });
  private readonly conns = new Map<string, Conn>();
  private timer: NodeJS.Timeout | null = null;
  private operatorListener: ((agentId: string, ready: boolean | undefined) => void) | null = null;

  /** Route an HTTP upgrade for STREAM_PATH. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const auth = authenticateAgent(req);
    if (!auth.ok) return reject(socket, auth.status, auth.error);
    const protocols = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
    if (!protocols.includes(SUBPROTOCOL)) return reject(socket, 400, 'unsupported_subprotocol');
    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(ws, req, auth));
  }

  private attach(ws: WebSocket, req: IncomingMessage, auth: Extract<AgentAuth, { ok: true }>): void {
    const agentId = String(auth.agent.id);
    const key = req.headers['x-agent-key'];
    const now = Date.now();
    const conn: Conn = {
      ws,
      agentId,
      method: auth.method,
      fingerprint: auth.fingerprint,
      keyHash: typeof key === 'string' ? sha256(key) : '',
      req,
      connectedAt: now,
      lastSeen: now,
      windowStart: now,
      windowCount: 0,
      windowRelay: 0,
      channels: new Map(),
    };
    this.conns.get(agentId)?.ws.close(CLOSE.replaced, 'replaced by a newer connection');
    this.conns.set(agentId, conn);

    ws.on('message', (data, isBinary) => this.onMessage(conn, data, isBinary));
    ws.on('close', () => {
      const current = this.conns.get(agentId) === conn;
      if (current) this.conns.delete(agentId);
      for (const channel of [...conn.channels.values()]) channel.closed('The connection to the agent was lost.');
      conn.channels.clear();
      if (current && conn.operator !== undefined) this.operatorListener?.(agentId, undefined);
    });
    ws.on('error', () => ws.terminate());

    this.send(conn, {
      type: 'welcome',
      agentId,
      hostId: auth.agent.host_id,
      heartbeatMs: HEARTBEAT_MS,
      serverTime: now,
      auth: auth.method,
    });
    if (auth.agent.rotate_requested_at) this.send(conn, { type: 'rotate' });
    this.ensureHeartbeat();
  }

  private send(conn: Conn, msg: Record<string, unknown>): void {
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(msg));
  }

  private onMessage(conn: Conn, data: RawData, isBinary: boolean): void {
    const now = Date.now();
    if (now - conn.windowStart > RATE_WINDOW_MS) {
      conn.windowStart = now;
      conn.windowCount = 0;
      conn.windowRelay = 0;
    }
    if (isBinary) {
      conn.ws.close(1003, 'text frames only');
      return;
    }
    const text = data.toString();
    const relayed = text.startsWith('{"ch":') || text.startsWith('{"type":"op.');
    if (relayed) conn.windowRelay += text.length;
    else conn.windowCount++;
    if (conn.windowCount > RATE_MAX_MESSAGES || conn.windowRelay > RATE_MAX_RELAY_BYTES) {
      conn.ws.close(1008, 'rate limit exceeded');
      return;
    }
    let msg: { type?: unknown; id?: unknown; payload?: unknown; ch?: unknown; data?: unknown; reason?: unknown; ready?: unknown };
    try {
      msg = JSON.parse(text);
    } catch {
      conn.ws.close(1007, 'invalid JSON');
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      conn.ws.close(1007, 'message without a type');
      return;
    }
    conn.lastSeen = now;
    const id = typeof msg.id === 'string' ? msg.id.slice(0, 64) : undefined;

    if (msg.type === 'pong') return;
    if (msg.type.startsWith('op.')) {
      this.onRelay(conn, msg);
      return;
    }
    if (relayed) conn.windowCount++;
    if (msg.type !== 'report' && msg.type !== 'events' && msg.type !== 'logs') {
      if (id) this.send(conn, { type: 'ack', id, status: 400, body: { error: 'unknown_type' } });
      return;
    }

    const agent = credentialStillValid(conn.agentId, conn.method, conn.fingerprint, conn.keyHash);
    if (!agent) {
      conn.ws.close(CLOSE.revoked, 'credentials revoked');
      return;
    }
    let status = 500;
    let body: Record<string, unknown> = { error: 'internal_error' };
    try {
      const result =
        msg.type === 'report'
          ? ingestReport(agent, msg.payload, conn.req, { auth: conn.method, transport: 'stream' })
          : msg.type === 'logs'
            ? ingestLogs(agent, msg.payload)
            : ingestEvents(agent, msg.payload);
      status = result.status;
      body = result.body;
    } catch (err) {
      console.error(`[agent/stream] ${msg.type} handler error:`, err);
    }
    this.send(conn, { type: 'ack', id, status, body });
  }

  /** Something from the operator on that host, or about it. */
  private onRelay(conn: Conn, msg: { type?: unknown; ch?: unknown; data?: unknown; reason?: unknown; ready?: unknown }): void {
    if (!credentialStillValid(conn.agentId, conn.method, conn.fingerprint, conn.keyHash)) {
      conn.ws.close(CLOSE.revoked, 'credentials revoked');
      return;
    }
    if (msg.type === 'op.ready') {
      conn.operator = msg.ready === true;
      this.operatorListener?.(conn.agentId, conn.operator);
      return;
    }
    const id = String(msg.ch);
    const channel = conn.channels.get(id);
    if (!channel) return;
    if (msg.type === 'op.data' && typeof msg.data === 'string') {
      channel.frame(Buffer.from(msg.data, 'base64'));
    } else if (msg.type === 'op.close') {
      conn.channels.delete(id);
      const reason = typeof msg.reason === 'string' ? msg.reason.slice(0, 200) : '';
      channel.closed(reason ? `${reason[0].toUpperCase()}${reason.slice(1)}.` : 'The operator hung up.');
    }
  }

  /** Called when an operator comes, changes or goes. */
  onOperator(listener: (agentId: string, ready: boolean | undefined) => void): void {
    this.operatorListener = listener;
  }

  /** Whether the host has an operator right now; undefined while the agent hasn't said or can't. */
  operatorReady(agentId: string): boolean | undefined {
    return this.conns.get(agentId)?.operator;
  }

  /** Open a channel to the operator on that host. Null: the agent is not connected. */
  openChannel(agentId: string, events: ChannelEvents): AgentChannel | null {
    const conn = this.conns.get(agentId);
    if (!conn) return null;
    const ch = crypto.randomBytes(8).toString('hex');
    conn.channels.set(ch, events);
    this.send(conn, { type: 'op.open', ch });
    return {
      send: (data) => this.send(conn, { type: 'op.data', ch, data: data.toString('base64') }),
      close: () => {
        if (conn.channels.delete(ch)) this.send(conn, { type: 'op.close', ch });
      },
    };
  }

  private ensureHeartbeat(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const conn of this.conns.values()) {
        if (now - conn.lastSeen > IDLE_TIMEOUT_MS) {
          conn.ws.close(CLOSE.idle, 'no traffic');
          setTimeout(() => conn.ws.terminate(), 5_000).unref();
          continue;
        }
        this.send(conn, { type: 'ping', ts: now });
      }
      if (this.conns.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    }, HEARTBEAT_MS);
    this.timer.unref();
  }

  isConnected(agentId: string): boolean {
    return this.conns.has(agentId);
  }

  /** Connection facts for the admin agents list. */
  status(agentId: string): { connected: boolean; auth?: 'mtls' | 'key'; since?: number } {
    const c = this.conns.get(agentId);
    return c ? { connected: true, auth: c.method, since: c.connectedAt } : { connected: false };
  }

  /** Ask a connected agent to report now. */
  collect(agentId: string): boolean {
    const c = this.conns.get(agentId);
    if (!c) return false;
    this.send(c, { type: 'collect' });
    return true;
  }

  /** Ask a connected agent to renew its certificate now. */
  requestRotation(agentId: string): boolean {
    const c = this.conns.get(agentId);
    if (!c) return false;
    this.send(c, { type: 'rotate' });
    return true;
  }

  /** Close the agent's stream if its credential no longer holds (or it was deleted). */
  revalidate(agentId: string): void {
    const c = this.conns.get(agentId);
    if (c && !credentialStillValid(agentId, c.method, c.fingerprint, c.keyHash)) c.ws.close(CLOSE.revoked, 'credentials revoked');
  }

  closeAll(): void {
    for (const c of this.conns.values()) c.ws.close(1001, 'server shutting down');
    this.conns.clear();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export const agentStreams = new AgentStreamHub();
