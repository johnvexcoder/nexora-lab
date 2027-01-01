import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { guardedRequest, whyNot, type Reply, type RequestOptions } from '../../security/outbound';
import { httpUrl, tag, tags } from './parts';
import type { Remote } from './index';

/** WebDAV, which most NAS systems and Nextcloud offer. */

export const webdavConfig = z.object({ url: httpUrl, username: z.string().trim().min(1, 'is missing').max(200) }).strict();
export const webdavSecrets = z.object({ password: z.string().min(1, 'is missing').max(500) }).strict();

const SAYS: Record<number, string> = {
  401: 'The user name or password is wrong.',
  403: 'This user may not do that here.',
  404: "The folder isn't there.",
  405: 'This address is not a WebDAV folder.',
  409: "The folder above it isn't there.",
  413: 'The copy is too large for this server.',
  423: 'The file is locked.',
  507: 'There is no space left.',
};

const PROPFIND = Buffer.from('<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getcontentlength/><d:resourcetype/></d:prop></d:propfind>');

export function webdav(c: z.output<typeof webdavConfig>, secrets: z.output<typeof webdavSecrets>, name: string): Remote {
  const dir = new URL(`${c.url.replace(/\/+$/, '')}/${name}/`);
  const at = (file: string) => new URL(encodeURIComponent(file), dir);
  const authorization = `Basic ${Buffer.from(`${c.username}:${secrets.password}`).toString('base64')}`;

  async function ask(method: string, url: URL, o: RequestOptions = {}, fine: number[] = []): Promise<Reply> {
    let reply: Reply;
    try {
      reply = await guardedRequest(url, { ...o, method, headers: { ...o.headers, authorization } });
    } catch (err) {
      throw new Error(whyNot(err, url.host), { cause: err });
    }
    if (reply.status < 300 || fine.includes(reply.status)) return reply;
    throw new Error(SAYS[reply.status] ?? `${url.host} answered ${reply.status}${reply.status < 400 ? ', which leads somewhere else. Enter the address it leads to' : ''}.`);
  }

  const list = async () => {
    const reply = await ask('PROPFIND', dir, { body: PROPFIND, headers: { depth: '1', 'content-type': 'application/xml' }, maxBytes: 16 * 1024 * 1024 });
    if (reply.status !== 207) throw new Error(SAYS[405]);
    return tags(reply.body.toString(), 'response').flatMap((entry) => {
      const file = decodeURIComponent((tag(entry, 'href') ?? '').split('/').pop()!);
      return file === '' ? [] : [{ name: file, size: Number(tag(entry, 'getcontentlength') ?? 0) }];
    });
  };

  return {
    async prepare() {
      // 405: it is there already
      await ask('MKCOL', dir, {}, [405]);
      await list();
    },
    list,
    async put(file, from) {
      const { size } = await stat(from);
      const part = at(`${file}.part`);
      try {
        await ask('PUT', part, { upload: { file: from, size } });
        const arrived = Number((await ask('HEAD', part)).headers?.['content-length']);
        if (arrived !== size) throw new Error(`Only ${arrived || 0} of ${size} bytes have arrived.`);
        await ask('MOVE', part, { headers: { destination: at(file).href, overwrite: 'T' } });
      } catch (err) {
        await ask('DELETE', part, {}, [404]).catch(() => undefined);
        throw err;
      }
    },
    get: async (file, to) => void (await ask('GET', at(file), { download: to })),
    remove: async (file) => void (await ask('DELETE', at(file), {}, [404])),
  };
}
