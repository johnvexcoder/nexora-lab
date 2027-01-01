import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { guardedRequest, whyNot, type Reply, type RequestOptions } from '../../security/outbound';
import { httpUrl, tag, tags } from './parts';
import type { Item, Remote } from './index';

/** Amazon S3 and everything that speaks its language. Requests are signed with Signature Version 4. */

export const s3Config = z
  .object({
    endpoint: httpUrl,
    region: z.string().trim().regex(/^[a-z0-9-]{1,40}$/, 'looks like us-east-1, or auto').default('auto'),
    bucket: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/, 'is not the name of a bucket'),
    folder: z
      .string()
      .trim()
      .regex(/^[\w./-]{0,200}$/, 'can hold letters, digits, and . _ - /')
      .transform((v) => v.split('/').filter(Boolean).join('/'))
      .default(''),
    accessKeyId: z.string().trim().min(1, 'is missing').max(200),
  })
  .strict();
export const s3Secrets = z.object({ secretAccessKey: z.string().trim().min(1, 'is missing').max(500) }).strict();

const MOST = 5 * 1024 ** 3;
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const NOTHING = sha('');
/** Everything but what RFC 3986 leaves alone. */
const encode = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers that prove who is asking. `url` has to be encoded as S3 does it. */
export function sign(o: { method: string; url: URL; region: string; accessKeyId: string; secretAccessKey: string; bodyHash: string; at: Date; headers?: Record<string, string> }): Record<string, string> {
  const time = o.at.toISOString().replace(/[-:]|\.\d+/g, '');
  const scope = `${time.slice(0, 8)}/${o.region}/s3/aws4_request`;
  const headers: Record<string, string> = { ...o.headers, host: o.url.host, 'x-amz-content-sha256': o.bodyHash, 'x-amz-date': time };
  const names = Object.keys(headers).sort();
  const query = o.url.search.slice(1).split('&').sort().join('&');
  const request = [o.method, o.url.pathname, query, ...names.map((n) => `${n}:${headers[n].trim()}`), '', names.join(';'), o.bodyHash].join('\n');
  const key = [time.slice(0, 8), o.region, 's3', 'aws4_request'].reduce<string | Buffer>((k, part) => createHmac('sha256', k).update(part).digest(), `AWS4${o.secretAccessKey}`);
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', time, scope, sha(request)].join('\n')).digest('hex');
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

const SAYS: Record<string, string> = {
  NoSuchBucket: 'There is no bucket with this name.',
  AccessDenied: 'This key may not do that with this bucket.',
  InvalidAccessKeyId: "The service doesn't know this access key.",
  SignatureDoesNotMatch: 'The secret key is not the right one for this access key.',
  RequestTimeTooSkewed: "The clock of Nexora's machine is wrong.",
};

export function s3(c: z.output<typeof s3Config>, secrets: z.output<typeof s3Secrets>, name: string): Remote {
  const base = new URL(c.endpoint);
  const prefix = [c.folder, name].filter(Boolean).join('/');

  async function ask(method: string, key: string, query: Record<string, string>, o: RequestOptions & { bodyHash?: string } = {}): Promise<Reply> {
    const url = new URL(base);
    url.pathname = [...base.pathname.split('/').filter(Boolean), c.bucket, ...key.split('/')].map((p) => `/${encode(p)}`).join('').replace(/\/$/, '') || '/';
    url.search = Object.entries(query).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');
    const headers = sign({ method, url, region: c.region, accessKeyId: c.accessKeyId, secretAccessKey: secrets.secretAccessKey, bodyHash: o.bodyHash ?? NOTHING, at: new Date() });
    let reply: Reply;
    try {
      reply = await guardedRequest(url, { ...o, method, headers });
    } catch (err) {
      throw new Error(whyNot(err, url.host), { cause: err });
    }
    if (reply.status < 300) return reply;
    const text = reply.body.toString();
    const code = tag(text, 'Code') ?? '';
    throw Object.assign(new Error(SAYS[code] ?? `${url.host} answered ${reply.status}${code && ` (${code})`}${tag(text, 'Message') ? `: ${tag(text, 'Message')}` : '.'}`), { status: reply.status });
  }

  const list = async (): Promise<Item[]> => {
    const items: Item[] = [];
    for (let token: string | undefined; ; ) {
      const text = (await ask('GET', '', { 'list-type': '2', prefix: `${prefix}/`, ...(token && { 'continuation-token': token }) }, { maxBytes: 8 * 1024 * 1024 })).body.toString();
      for (const entry of tags(text, 'Contents')) items.push({ name: (tag(entry, 'Key') ?? '').slice(prefix.length + 1), size: Number(tag(entry, 'Size')) });
      token = tag(text, 'IsTruncated') === 'true' ? tag(text, 'NextContinuationToken') : undefined;
      if (!token) return items;
    }
  };

  return {
    // There are no folders. Asking is how to find out about a wrong key.
    prepare: async () => void (await list()),
    list,
    async put(file, from) {
      const { size } = await stat(from);
      if (size > MOST) throw new Error('This copy is larger than the 5 GB that fit into one upload.');
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(from)) hash.update(chunk as Buffer);
      // The service compares the hash with what has arrived
      await ask('PUT', `${prefix}/${file}`, {}, { upload: { file: from, size }, bodyHash: hash.digest('hex') });
    },
    get: async (file, to) => void (await ask('GET', `${prefix}/${file}`, {}, { download: to })),
    remove: async (file) => void (await ask('DELETE', `${prefix}/${file}`, {})),
  };
}
