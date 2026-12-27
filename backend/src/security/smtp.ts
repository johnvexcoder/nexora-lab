import { randomUUID } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { distrusted } from './outbound';
import { getBoolSetting, getIntSetting, getSetting } from './settings';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  secure: boolean;
  tls: SmtpTls;
}

/**
 * How sure the connection has to be. `verify`: encrypted, and the certificate
 * proves which server this is. `any`: encrypted, whoever answers. `none`: also
 * in the clear, when the server offers nothing better.
 */
export const SMTP_TLS = ['verify', 'any', 'none'] as const;
export type SmtpTls = (typeof SMTP_TLS)[number];

/** True when the admin has configured outbound SMTP. */
export function smtpConfigured(): boolean {
  const cfg = getSmtpConfig();
  return Boolean(cfg.host && cfg.port > 0 && cfg.from);
}

/** Never returns secrets to callers — only booleans/status for the UI. */
export function smtpStatus(): { configured: boolean; host: string; from: string } {
  const cfg = getSmtpConfig();
  return { configured: smtpConfigured(), host: cfg.host, from: cfg.from };
}

export function getSmtpConfig(): SmtpConfig {
  const rawPort = getIntSetting('security.smtpPort', 587);
  return {
    host: getSetting('security.smtpHost').trim(),
    port: rawPort,
    user: getSetting('security.smtpUser').trim(),
    password: getSetting('security.smtpPassword'),
    from: getSetting('security.smtpFrom').trim(),
    secure: getBoolSetting('security.smtpSecure'),
    tls: SMTP_TLS.find((t) => t === getSetting('security.smtpTls')) ?? 'verify',
  };
}

const CRLF = '\r\n';
const TIMEOUT_MS = 15_000;

/** One conversation with a mail server: a command, then its whole reply. */
class SmtpConnection {
  private buffer = '';
  private lines: string[] = [];
  private waiting: { resolve: (reply: string) => void; reject: (err: Error) => void } | null = null;
  private replies: string[] = [];
  private error: Error | null = null;

  constructor(private socket: net.Socket) {
    this.listen();
  }

  private listen(): void {
    this.socket.setTimeout(TIMEOUT_MS, () => this.fail(new Error('the mail server did not answer in time')));
    this.socket.on('data', (chunk) => this.read(chunk.toString('utf8')));
    this.socket.on('error', (err) => this.fail(err));
    this.socket.on('close', () => this.fail(new Error('the mail server hung up')));
  }

  private read(text: string): void {
    this.buffer += text;
    for (let end = this.buffer.indexOf('\n'); end !== -1; end = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, end).replace(/\r$/, '');
      this.buffer = this.buffer.slice(end + 1);
      this.lines.push(line);
      // "250-" has more to come, "250 " is the last line
      if (/^\d{3}-/.test(line)) continue;
      this.replies.push(this.lines.join('\n'));
      this.lines = [];
    }
    this.settle();
  }

  private fail(err: Error): void {
    this.error ??= err;
    this.settle();
  }

  private settle(): void {
    if (!this.waiting) return;
    const reply = this.replies.shift();
    if (reply === undefined && !this.error) return;
    const { resolve, reject } = this.waiting;
    this.waiting = null;
    if (reply === undefined) reject(this.error!);
    else if (Number.parseInt(reply.slice(0, 3), 10) >= 400) reject(new Error(`SMTP error: ${reply}`));
    else resolve(reply);
  }

  reply(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.settle();
    });
  }

  command(line: string): Promise<string> {
    this.socket.write(line + CRLF);
    return this.reply();
  }

  /** Go on encrypted. The server says nothing after the handshake. */
  async startTls(host: string, mode: SmtpTls): Promise<void> {
    await this.command('STARTTLS');
    this.socket.removeAllListeners();
    this.socket.setTimeout(0);
    // Whatever came before encryption could have been slipped in by others
    this.buffer = '';
    this.lines = [];
    this.replies = [];
    const plain = this.socket;
    this.socket = await new Promise<net.Socket>((resolve, reject) => {
      const secure = tls.connect({ socket: plain, ...tlsOptions(host, mode) }, () => resolve(secure));
      secure.setTimeout(TIMEOUT_MS, () => secure.destroy(new Error('the mail server did not answer in time')));
      secure.once('error', reject);
    });
    this.socket.removeAllListeners('error');
    this.listen();
  }

  close(): void {
    this.socket.removeAllListeners();
    this.socket.on('error', () => undefined);
    this.socket.destroy();
  }
}

function tlsOptions(host: string, mode: SmtpTls): tls.ConnectionOptions {
  return { minVersion: 'TLSv1.2', rejectUnauthorized: mode === 'verify', ...(net.isIP(host) === 0 && { servername: host }) };
}

/** A header value on one line, encoded when it is more than plain ASCII. */
function header(value: string): string {
  const line = value.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(line)) return line;
  // At most 75 characters per encoded word, and never half a character
  const words: string[] = [];
  let word = '';
  for (const char of line) {
    if (Buffer.byteLength(word + char) > 42) {
      words.push(word);
      word = '';
    }
    word += char;
  }
  return [...words, word].map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join(`${CRLF} `);
}

/**
 * Minimal dependency-free SMTP client: plain, implicit TLS (465) and STARTTLS
 * whenever the server offers it. Throws on any error reply.
 */
export async function sendEmail(opts: {
  host: string;
  port: number;
  user?: string;
  password?: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  secure?: boolean;
  tls?: SmtpTls;
}): Promise<void> {
  const mode = opts.tls ?? 'verify';
  // "Secure" on a port that starts in the clear has always meant STARTTLS here
  const implicitTls = opts.port === 465 || (opts.secure === true && opts.port !== 587 && opts.port !== 25);
  const address = { host: opts.host, port: opts.port };
  const smtp = new SmtpConnection(implicitTls ? tls.connect({ ...address, ...tlsOptions(opts.host, mode) }) : net.connect(address));
  const clean = (value: string) => value.replace(/[\r\n<>]/g, '').trim();
  const [from, to] = [clean(opts.from), clean(opts.to)];

  try {
    await smtp.reply(); // greeting
    let offers = await smtp.command('EHLO homelab-dashboard');
    if (!implicitTls && /^250[- ]STARTTLS\b/im.test(offers)) {
      await smtp.startTls(opts.host, mode);
      offers = await smtp.command('EHLO homelab-dashboard');
    } else if (!implicitTls && mode !== 'none') {
      // Also what somebody in between would make it look like, to read the password
      throw new Error('it offers no encryption. If that is right for this server, choose "Encrypt only if possible" in the mail settings');
    }

    if (opts.user && opts.password) {
      const methods = /^250[- ]AUTH[ =](.*)$/im.exec(offers)?.[1].toUpperCase().split(/\s+/) ?? [];
      if (methods.includes('PLAIN') && !methods.includes('LOGIN')) {
        await smtp.command(`AUTH PLAIN ${Buffer.from(`\0${opts.user}\0${opts.password}`).toString('base64')}`);
      } else {
        await smtp.command('AUTH LOGIN');
        await smtp.command(Buffer.from(opts.user).toString('base64'));
        await smtp.command(Buffer.from(opts.password).toString('base64'));
      }
    }

    await smtp.command(`MAIL FROM:<${from}>`);
    await smtp.command(`RCPT TO:<${to}>`);
    await smtp.command('DATA');
    // Base64 keeps lines short and leaves no line with a lone dot in it
    const body = Buffer.from(opts.text).toString('base64').replace(/.{76}(?=.)/g, `$&${CRLF}`);
    await smtp.command(
      [
        `From: ${from}`,
        `To: ${to}`,
        `Subject: ${header(opts.subject)}`,
        `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
        `Message-ID: <${randomUUID()}@nexora.invalid>`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        body,
        '.',
      ].join(CRLF),
    );
    // Delivered; a rude goodbye changes nothing
    await smtp.command('QUIT').catch(() => undefined);
  } catch (err) {
    if (distrusted(err)) throw new Error(`its certificate is not trusted (${(err as NodeJS.ErrnoException).code}). If it is your own server, choose "Accept any certificate" in the mail settings`, { cause: err });
    throw err;
  } finally {
    smtp.close();
  }
}

/** Sends an OTP email to a user using the configured SMTP settings. */
export async function sendOtpEmail(to: string, code: string): Promise<void> {
  const cfg = getSmtpConfig();
  if (!cfg.host || !cfg.from) throw new Error('smtp_not_configured');
  await sendEmail({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    secure: cfg.secure,
    tls: cfg.tls,
    from: cfg.from,
    to,
    subject: 'Nexora Lab — verification code',
    text: [
      'Your Nexora Lab verification code is:',
      '',
      `  ${code}`,
      '',
      'This code expires in 10 minutes. If you did not request it, you can safely ignore this email.',
    ].join('\n'),
  });
}
