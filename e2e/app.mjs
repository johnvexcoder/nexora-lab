// The built app, as people run it: the backend, with demo data unless told
// otherwise, and the web interface behind the security headers of the real web
// server.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { preview } from 'vite';

const root = path.resolve(import.meta.dirname, '..');

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** What nginx sends with every page, so that the tests notice what it would block. */
function headers() {
  const found = readFileSync(path.join(root, 'frontend/nginx.conf'), 'utf8').matchAll(/^ {4}add_header (\S+) "([^"]+)" always;/gm);
  return Object.fromEntries([...found].map(([, name, value]) => [name, value]));
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(1));

export async function startApp({ hosts, demo = true } = {}) {
  const data = mkdtempSync(path.join(tmpdir(), 'nexora-e2e-'));
  const [api, web] = [await freePort(), await freePort()];
  const url = `http://localhost:${web}`;
  const env = { PATH: process.env.PATH, HOME: data, NODE_ENV: 'production', PORT: String(api), HOST: '127.0.0.1', DATA_DIR: data, MOCK_MODE: String(demo), DEPLOYMENT_PROFILE: 'development', CORS_ORIGIN: url, AGENT_TLS_ENABLED: 'false', ADMIN_INITIAL_PASSWORD: 'End2End-Only-For-Tests!', ...(hosts && { DEMO_HOSTS: String(hosts), HISTORY_ROLLUP_DAYS: '2' }) };
  let log = '';
  let backend;
  const start = () => {
    backend = spawn(process.execPath, ['dist/index.js'], { cwd: path.join(root, 'backend'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [backend.stdout, backend.stderr]) stream.on('data', (chunk) => (log = (log + chunk).slice(-20_000)));
    // Nexora stops by itself to start anew, and counts on Docker for that
    backend.once('exit', (code) => code === 0 && start());
  };
  start();
  // Also when a run is cut off
  const clean = () => {
    backend.removeAllListeners('exit');
    backend.kill();
    rmSync(data, { recursive: true, force: true });
  };
  process.once('exit', clean);

  for (let tries = 0; ; tries++) {
    const up = await fetch(`http://127.0.0.1:${api}/api/health`).then((r) => r.ok, () => false);
    if (up) break;
    if (tries > 400 || backend.exitCode !== null) {
      clean();
      throw new Error(`The backend did not start:\n${log}`);
    }
    await sleep(100);
  }
  const target = `http://127.0.0.1:${api}`;
  const site = await preview({ root: path.join(root, 'frontend'), logLevel: 'silent', preview: { port: web, strictPort: true, host: 'localhost', headers: headers(), proxy: { '/api': target, '/ws': { target, ws: true } } } });

  return {
    url,
    data,
    user: 'admin',
    password: env.ADMIN_INITIAL_PASSWORD,
    log: () => log,
    async stop() {
      await site.close();
      backend.removeAllListeners('exit');
      backend.kill();
      await new Promise((resolve) => (backend.exitCode === null ? backend.once('exit', resolve) : resolve()));
      clean();
      process.off('exit', clean);
    },
  };
}
