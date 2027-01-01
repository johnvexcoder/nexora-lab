import dns from 'node:dns';
import { createReadStream, createWriteStream } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline } from 'node:stream/promises';
import { config } from '../config';

/**
 * Where Nexora may connect to when the address was typed into the dashboard.
 * The local network is open, because that is where a homelab's services are.
 * What stays closed are places a person has no reason to name, but where a
 * request from this machine is trusted more than one from outside.
 */

/** Link-local, which holds the metadata service of cloud machines, and "any address". */
const never = new net.BlockList();
never.addSubnet('169.254.0.0', 16, 'ipv4');
never.addSubnet('0.0.0.0', 8, 'ipv4');
never.addSubnet('fe80::', 10, 'ipv6');
never.addAddress('::', 'ipv6');
never.addAddress('fd00:ec2::254', 'ipv6');

/** Nexora itself, and whatever listens only for programs next to it. */
const loopback = new net.BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

/** What is not on the internet. For addresses that can only be there, such as those of push services. */
const inside = new net.BlockList();
for (const [net4, bits] of [['10.0.0.0', 8], ['100.64.0.0', 10], ['172.16.0.0', 12], ['192.168.0.0', 16], ['192.0.0.0', 24], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) inside.addSubnet(net4, bits, 'ipv4');
for (const [net6, bits] of [['fc00::', 7], ['ff00::', 8]] as const) inside.addSubnet(net6, bits, 'ipv6');

/** Why an IP address is off limits, or null when it is fine. IPv4 inside IPv6 counts as IPv4. */
export function refusal(address: string, publicOnly = false): string | null {
  const family = net.isIP(address) === 6 ? 'ipv6' : 'ipv4';
  if (publicOnly && (inside.check(address, family) || loopback.check(address, family))) return `points at ${address}, which is not on the internet`;
  if (never.check(address, family)) return `points at ${address}, where Nexora does not send anything`;
  if (config.deploymentProfile !== 'development' && loopback.check(address, family)) {
    return `points at Nexora's own machine or container (${address}); use the address the service has in your network`;
  }
  return null;
}

export class RefusedAddressError extends Error {}

/** Throws when a URL names a refused IP address directly. Node looks up only names, so `guardedLookup` never sees these. */
export function checkUrlAddress(url: URL, publicOnly = false): void {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const refused = net.isIP(host) ? refusal(host, publicOnly) : null;
  if (refused) throw new RefusedAddressError(refused);
}

/**
 * A `lookup` for http.request. The addresses it checks are the ones the
 * connection then uses, so a name cannot change its answer in between.
 */
const lookup = (publicOnly: boolean): net.LookupFunction => (hostname, options, callback) => {
  dns.lookup(hostname, options, (err: NodeJS.ErrnoException | null, found: string | dns.LookupAddress[], family?: number) => {
    if (!err) {
      for (const address of typeof found === 'string' ? [found] : found.map((a) => a.address)) {
        const refused = refusal(address, publicOnly);
        if (refused) return callback(new RefusedAddressError(refused), found, family);
      }
    }
    callback(err, found, family);
  });
};
export const guardedLookup = lookup(false);
const publicLookup = lookup(true);

export interface Reply {
  status: number;
  headers?: http.IncomingHttpHeaders;
  body: Buffer;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer;
  /** Sent instead of `body`. */
  upload?: { file: string; size: number };
  /** Where the answer goes if it is a good one. */
  download?: string;
  /** For the whole request or, with a file, for as long as nothing moves. */
  timeoutMs?: number;
  maxBytes?: number;
  publicOnly?: boolean;
}

/**
 * One request to such an address. Redirects are answers like any other, not
 * followed: they would lead to an address nobody has entered.
 */
export function guardedRequest(url: URL, o: RequestOptions = {}): Promise<Reply> {
  const { upload, download, body, headers = {}, publicOnly = false, maxBytes = 1024 * 1024 } = o;
  const { method = body ? 'POST' : 'GET', timeoutMs = upload || download ? 60_000 : 10_000 } = o;
  const length = upload?.size ?? body?.length;
  return new Promise((resolve, reject) => {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http and https addresses work');
    checkUrlAddress(url, publicOnly);
    let answered = false;
    const req = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method,
        lookup: publicOnly ? publicLookup : guardedLookup,
        ...(!upload && !download && { signal: AbortSignal.timeout(timeoutMs) }),
        headers: { 'user-agent': 'nexora-lab', ...headers, ...(length !== undefined && { 'content-length': String(length) }) },
      },
      (res) => {
        answered = true;
        const status = res.statusCode ?? 0;
        const done = (received: Buffer) => resolve({ status, headers: res.headers, body: received });
        if (download && status === 200) return void pipeline(res, createWriteStream(download, { mode: 0o600 })).then(() => done(Buffer.alloc(0)), reject);
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) return void req.destroy(new Error(`${url.host} answers with far too much`));
          chunks.push(c);
        });
        res.on('end', () => done(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (upload || download) req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('no answer in time'), { name: 'TimeoutError' })));
    if (!upload) return void req.end(body);
    // An answer may come before all is sent, such as a refusal. Then the rest is of no interest.
    pipeline(createReadStream(upload.file), req).catch((err) => (answered ? undefined : reject(err)));
  });
}

/** Node has a dozen names for a certificate it doesn't trust. */
export const distrusted = (err: unknown): boolean => /CERT|SIGNED|SIGNATURE/.test((err as NodeJS.ErrnoException).code ?? '');

/** Why a request did not work, for people. */
export function whyNot(err: unknown, host: string): string {
  const e = err as NodeJS.ErrnoException;
  if (e instanceof RefusedAddressError) return `${host} ${e.message}.`;
  if (distrusted(e)) return `The certificate of ${host} is not trusted (${e.code}). With a certificate authority of your own, start Nexora with NODE_EXTRA_CA_CERTS.`;
  return `${host} can't be reached (${e.name === 'TimeoutError' || e.name === 'AbortError' ? 'no answer in time' : (e.code ?? e.message)}).`;
}
