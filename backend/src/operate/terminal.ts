import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { z } from 'zod';
import { simulated } from '../alerts/store';
import { config } from '../config';
import { getDb } from '../db/database';
import { audit } from '../security/audit';
import { roleHasPermission } from '../security/permissions';
import { loadSessionByCookieHeader, type AuthContext } from '../security/session';
import { getBoolSetting, getIntSetting } from '../security/settings';
import { converse, type OperatorSession } from './channel';
import { demoShell } from './demoShell';
import { obstacle, type OperateHost } from './hosts';
import { halted } from './operations';
import { distrust } from './operators';

/**
 * Terminals. The browser gets a ticket over HTTP, where permission, CSRF and
 * the step-up are checked, and trades it for the WebSocket within seconds.
 *
 *   browser → Core  {ticket}, then binary: keys; {type:'resize', cols, rows}, {type:'taken', bytes}
 *   Core → browser  binary: output; {type:'opened', login}, {type:'closed', message}
 *
 * Output flows only as fast as the browser takes it (`taken`), all the way
 * back to the shell. What the shell prints is recorded; what is typed is not,
 * so a password at a prompt is not in a recording.
 */

export const TERMINAL_PATH = '/ws/terminal';
const TICKET_MS = 30_000;
const WINDOW = 256 * 1024;
const CHECK_MS = 5_000;
const MAX_HOURS = 12;
const MAX_OPEN = 20;
const MAX_RECORDING = 32 * 1024 * 1024;
const DAY = 86_400_000;

export const sizeSchema = z.object({ cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) });

interface Ticket {
  session: string;
  host: OperateHost;
  container: string;
  until: number;
  cols: number;
  rows: number;
  ip: string;
}
const tickets = new Map<string, Ticket>();
const open = new Set<string>();

/** Why no terminal can be opened there, or null. */
export const terminalObstacle = (host: OperateHost, container: string): string | null =>
  halted() ?? (container ? obstacle(host, 'container-terminal', container) : obstacle(host, 'terminal')) ?? (open.size >= MAX_OPEN ? 'Too many terminals are open.' : null);

export function issueTicket(auth: AuthContext, host: OperateHost, container: string, { cols, rows }: { cols: number; rows: number }, ip: string): string {
  const now = Date.now();
  for (const [k, t] of tickets) if (t.until < now) tickets.delete(k);
  const ticket = crypto.randomBytes(32).toString('base64url');
  tickets.set(ticket, { session: auth.sessionId, host, container, until: now + TICKET_MS, cols, rows, ip });
  return ticket;
}

/* ── Recordings (asciicast v2) ──────────────────────────────────────── */

const recordings = () => path.join(config.dataDir, 'terminal-recordings');
export const recordingFile = (id: string) => path.join(recordings(), `${id}.cast`);

class Recorder {
  private readonly fd: number;
  private readonly from = Date.now();
  private readonly decoder = new TextDecoder();
  private size = 0;

  constructor(id: string, title: string, size: { cols: number; rows: number }) {
    fs.mkdirSync(recordings(), { recursive: true, mode: 0o700 });
    this.fd = fs.openSync(recordingFile(id), 'wx', 0o600);
    fs.writeSync(this.fd, `${JSON.stringify({ version: 2, width: size.cols, height: size.rows, timestamp: Math.floor(this.from / 1_000), title })}\n`);
  }

  private put(kind: 'o' | 'r', text: string): void {
    if (!text || this.size > MAX_RECORDING) return;
    const line = `${JSON.stringify([(Date.now() - this.from) / 1_000, kind, text])}\n`;
    this.size += line.length;
    fs.writeSync(this.fd, line);
    if (this.size > MAX_RECORDING) fs.writeSync(this.fd, `${JSON.stringify([(Date.now() - this.from) / 1_000, 'o', '\r\n[The recording ends here: it got too long.]\r\n'])}\n`);
  }

  output(data: Buffer): void {
    this.put('o', this.decoder.decode(data, { stream: true }));
  }
  resize(cols: number, rows: number): void {
    this.put('r', `${cols}x${rows}`);
  }
  close(): void {
    fs.closeSync(this.fd);
  }
}

export function pruneRecordings(now = Date.now()): void {
  const db = getDb();
  const until = now - Math.max(1, getIntSetting('terminal.recordingDays', 30)) * DAY;
  for (const { id } of db.prepare('SELECT id FROM terminal_sessions WHERE recording = 1 AND started_at < ?').all(until) as Array<{ id: string }>) {
    fs.rmSync(recordingFile(id), { force: true });
    db.prepare('UPDATE terminal_sessions SET recording = 0 WHERE id = ?').run(id);
  }
  db.prepare('DELETE FROM terminal_sessions WHERE recording = 0 AND started_at < ?').run(Math.min(until, now - 365 * DAY));
}

export interface TerminalRow {
  id: string;
  host: string;
  host_name: string;
  container: string;
  login: string;
  by: string;
  ip: string;
  started_at: number;
  ended_at: number | null;
  ending: string;
  recording: number;
}

export function listTerminals(limit: number, before = Infinity): TerminalRow[] {
  return getDb().prepare('SELECT * FROM terminal_sessions WHERE simulated = ? AND started_at < ? ORDER BY started_at DESC LIMIT ?').all(simulated(), Math.min(before, Number.MAX_SAFE_INTEGER), limit) as TerminalRow[];
}

export const getTerminal = (id: string) => getDb().prepare('SELECT * FROM terminal_sessions WHERE id = ? AND simulated = ?').get(id, simulated()) as TerminalRow | undefined;

/** Terminals that were open when Nexora stopped are not any more. */
export function startTerminals(): void {
  const db = getDb();
  for (const { id } of db.prepare('SELECT id FROM terminal_sessions WHERE ended_at IS NULL').all() as Array<{ id: string }>) {
    // The last thing that was recorded is the best guess at when that was
    const last = fs.statSync(recordingFile(id), { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
    db.prepare(`UPDATE terminal_sessions SET ended_at = ?, ending = 'Nexora was restarted.' WHERE id = ?`).run(Math.round(last), id);
  }
  pruneRecordings();
  setInterval(pruneRecordings, DAY / 4).unref();
}

/* ── The WebSocket ──────────────────────────────────────────────────── */

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024 });

export function handleTerminalUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
  const origin = req.headers.origin;
  const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  // Another site must not be able to open one with this browser's cookie
  if (!origin || !config.corsOrigin.split(',').map((v) => v.trim()).includes(origin)) return void refuse('403 Forbidden');
  if (!loadSessionByCookieHeader(req.headers.cookie)) return void refuse('401 Unauthorized');
  wss.handleUpgrade(req, socket, head, (ws) => greet(ws, req.headers.cookie));
}

function greet(ws: WebSocket, cookie: string | undefined): void {
  const timer = setTimeout(() => ws.close(4401, 'no ticket'), 10_000);
  ws.on('error', () => ws.terminate());
  ws.once('message', (data) => {
    clearTimeout(timer);
    let ticket: Ticket | undefined;
    try {
      const { ticket: t } = z.object({ ticket: z.string() }).parse(JSON.parse(data.toString()));
      ticket = tickets.get(t);
      tickets.delete(t);
    } catch {
      /* not a ticket */
    }
    const auth = loadSessionByCookieHeader(cookie);
    if (!ticket || ticket.until < Date.now() || auth?.sessionId !== ticket.session) return ws.close(4401, 'no ticket');
    serve(ws, auth, ticket, cookie);
  });
}

const commandSchema = z.discriminatedUnion('type', [z.object({ type: z.literal('resize') }).extend(sizeSchema.shape), z.object({ type: z.literal('taken'), bytes: z.number().int().min(1).max(WINDOW) })]);

function serve(ws: WebSocket, auth: AuthContext, t: Ticket, cookie: string | undefined): void {
  const id = crypto.randomUUID();
  const { user } = auth;
  const { host, container } = t;
  const place = container ? `${container} on ${host.name}` : host.name;
  const started = Date.now();
  const record = (action: string, result: 'success' | 'failure', details: string) =>
    audit({ ts: Date.now(), userId: user.id, username: user.username, role: user.role, ip: t.ip, action, target: place, result, details });
  const why = terminalObstacle(host, container);
  if (why) {
    ws.send(JSON.stringify({ type: 'closed', message: why }));
    return ws.close(1000);
  }

  let recorder: Recorder | null = null;
  let login = '';
  let opened = false;
  let done = false;
  let lastKey = started;
  open.add(id);

  const finish = (message: string): void => {
    if (done) return;
    done = true;
    clearInterval(watch);
    open.delete(id);
    recorder?.close();
    if (opened) {
      getDb().prepare('UPDATE terminal_sessions SET ended_at = ?, ending = ? WHERE id = ?').run(Date.now(), message, id);
      record('terminal.closed', 'success', JSON.stringify({ session: id, seconds: Math.round((Date.now() - started) / 1_000), ending: message }));
    } else record('terminal.failed', 'failure', message);
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'closed', message }));
      ws.close(1000);
    }
  };

  const events = {
    distrust: (key: string) => distrust(host.agentId!, key),
    note: (data: unknown) => {
      const note = z.object({ opened: z.literal(true), user: z.string().max(64).default('') }).safeParse(data);
      if (!note.success || opened) return;
      opened = true;
      login = container ? '' : note.data.user;
      const recording = getBoolSetting('terminal.record');
      if (recording) recorder = new Recorder(id, `${login ? `${login}@` : ''}${place}`, t);
      getDb()
        .prepare('INSERT INTO terminal_sessions (id, host, host_name, container, login, user_id, by, ip, started_at, recording, simulated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, host.key, host.name, container, login, user.id, user.username, t.ip, started, recording ? 1 : 0, simulated());
      record('terminal.opened', 'success', JSON.stringify({ session: id, login, container: container || undefined, recording }));
      ws.send(JSON.stringify({ type: 'opened', login, recording }));
    },
    output: (data: Buffer) => {
      recorder?.output(data);
      if (ws.readyState === ws.OPEN) ws.send(data);
    },
    result: (r: { ok: boolean; message: string }) => finish(r.message || 'The shell ended.'),
    lost: (reason: string) => finish(reason),
  };
  const session: OperatorSession = config.mockMode
    ? demoShell(host, container, events)
    : converse(host.agentId!, { id, action: container ? 'container.terminal' : 'terminal', args: { ...(container && { name: container }), cols: t.cols, rows: t.rows }, by: user.username, credit: WINDOW }, events);

  const stop = (message: string): void => {
    finish(message);
    session.hangup();
    session.close();
  };

  ws.on('message', (data: RawData, isBinary) => {
    if (done) return;
    if (isBinary) {
      lastKey = Date.now();
      return session.input(Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]));
    }
    let command;
    try {
      command = commandSchema.parse(JSON.parse(data.toString()));
    } catch {
      return stop('The browser sent something that makes no sense.');
    }
    if (command.type === 'taken') session.grant(command.bytes);
    else {
      session.resize(command.cols, command.rows);
      recorder?.resize(command.cols, command.rows);
    }
  });
  ws.on('close', () => stop('Closed.'));

  // Whatever would keep it from being opened now ends it, too
  const watch = setInterval(() => {
    const now = loadSessionByCookieHeader(cookie);
    const locked = halted();
    if (!now || now.sessionId !== auth.sessionId) stop('You are not signed in any more.');
    else if (!roleHasPermission(now.user.role, 'terminal.open')) stop('You may not use terminals any more.');
    else if (locked) stop(locked);
    else if (Date.now() - lastKey > Math.max(1, getIntSetting('terminal.idleMinutes', 15)) * 60_000) stop('Closed because nothing was typed for a while.');
    else if (Date.now() - started > MAX_HOURS * 3_600_000) stop(`Closed after ${MAX_HOURS} hours.`);
  }, CHECK_MS);
  if (done) clearInterval(watch);
}
