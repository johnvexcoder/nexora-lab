import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { refusal } from '../../security/outbound';
import type { Item, Remote } from './index';

/** SFTP: any machine one can reach with SSH. Done by OpenSSH's own `sftp`, with a key instead of a password. */

const FOLDER = /^[^"\\\p{C}*?[\]]{1,500}$/u;
export const sftpConfig = z
  .object({
    host: z.string().trim().regex(/^[a-zA-Z0-9]([a-zA-Z0-9.:-]{0,251}[a-zA-Z0-9])?$/, 'must be a name or an address'),
    port: z.coerce.number().int().min(1).max(65_535).default(22),
    username: z.string().trim().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]{0,63}$/, 'is not a user name'),
    folder: z.string().trim().regex(FOLDER, 'must be the path of a folder'),
    /** The server's key, as first seen. It has to be the same ever after. */
    hostKey: z.string().regex(/^[a-z0-9@.-]+ [A-Za-z0-9+/=]+$/).optional(),
  })
  .strict();
export const sftpSecrets = z.object({ privateKey: z.string().regex(/^-----BEGIN OPENSSH PRIVATE KEY-----\n[\s\S]+-----END OPENSSH PRIVATE KEY-----\n$/) }).strict();

interface Ran {
  code: number;
  out: string;
  err: string;
}

const run = (command: string, args: string[], input: string, timeout: number) =>
  new Promise<Ran>((resolve, reject) => {
    const child = execFile(command, args, { timeout, maxBuffer: 8 * 1024 * 1024, env: { PATH: process.env.PATH, LC_ALL: 'C' } }, (err, out, text) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
      if (e?.code === 'ENOENT') return reject(new Error(`OpenSSH is not installed where Nexora runs (${command}).`));
      if (e?.killed) return reject(new Error('The server took too long.'));
      resolve({ code: err ? 1 : 0, out, err: text });
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });

const SAYS: Array<[RegExp, string]> = [
  [/Host key verification failed|IDENTIFICATION HAS CHANGED/i, "The server shows another key than before. Either it was set up anew, or something else answers at this address. If it was set up anew, remove this storage and add it again."],
  [/Permission denied \(/i, "The server doesn't accept Nexora's key for this user. Is it in authorized_keys?"],
  [/Could not resolve/i, 'There is no machine with this name.'],
  [/Connection refused/i, 'Nothing answers at this address and port.'],
  [/timed out|No route to host|Network is unreachable/i, "The server can't be reached."],
  [/No such file|not found/i, "The folder isn't there."],
  [/Permission denied|Failure/i, 'The server refused. May this user write there, and is there space left?'],
];

/** A key pair for Nexora: the private one, and the line that goes into authorized_keys. */
export async function newSshKey(): Promise<{ privateKey: string; publicKey: string }> {
  return inTemp(async (dir) => {
    const file = path.join(dir, 'key');
    const made = await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'nexora-lab', '-f', file], '', 20_000);
    if (made.code !== 0) throw new Error(`ssh-keygen: ${made.err.trim()}`);
    return { privateKey: await fs.readFile(file, 'utf8'), publicKey: (await fs.readFile(`${file}.pub`, 'utf8')).trim() };
  });
}

/** As `ssh` shows it, to compare with what the server itself says. */
export const fingerprint = (hostKey: string): string => `SHA256:${createHash('sha256').update(Buffer.from(hostKey.split(' ')[1], 'base64')).digest('base64').replace(/=+$/, '')}`;

async function inTemp<T>(use: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexora-ssh-'));
  try {
    return await use(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Connects once and returns the key the server shows, for `hostKey`. */
export async function seeHostKey(c: Pick<z.output<typeof sftpConfig>, 'host' | 'port'>): Promise<string> {
  await allowed(c.host);
  const { out } = await run('ssh-keyscan', ['-T', '10', '-p', String(c.port), '-t', 'ed25519,ecdsa,rsa', c.host], '', 30_000);
  const keys = out.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ').slice(1, 3).join(' '));
  const best = keys.find((k) => k.startsWith('ssh-ed25519 ')) ?? keys.find((k) => k.startsWith('ecdsa-')) ?? keys[0];
  if (!best) throw new Error('No SSH server answers at this address and port.');
  return best;
}

async function allowed(host: string): Promise<void> {
  const found = await dns.lookup(host, { all: true }).catch(() => []);
  if (found.length === 0) throw new Error('There is no machine with this name.');
  for (const { address } of found) {
    const refused = refusal(address);
    if (refused) throw new Error(`${host} ${refused}.`);
  }
}

export function sftp(c: z.output<typeof sftpConfig>, secrets: z.output<typeof sftpSecrets>, name: string): Remote {
  const dir = `${c.folder.replace(/\/+$/, '')}/${name}`;
  const q = (p: string) => `"${p}"`;
  const at = (file: string) => q(`${dir}/${file}`);

  /** A line that begins with `-` may fail. */
  const batch = async (lines: string[], timeout = 60_000): Promise<string> => {
    if (!c.hostKey) throw new Error("The server's key is not known yet.");
    await allowed(c.host);
    return inTemp(async (tmp) => {
      const key = path.join(tmp, 'key');
      const known = path.join(tmp, 'known_hosts');
      await fs.writeFile(key, secrets.privateKey, { mode: 0o600 });
      await fs.writeFile(known, `nexora-storage ${c.hostKey}\n`);
      const options = {
        IdentityFile: key, IdentitiesOnly: 'yes', BatchMode: 'yes', UserKnownHostsFile: known, GlobalKnownHostsFile: '/dev/null',
        HostKeyAlias: 'nexora-storage', StrictHostKeyChecking: 'yes', HostKeyAlgorithms: c.hostKey!.startsWith('ssh-rsa ') ? 'rsa-sha2-512,rsa-sha2-256' : c.hostKey!.split(' ')[0],
        ConnectTimeout: '15', ServerAliveInterval: '15', ServerAliveCountMax: '4',
      };
      const args = ['-F', '/dev/null', '-b', '-', '-P', String(c.port), ...Object.entries(options).flatMap(([k, v]) => ['-o', `${k}=${v}`]), '--', `${c.username}@${c.host.includes(':') ? `[${c.host}]` : c.host}`];
      const { code, out, err } = await run('sftp', args, `${lines.join('\n')}\n`, timeout);
      if (code === 0) return out;
      throw new Error(SAYS.find(([said]) => said.test(err))?.[1] ?? (err.trim().split('\n').pop() || 'The connection broke off.'));
    });
  };

  /** Long enough for 100 KB a second. */
  const timeFor = (size: number) => 120_000 + Math.ceil(size / 100);

  const list = async (): Promise<Item[]> =>
    (await batch([`ls -ln ${q(dir)}`])).split('\n').flatMap((line) => {
      // -rw-------    1 1000     1000        52480 Jan  2 10:00 name
      const m = /^-\S+\s+\S+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line);
      return m ? [{ name: path.posix.basename(m[2]), size: Number(m[1]) }] : [];
    });

  return {
    async prepare() {
      await batch([`ls -ln ${q(c.folder)}`, `-mkdir ${q(dir)}`, `-chmod 700 ${q(dir)}`]);
      await list();
    },
    list,
    async put(file, from) {
      const { size } = await fs.stat(from);
      const part = at(`${file}.part`);
      try {
        await batch([`put ${q(from)} ${part}`, `rename ${part} ${at(file)}`], timeFor(size));
      } catch (err) {
        await batch([`-rm ${part}`]).catch(() => undefined);
        throw err;
      }
    },
    async get(file, to) {
      const size = (await list()).find((i) => i.name === file)?.size ?? 0;
      await batch([`get ${at(file)} ${q(to)}`], timeFor(size));
    },
    remove: async (file) => void (await batch([`-rm ${at(file)}`])),
  };
}
