import './tempData';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { tryOut } from '../copies/engine';
import { checkConfig, openRemote, type Remote } from '../copies/remotes';
import { sign } from '../copies/remotes/s3';
import { fingerprint, newSshKey, seeHostKey } from '../copies/remotes/sftp';
import { config } from '../config';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-storages-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const servers: http.Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function serve(answer: (req: http.IncomingMessage, url: URL, body: Buffer) => { status: number; body?: string | Buffer; headers?: Record<string, string> }): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const a = answer(req, new URL(req.url!, 'http://x'), Buffer.concat(chunks));
      res.writeHead(a.status, a.headers).end(req.method === 'HEAD' ? undefined : a.body);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** What every kind has to do, with files large enough to come in pieces. */
async function works(remote: Remote): Promise<void> {
  await tryOut(remote);
  const [one, two, back] = ['one', 'two', 'back'].map((n) => path.join(root, `${n}-${randomBytes(4).toString('hex')}`));
  fs.writeFileSync(one, randomBytes(3_000_000));
  fs.writeFileSync(two, randomBytes(10));
  await remote.put('20270102T030405Z-full-0123456789abcdef.nxcopy', one);
  await remote.put('recovery.json', one);
  await remote.put('recovery.json', two);
  assert.deepEqual((await remote.list()).sort((a, b) => a.name.localeCompare(b.name)), [{ name: '20270102T030405Z-full-0123456789abcdef.nxcopy', size: 3_000_000 }, { name: 'recovery.json', size: 10 }]);
  await remote.get('20270102T030405Z-full-0123456789abcdef.nxcopy', back);
  assert.ok(fs.readFileSync(back).equals(fs.readFileSync(one)));
  await remote.remove('recovery.json');
  assert.equal((await remote.list()).length, 1);
  await assert.rejects(remote.get('recovery.json', back));
}

describe('a folder', () => {
  it('works', async () => {
    const dir = path.join(root, 'folder');
    fs.mkdirSync(dir);
    await works(openRemote('folder', { path: dir }, {}, 'lab'));
  });
  it('says what is wrong in words', async () => {
    const dir = path.join(root, 'locked');
    fs.mkdirSync(dir, { mode: 0o500 });
    await assert.rejects(openRemote('folder', { path: dir }, {}, 'lab').prepare(), /runs as user \d+\./);
  });
});

describe('S3', () => {
  const at = new Date('2013-05-24T00:00:00Z');
  const keys = { region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
  const signature = (o: Pick<Parameters<typeof sign>[0], 'method' | 'url' | 'bodyHash' | 'headers'>) => /Signature=(\w+)/.exec(sign({ ...keys, at, ...o }).authorization)![1];

  it('signs like the examples in the documentation of AWS', () => {
    const host = 'https://examplebucket.s3.amazonaws.com';
    assert.equal(signature({ method: 'GET', url: new URL(`${host}/test.txt`), bodyHash: sha(''), headers: { range: 'bytes=0-9' } }), 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    assert.equal(signature({ method: 'GET', url: new URL(`${host}/?max-keys=2&prefix=J`), bodyHash: sha('') }), '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
    assert.equal(
      signature({ method: 'PUT', url: new URL(`${host}/test%24file.text`), bodyHash: sha('Welcome to Amazon S3.'), headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' } }),
      '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });

  /** Checks what a real one checks, and hands out lists in pieces of two. */
  async function bucket() {
    const files = new Map<string, Buffer>();
    const esc = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    const error = (status: number, code: string) => ({ status, body: `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code} happened</Message></Error>` });
    const endpoint = await serve((req, url, body) => {
      const h = req.headers as Record<string, string>;
      const stamp = h['x-amz-date'];
      if (!h.authorization?.includes(`Credential=${keys.accessKeyId}/`)) return error(403, 'InvalidAccessKeyId');
      const when = new Date(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
      const right = sign({ ...keys, method: req.method!, url: new URL(req.url!, `http://${h.host}`), bodyHash: h['x-amz-content-sha256'], at: when });
      if (right.authorization !== h.authorization) return error(403, 'SignatureDoesNotMatch');
      if (h['x-amz-content-sha256'] !== sha(body)) return error(400, 'XAmzContentSHA256Mismatch');
      const [, name, ...rest] = decodeURIComponent(url.pathname).split('/');
      if (name !== 'my-bucket') return error(404, 'NoSuchBucket');
      const key = rest.join('/');
      if (req.method === 'PUT') files.set(key, body);
      if (req.method === 'DELETE') files.delete(key);
      if (req.method !== 'GET') return { status: req.method === 'PUT' ? 200 : 204 };
      if (key) return files.has(key) ? { status: 200, body: files.get(key)! } : error(404, 'NoSuchKey');
      assert.equal(url.searchParams.get('list-type'), '2');
      const all = [...files.keys()].filter((k) => k.startsWith(url.searchParams.get('prefix')!)).sort();
      const from = Number(url.searchParams.get('continuation-token')?.split('=')[1] ?? 0);
      const more = from + 2 < all.length;
      return { status: 200, body: `<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${all.slice(from, from + 2).map((k) => `<Contents><Key>${esc(k)}</Key><Size>${files.get(k)!.length}</Size></Contents>`).join('')}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>a+b/=${from + 2}</NextContinuationToken>` : ''}</ListBucketResult>` };
    });
    return { endpoint, files };
  }
  const given = (endpoint: string, over: object = {}) => ({ endpoint, region: 'us-east-1', bucket: 'my-bucket', accessKeyId: keys.accessKeyId, ...over });
  const secret = { secretAccessKey: keys.secretAccessKey };

  it('works, in a folder with an unusual name too', async () => {
    const { endpoint, files } = await bucket();
    files.set('other/nexora-lab/x', Buffer.from('not ours'));
    await works(openRemote('s3', given(endpoint), secret, 'lab'));
    await works(openRemote('s3', given(endpoint, { folder: '/home.lab_1//copies/' }), secret, 'lab'));
    assert.ok(files.has('home.lab_1/copies/nexora-lab/20270102T030405Z-full-0123456789abcdef.nxcopy'));
  });

  it('reads long lists to the end', async () => {
    const { endpoint, files } = await bucket();
    for (let i = 0; i < 7; i++) files.set(`nexora-lab/f${i}`, Buffer.alloc(i));
    assert.equal((await openRemote('s3', given(endpoint), secret, 'lab').list()).length, 7);
  });

  it('says what is wrong in words', async () => {
    const { endpoint } = await bucket();
    await assert.rejects(openRemote('s3', given(endpoint), { secretAccessKey: 'wrong' }, 'lab').prepare(), /secret key is not the right one/);
    await assert.rejects(openRemote('s3', given(endpoint, { bucket: 'another' }), secret, 'lab').prepare(), /no bucket with this name/);
    await assert.rejects(openRemote('s3', given(endpoint, { accessKeyId: 'X' }), secret, 'lab').prepare(), /doesn't know this access key/);
    await assert.rejects(openRemote('s3', given('http://127.0.0.1:9'), secret, 'lab').prepare(), /can't be reached/);
    await assert.rejects(openRemote('s3', given('http://169.254.169.254'), secret, 'lab').prepare(), /does not send anything/);
  });
});

describe('WebDAV', () => {
  async function share(o: { full?: boolean } = {}) {
    const files = new Map<string, Buffer>();
    const folders = new Set(['/dav/']);
    const url = await serve((req, { pathname }, body) => {
      if (req.headers.authorization !== `Basic ${Buffer.from('nexora:pass:word').toString('base64')}`) return { status: 401 };
      const parent = pathname.replace(/[^/]+\/?$/, '');
      switch (req.method) {
        case 'MKCOL':
          if (folders.has(pathname)) return { status: 405 };
          if (!folders.has(parent)) return { status: 409 };
          folders.add(pathname);
          return { status: 201 };
        case 'PROPFIND': {
          if (!folders.has(pathname)) return { status: 404 };
          assert.equal(req.headers.depth, '1');
          const entry = (href: string, size?: number) => `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${size === undefined ? '<D:resourcetype><D:collection/></D:resourcetype>' : `<D:getcontentlength>${size}</D:getcontentlength><D:resourcetype/>`}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
          return { status: 207, body: `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${entry(pathname)}${[...files].filter(([k]) => k.startsWith(pathname)).map(([k, v]) => entry(k, v.length)).join('')}</D:multistatus>` };
        }
        case 'PUT':
          if (!folders.has(parent)) return { status: 409 };
          files.set(pathname, o.full ? body.subarray(0, 100) : body);
          return { status: 201 };
        case 'MOVE': {
          files.set(new URL(req.headers.destination as string).pathname, files.get(pathname)!);
          files.delete(pathname);
          return { status: 201 };
        }
        case 'DELETE':
          return { status: files.delete(pathname) ? 204 : 404 };
        default:
          return files.has(pathname) ? { status: 200, body: files.get(pathname)!, headers: { 'content-length': String(files.get(pathname)!.length) } } : { status: 404 };
      }
    });
    return { url, files };
  }
  const login = { password: 'pass:word' };

  it('works', async () => {
    const { url } = await share();
    await works(openRemote('webdav', { url: `${url}/dav/`, username: 'nexora' }, login, 'lab'));
  });
  it('says what is wrong in words, and leaves no half of a file behind', async () => {
    const { url, files } = await share({ full: true });
    const open = (over: object, secrets = login) => openRemote('webdav', { url: `${url}/dav`, username: 'nexora', ...over }, secrets, 'lab');
    await assert.rejects(open({}, { password: 'x' }).prepare(), /user name or password is wrong/);
    await assert.rejects(open({ url: `${url}/nope` }).prepare(), /folder above it isn't there/);
    await open({}).prepare();
    const file = path.join(root, 'large');
    fs.writeFileSync(file, randomBytes(5_000));
    await assert.rejects(open({}).put('x', file), /Only 100 of 5000 bytes/);
    assert.equal(files.size, 0);
  });
});

const sshd = ['/usr/sbin/sshd', '/usr/bin/sshd'].find((f) => fs.existsSync(f));
describe('SFTP, with a real OpenSSH server', { skip: !sshd || spawnSync('sftp', ['-V']).error !== undefined ? 'OpenSSH is not installed' : false }, () => {
  const dir = path.join(root, 'ssh');
  const home = path.join(root, 'a folder');
  let daemon: ChildProcess;
  let port = 0;
  let key: { privateKey: string; publicKey: string };
  const username = os.userInfo().username;

  const start = async (hostKey: string) => {
    const conf = path.join(dir, 'sshd_config');
    fs.writeFileSync(conf, [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${hostKey}`, `AuthorizedKeysFile ${dir}/authorized_keys`, 'PasswordAuthentication no', 'StrictModes no', 'UsePAM no', `PidFile ${dir}/pid`, 'Subsystem sftp internal-sftp', ''].join('\n'));
    daemon = spawn(sshd!, ['-D', '-e', '-f', conf], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      const open = await new Promise<boolean>((resolve) => {
        const s = net.connect(port, '127.0.0.1', () => (s.destroy(), resolve(true)));
        s.on('error', () => resolve(false));
      });
      if (open) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('sshd did not start');
  };
  const stop = () => new Promise((r) => (daemon.once('exit', r), daemon.kill()));

  before(async () => {
    fs.mkdirSync(dir);
    fs.mkdirSync(home);
    for (const name of ['host', 'other']) spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, name)]);
    key = await newSshKey();
    fs.writeFileSync(path.join(dir, 'authorized_keys'), `${key.publicKey}\n`);
    port = await new Promise<number>((r) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const { port: p } = s.address() as AddressInfo;
        s.close(() => r(p));
      });
    });
    await start(path.join(dir, 'host'));
  });
  after(stop);
  const open = (over: object = {}, privateKey = key.privateKey) => openRemote('sftp', { host: '127.0.0.1', port, username, folder: home, hostKey, ...over }, { privateKey }, 'lab');
  let hostKey = '';

  it('works, with a space in the path', async () => {
    hostKey = await seeHostKey({ host: '127.0.0.1', port });
    const shown = spawnSync('ssh-keygen', ['-lf', path.join(dir, 'host.pub')], { encoding: 'utf8' }).stdout;
    assert.ok(shown.includes(fingerprint(hostKey)), `${shown} / ${fingerprint(hostKey)}`);
    await works(open());
    assert.equal(fs.statSync(path.join(home, 'nexora-lab')).mode & 0o777, 0o700);
  });

  it('says what is wrong in words', async () => {
    await assert.rejects(open({ folder: `${home}/nope` }).prepare(), /folder isn't there/);
    await assert.rejects(open({}, (await newSshKey()).privateKey).prepare(), /doesn't accept Nexora's key/);
    await assert.rejects(open({ port: 9 }).prepare(), /Nothing answers/);
    await assert.rejects(open({ host: 'nothing.invalid' }).prepare(), /no machine with this name/);
  });

  it('sends nothing to a server that shows another key', async () => {
    await stop();
    await start(path.join(dir, 'other'));
    await assert.rejects(open().list(), /shows another key than before/);
  });
});

describe('what can be entered', () => {
  const problems = (kind: Parameters<typeof checkConfig>[0], config: object, secrets: object = {}) => checkConfig(kind, { config, secrets }).problems.join();
  it('nothing that would mean something else to a program', () => {
    const ssh = { host: 'nas', username: 'me', folder: '/copies' };
    assert.equal(problems('sftp', ssh, { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nx\n-----END OPENSSH PRIVATE KEY-----\n' }), '');
    for (const over of [{ host: '-oProxyCommand=x' }, { host: 'a b' }, { username: '-x' }, { username: 'a b' }, { folder: 'x"\nrm y' }, { folder: 'a\nb' }, { folder: 'a*' }, { port: 0 }, { extra: 1 }]) assert.notEqual(problems('sftp', { ...ssh, ...over }), '', JSON.stringify(over));
    assert.match(problems('folder', { path: 'relative' }), /must begin with/);
    assert.match(problems('folder', { path: `${config.dataDir}/../${path.basename(config.dataDir)}/copies` }), /wouldn't survive/);
    assert.match(problems('s3', { endpoint: 'ftp://x', bucket: 'b/../c', accessKeyId: 'a' }, { secretAccessKey: '' }), /endpoint.*bucket.*secretAccessKey/);
    assert.match(problems('webdav', { url: 'https://me:secret@nas/', username: 'x' }, { password: 'y' }), /full address/);
  });
});
