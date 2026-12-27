import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { z } from 'zod';
import { config } from '../config';
import { getDb } from '../db/database';
import { checkUrlAddress, guardedLookup, RefusedAddressError } from '../security/outbound';
import { getSetting } from '../security/settings';
import { getSmtpConfig, sendEmail, smtpConfigured } from '../security/smtp';
import { getIntegration, listIntegrations, secretValue } from '../services/integrations';
import { hostList, SEVERITIES, type AlertSeverity } from './model';

/** Where messages go: what each kind of channel needs, and how to talk to it. */

export const CHANNEL_KINDS = ['ntfy', 'gotify', 'discord', 'slack', 'telegram', 'email', 'webhook'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const isChannelKind = (kind: string): kind is ChannelKind => (CHANNEL_KINDS as readonly string[]).includes(kind);

/** The mail server from Settings, as a channel that is always there. */
export const SMTP_CHANNEL = 'smtp';

/* ── What a channel needs ───────────────────────────────────────────── */

const httpUrl = z
  .string()
  .trim()
  .max(2_000)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
    } catch {
      return false;
    }
  }, 'must be a full address like https://example.com');
const secret = z.string().trim().min(1).max(2_000);
const emails = z
  .string()
  .trim()
  .max(1_000)
  .refine((v) => v.split(',').every((a) => /^[^\s@<>,]+@[^\s@<>,]+$/.test(a.trim())), 'must be email addresses, separated by commas');

const NEEDS = {
  ntfy: {
    config: z.object({ url: httpUrl.default('https://ntfy.sh'), topic: z.string().trim().regex(/^[-_A-Za-z0-9]{1,64}$/, 'can hold letters, digits, - and _') }).strict(),
    secrets: z.object({ token: secret.optional() }).strict(),
  },
  gotify: { config: z.object({ url: httpUrl }).strict(), secrets: z.object({ token: secret }).strict() },
  // These addresses let anybody who knows them post, so they are secrets
  discord: { config: z.object({}).strict(), secrets: z.object({ url: httpUrl }).strict() },
  slack: { config: z.object({}).strict(), secrets: z.object({ url: httpUrl }).strict() },
  telegram: {
    config: z.object({ chatId: z.union([z.string(), z.number()]).transform(String).pipe(z.string().trim().min(1).max(100)), apiUrl: httpUrl.optional() }).strict(),
    secrets: z.object({ botToken: secret }).strict(),
  },
  email: { config: z.object({ to: emails }).strict(), secrets: z.object({}).strict() },
  webhook: { config: z.object({ url: httpUrl }).strict(), secrets: z.object({ signingKey: secret.optional(), authorization: secret.optional() }).strict() },
} satisfies Record<ChannelKind, { config: z.ZodType; secrets: z.ZodType }>;

/** Check the settings of a channel as a whole. Returns what to store, or what is wrong. */
export function checkChannel(kind: ChannelKind, given: { config: unknown; secrets: Record<string, string> }): { config: Record<string, unknown>; problems: string[] } {
  const problems: string[] = [];
  const read = (part: 'config' | 'secrets', value: unknown): Record<string, unknown> => {
    const parsed = NEEDS[kind][part].safeParse(value);
    if (parsed.success) return parsed.data;
    problems.push(...parsed.error.issues.map((i) => `${i.path.join('.') || kind}: ${i.message}`));
    return {};
  };
  read('secrets', given.secrets);
  return { config: read('config', given.config), problems };
}

/* ── Channels and what they hear about ──────────────────────────────── */

export const routeSchema = z
  .object({
    minSeverity: z.enum(SEVERITIES).default('warning'),
    /** Only incidents that touch one of these hosts. Empty means all. */
    hosts: hostList.default([]),
    /** Also say when it is over. */
    resolved: z.boolean().default(true),
    /** Logins, changed settings, failed backups and the like. */
    system: z.boolean().default(false),
    /** Again every so many minutes until somebody acknowledges. 0 = once. */
    repeatMinutes: z.number().int().min(0).max(7 * 24 * 60).default(0),
  })
  .strict();
export type Route = z.output<typeof routeSchema>;

export interface Channel {
  id: string;
  name: string;
  kind: ChannelKind;
  enabled: boolean;
  /** False when something it needs is missing. */
  ready: boolean;
  builtIn: boolean;
  config: Record<string, unknown>;
  /** Names of the secrets that are set, never their values. */
  secretFields: string[];
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  route: Route;
}

interface RouteRow {
  channel_id: string;
  enabled: number;
  min_severity: string;
  hosts: string;
  resolved: number;
  system: number;
  repeat_minutes: number;
}

/** Telegram and email always carried system messages; new kinds have to ask. */
const defaultRoute = (id: string, kind: ChannelKind): Route => routeSchema.parse({ system: kind === 'telegram' || id === SMTP_CHANNEL });

export function setRoute(id: string, route: Route, enabled = true): void {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO alert_routes (channel_id, enabled, min_severity, hosts, resolved, system, repeat_minutes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, enabled ? 1 : 0, route.minSeverity, JSON.stringify(route.hosts), route.resolved ? 1 : 0, route.system ? 1 : 0, route.repeatMinutes);
}

/** What a demo shows. Nothing is ever sent to them. */
const DEMO_CHANNELS: Array<Pick<Channel, 'id' | 'name' | 'kind' | 'config' | 'secretFields'> & { route: Partial<Route> }> = [
  { id: 'demo-phone', name: 'Phone', kind: 'ntfy', config: { url: 'https://ntfy.example.com', topic: 'homelab' }, secretFields: ['token'], route: { minSeverity: 'critical', repeatMinutes: 60 } },
  { id: 'demo-discord', name: 'Homelab Discord', kind: 'discord', config: {}, secretFields: ['url'], route: { minSeverity: 'warning' } },
  { id: 'demo-mail', name: 'Admin inbox', kind: 'email', config: { to: 'admin@example.com' }, secretFields: [], route: { minSeverity: 'info', resolved: false, system: true } },
];

export function listChannels(): Channel[] {
  const routes = new Map((getDb().prepare('SELECT * FROM alert_routes').all() as RouteRow[]).map((r) => [r.channel_id, r]));
  const routeOf = (id: string, kind: ChannelKind): Route => {
    const r = routes.get(id);
    if (!r) return defaultRoute(id, kind);
    return { minSeverity: r.min_severity as AlertSeverity, hosts: JSON.parse(r.hosts) as string[], resolved: r.resolved === 1, system: r.system === 1, repeatMinutes: r.repeat_minutes };
  };

  if (config.mockMode) {
    return DEMO_CHANNELS.map((c) => ({
      ...c, enabled: true, ready: true, builtIn: false, lastSuccessAt: null, lastErrorAt: null, lastError: null, route: routeSchema.parse(c.route),
    }));
  }

  const channels: Channel[] = listIntegrations().flatMap((i) => {
    if (!isChannelKind(i.kind)) return [];
    const present = Object.fromEntries(i.secretFields.map((f) => [f, f === 'url' ? 'https://set' : 'set']));
    // Channels from before there were alerts may carry settings nobody reads
    const known = Object.fromEntries(Object.entries(i.config ?? {}).filter(([k]) => k in NEEDS[i.kind as ChannelKind].config.shape));
    const { problems } = checkChannel(i.kind, { config: known, secrets: Object.fromEntries(Object.entries(present).filter(([k]) => k in NEEDS[i.kind as ChannelKind].secrets.shape)) });
    return {
      id: i.id, name: i.name, kind: i.kind, enabled: i.enabled, builtIn: false,
      ready: problems.length === 0 && (i.kind !== 'email' || smtpConfigured()),
      config: known, secretFields: i.secretFields,
      lastSuccessAt: i.lastSuccessAt, lastErrorAt: i.lastErrorAt, lastError: i.lastError,
      route: routeOf(i.id, i.kind),
    };
  });
  if (smtpConfigured()) {
    channels.push({
      id: SMTP_CHANNEL, name: 'Email from Settings', kind: 'email', builtIn: true,
      enabled: routes.get(SMTP_CHANNEL)?.enabled !== 0, ready: true,
      config: { to: getSetting('security.smtpTo').trim() || getSmtpConfig().from }, secretFields: [],
      lastSuccessAt: null, lastErrorAt: null, lastError: null,
      route: routeOf(SMTP_CHANNEL, 'email'),
    });
  }
  return channels.sort((a, b) => a.name.localeCompare(b.name));
}

/* ── Messages ───────────────────────────────────────────────────────── */

export interface Message {
  event: 'firing' | 'update' | 'reminder' | 'resolved' | 'system' | 'test';
  severity: AlertSeverity | 'success';
  title: string;
  text: string;
  at: number;
  /** Opens the incident in the dashboard. */
  url?: string;
  /** For webhooks: the same thing as data. */
  incident?: {
    id: number;
    status: string;
    severity: string;
    openedAt: number;
    resolvedAt: number | null;
    alerts: Array<{ rule: string; host: string; resource: string; severity: string; summary: string; value: number | null; firedAt: number; resolvedAt: number | null }>;
  };
}

/** A failure to deliver. The text never holds secrets: people read it. */
export class DeliveryError extends Error {
  constructor(message: string, readonly permanent: boolean, readonly retryAfterMs?: number) {
    super(message);
  }
}

const COLORS: Record<Message['severity'], number> = { critical: 0xd9363e, warning: 0xd98e04, info: 0x3b82f6, success: 0x2f9e58 };
const MARKS: Record<Message['severity'], string> = { critical: '🔴', warning: '🟡', info: '🔵', success: '🟢' };
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

const TIMEOUT_MS = 10_000;

function post(url: string, body: unknown, headers: Record<string, string> = {}, family?: 4): Promise<void> {
  const target = new URL(url);
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const failed = (err: Error) => {
      if (err instanceof DeliveryError) return reject(err);
      if (err instanceof RefusedAddressError) return reject(new DeliveryError(err.message, true));
      // Node's own messages name the host and port, which are no secret; paths never show up
      reject(new DeliveryError(`could not be reached (${(err as NodeJS.ErrnoException).code ?? err.message})`, false));
    };
    try {
      checkUrlAddress(target);
    } catch (err) {
      return failed(err as Error);
    }
    const req = (target.protocol === 'https:' ? https : http).request(
      target,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), 'User-Agent': 'Nexora', ...headers },
        timeout: TIMEOUT_MS,
        family,
        lookup: guardedLookup,
      },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) return resolve();
        const after = Number(res.headers['retry-after']);
        if (status === 429) return reject(new DeliveryError('asked us to slow down (429)', false, Number.isFinite(after) ? after * 1_000 : 60_000));
        // A redirect could carry the secret somewhere else, so it is not followed
        if (status >= 300 && status < 400) return reject(new DeliveryError(`answered with a redirect (${status}); use the final address`, true));
        reject(new DeliveryError(`answered ${status} ${http.STATUS_CODES[status] ?? ''}`.trim(), status >= 400 && status < 500 && status !== 408));
      },
    );
    req.on('timeout', () => req.destroy(new DeliveryError('did not answer in time', false)));
    req.on('error', failed);
    req.end(payload);
  });
}

const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const SENDERS: Record<ChannelKind, (m: Message, config: Record<string, string>, secrets: Record<string, string>) => Promise<void>> = {
  ntfy: (m, c, s) =>
    post(
      c.url,
      { topic: c.topic, title: clip(m.title, 250), message: clip(m.text, 3_500) || m.title, priority: { critical: 5, warning: 4, info: 3, success: 3 }[m.severity], tags: [{ critical: 'rotating_light', warning: 'warning', info: 'information_source', success: 'white_check_mark' }[m.severity]], ...(m.url && { click: m.url }) },
      s.token ? { Authorization: `Bearer ${s.token}` } : {},
    ),
  gotify: (m, c, s) =>
    post(
      `${c.url.replace(/\/+$/, '')}/message`,
      { title: m.title, message: m.text, priority: { critical: 8, warning: 5, info: 3, success: 3 }[m.severity], ...(m.url && { extras: { 'client::notification': { click: { url: m.url } } } }) },
      { 'X-Gotify-Key': s.token },
    ),
  discord: (m, _c, s) =>
    post(s.url, {
      embeds: [{ title: clip(m.title, 250), description: clip(m.text, 4_000), color: COLORS[m.severity], timestamp: new Date(m.at).toISOString(), ...(m.url && { url: m.url }) }],
      // A host named @everyone must not ping anybody
      allowed_mentions: { parse: [] },
    }),
  // Attachments are what Mattermost and Rocket.Chat understand too
  slack: (m, _c, s) =>
    post(s.url, {
      attachments: [{ color: `#${COLORS[m.severity].toString(16).padStart(6, '0')}`, fallback: escapeHtml(m.title), title: escapeHtml(m.title), text: escapeHtml(clip(m.text, 3_500)), mrkdwn_in: [], ts: Math.floor(m.at / 1_000), ...(m.url && { title_link: m.url }) }],
    }),
  telegram: (m, c, s) => {
    const link = m.url ? `\n\n<a href="${escapeHtml(m.url).replace(/"/g, '&quot;')}">Open in Nexora</a>` : '';
    const base = (c.apiUrl ?? 'https://api.telegram.org').replace(/\/+$/, '');
    return post(
      `${base}/bot${encodeURIComponent(s.botToken)}/sendMessage`,
      { chat_id: c.chatId, text: `${MARKS[m.severity]} <b>${escapeHtml(m.title)}</b>\n\n${escapeHtml(clip(m.text, 3_000))}${link}`, parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
      {},
      // Telegram's IPv6 address stalls on hosts that have no IPv6 route
      c.apiUrl ? undefined : 4,
    );
  },
  webhook: (m, c, s) => {
    const { at, ...rest } = m;
    const body = { ...rest, sentAt: at };
    return post(c.url, body, {
      ...(s.authorization && { Authorization: s.authorization }),
      ...(s.signingKey && { 'X-Nexora-Signature': `sha256=${crypto.createHmac('sha256', s.signingKey).update(JSON.stringify(body)).digest('hex')}` }),
    });
  },
  email: async (m, c) => {
    if (!smtpConfigured()) throw new DeliveryError('needs a mail server, set one up in Settings', true);
    const smtp = getSmtpConfig();
    const text = [m.text, ...(m.url ? ['', m.url] : [])].join('\n');
    for (const to of c.to.split(',').map((a) => a.trim())) {
      try {
        await sendEmail({ ...smtp, to, subject: `${MARKS[m.severity]} ${m.title}`, text });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'failed';
        // 5xx answers are final, everything else may pass
        throw new DeliveryError(`mail server: ${clip(message, 200)}`, /^SMTP error: 5/.test(message));
      }
    }
  },
};

/** Deliver one message, or throw a DeliveryError. A demo only pretends. */
export async function send(channel: Channel, message: Message): Promise<void> {
  if (config.mockMode) return;
  if (!channel.ready) throw new DeliveryError('is missing some of its settings', true);
  const secrets: Record<string, string> = {};
  if (!channel.builtIn && getIntegration(channel.id)) {
    for (const field of channel.secretFields) secrets[field] = secretValue(channel.id, field) ?? '';
  }
  await SENDERS[channel.kind](message, channel.config as Record<string, string>, secrets);
}
