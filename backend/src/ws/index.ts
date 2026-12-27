import { WebSocketServer, WebSocket } from 'ws';
import type { Server as HttpServer } from 'node:http';
import type { MetricsProvider, TelemetryBroadcaster } from '../providers/types';
import type { MetricSnapshot, Notification } from '../types';
import { can, loadSessionByCookieHeader, type AuthContext, type SessionUser } from '../security/session';
import { config } from '../config';
import { applySensorFlags } from '../security/features';
import { guestScopeIncludes, guestsWelcome } from '../security/middleware';
import { showSnapshot, viewOf } from '../security/view';
import { wallByCookie } from '../boards/walls';
import { agentStreams, STREAM_PATH } from '../services/agentStream';
import { handleTerminalUpgrade, TERMINAL_PATH } from '../operate/terminal';
import { authenticateHeader } from '../security/tokens';

/**
 * Heartbeat tuning. The liveness check uses an APP-LEVEL ping/pong exchanged as
 * regular text frames — these traverse Vite's dev proxy and nginx reliably,
 * unlike WS control-frame pings which some proxies eat (causing spurious
 * ECONNRESET and reconnect storms). Clients echo `{ type: 'pong' }`.
 */
const HEARTBEAT_INTERVAL_MS = 15_000;
const CLIENT_TIMEOUT_MS = 60_000;

interface WsClient {
  socket: WebSocket;
  lastActive: number;
  user: SessionUser | null;
  cookie: string | undefined;
  /** An API token, for programs. */
  authorization: string | undefined;
}

/** Who is there right now: sessions end, tokens get deleted, rights change. */
const whoIs = (c: { cookie?: string; authorization?: string }): AuthContext | null => (c.authorization ? authenticateHeader(c.authorization) : loadSessionByCookieHeader(c.cookie));

interface RequestWithAuth {
  auth?: SessionUser | null;
}

type PushMessage =
  | { type: 'connected'; data: { timestamp: number; user?: { username: string; role: string } | null } }
  | { type: 'telemetry'; data: MetricSnapshot[] }
  | { type: 'notifications'; data: Notification[] }
  | { type: 'alerts'; data: Record<string, never> }
  | { type: 'operate'; data: Record<string, never> }
  | { type: 'boards'; data: Record<string, never> }
  | { type: 'ping'; data: { ts: number } };

/**
 * WebSocket push server. Broadcasts every telemetry tick (default 2s) to all
 * connected clients. Message envelope:
 *   { type: 'telemetry', data: MetricSnapshot[] }
 *   { type: 'notifications', data: Notification[] }
 *   { type: 'alerts', data: {} }     → something about alerts changed, fetch it
 *   { type: 'operate', data: {} }    → the same for actions, runbooks and updates
 *   { type: 'boards', data: {} }     → the same for dashboards, wallboards and the status page
 *   { type: 'ping', data: { ts } }   → clients reply { type: 'pong' }
 *
 * Connections are closed GRACEFULLY (close frame + FIN) on timeout so proxies
 * never observe a reset socket.
 */
export interface WsHandles {
  wss: WebSocketServer;
  /** Push notifications to all connected WS clients (used for Docker events
   *  that bypass the Proxmox notification pipeline). */
  broadcastNotifications(notifications: Notification[]): void;
  broadcastAlertsChanged(): void;
  broadcastOperateChanged(): void;
  broadcastBoardsChanged(): void;
}

export function attachWebSocket(httpServer: HttpServer, broadcaster: TelemetryBroadcaster, provider?: MetricsProvider): WsHandles {
  // One upgrade router for all WebSocket endpoints: a ws server attached
  // with { server, path } rejects every upgrade for any other path.
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 4096,
    verifyClient: (info, done) => {
      // Every WS connection must present a valid session cookie, or guest mode
      // must be enabled. Telemetry is only pushed to authenticated/guest feeds.
      const origin = info.req.headers.origin;
      if (origin && !config.origins.includes(origin)) {
        done(false, 403, 'origin_not_allowed');
        return;
      }
      const { cookie, authorization } = info.req.headers;
      const ctx = whoIs({ cookie, authorization });
      const guest = guestsWelcome();
      if (ctx || (!authorization && (guest || wallByCookie(cookie)))) {
        (info.req as RequestWithAuth).auth = ctx?.user ?? null;
        done(true);
        return;
      }
      done(false, 401, 'unauthorized');
    },
  });
  httpServer.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === '/ws') wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    else if (path === STREAM_PATH) agentStreams.handleUpgrade(req, socket, head);
    else if (path === TERMINAL_PATH) handleTerminalUpgrade(req, socket, head);
    else socket.destroy();
  });
  const clients = new Set<WsClient>();

  wss.on('connection', (socket, request) => {
    const user = (request as RequestWithAuth).auth ?? null;
    const client: WsClient = { socket, lastActive: Date.now(), user, cookie: request.headers.cookie, authorization: request.headers.authorization };
    clients.add(client);

    socket.on('message', () => {
      client.lastActive = Date.now();
    });
    socket.on('close', () => {
      clients.delete(client);
    });
    socket.on('error', () => {
      clients.delete(client);
    });

    send(client, { type: 'connected', data: { timestamp: Date.now(), user: user ? { username: user.username, role: user.role } : null } });
  });

  broadcaster.onTick((snapshots: MetricSnapshot[]) => {
    broadcast(clients, { type: 'telemetry', data: snapshots.map((s) => ({ ...s, sensors: applySensorFlags(s.sensors) })) }, provider);
  });

  broadcaster.onNotifications((notifications: Notification[]) => {
    broadcast(clients, { type: 'notifications', data: notifications });
  });

  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const client of clients) {
      if (now - client.lastActive > CLIENT_TIMEOUT_MS) {
        client.socket.close(1000, 'Heartbeat timeout');
        clients.delete(client);
        continue;
      }
      send(client, { type: 'ping', data: { ts: now } });
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();
  wss.on('close', () => clearInterval(heartbeat));

  return {
    wss,
    broadcastNotifications: (notifications: Notification[]) => broadcast(clients, { type: 'notifications', data: notifications }),
    broadcastAlertsChanged: () => broadcast(clients, { type: 'alerts', data: {} }),
    broadcastOperateChanged: () => broadcast(clients, { type: 'operate', data: {} }),
    broadcastBoardsChanged: () => broadcast(clients, { type: 'boards', data: {} }),
  };
}

function send(client: WsClient, message: PushMessage): void {
  if (client.socket.readyState === WebSocket.OPEN) {
    client.socket.send(JSON.stringify(message));
  }
}

/** What somebody without an account gets of the live feed. */
function trimmed(data: MetricSnapshot[], cookie: string | undefined, provider: MetricsProvider | undefined): string {
  if (!provider) return JSON.stringify({ type: 'telemetry', data: [] });
  const view = viewOf({ signedIn: false, cookie }, provider);
  const seen = new Set(provider.getServers().filter(view.sees).map((s) => s.spec.id));
  return JSON.stringify({ type: 'telemetry', data: data.filter((m) => seen.has(m.serverId)).map((m) => showSnapshot(m, view)) });
}

function broadcast(clients: Set<WsClient>, message: PushMessage, provider?: MetricsProvider): void {
  const payload = JSON.stringify(message);
  const others = new Map<string, string>();
  // Every role may see notifications; guests only when their scope says so
  const membersOnly = (message.type === 'notifications' || message.type === 'alerts') && !guestScopeIncludes('notifications');
  for (const client of clients) {
    const session = whoIs(client);
    // Somebody who signs out doesn't turn into a screen or a guest
    const screen = !session && !client.user && wallByCookie(client.cookie) !== null;
    if (!session && !screen && (client.user || !guestsWelcome())) {
      client.socket.close(1008, 'Session expired or revoked');
      clients.delete(client);
      continue;
    }
    // Screens are told that alerts changed, not what people are told about them
    if (membersOnly && !session && !(screen && message.type === 'alerts')) continue;
    if (message.type === 'boards' && !session && !screen) continue;
    if (message.type === 'operate' && !can(session, 'runbooks.view')) continue;
    if (client.socket.bufferedAmount > 1024 * 1024) {
      client.socket.terminate();
      clients.delete(client);
      continue;
    }
    if (client.socket.readyState !== WebSocket.OPEN) continue;
    if (session || message.type !== 'telemetry') {
      client.socket.send(payload);
      continue;
    }
    // All guests get the same, and each screen what is on its wall
    const kind = screen ? (client.cookie ?? '') : '';
    if (!others.has(kind)) others.set(kind, trimmed(message.data, screen ? client.cookie : undefined, provider));
    client.socket.send(others.get(kind)!);
  }
}
