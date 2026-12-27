import { config } from '../config';
import { logDb } from '../logs/db';
import { insertLines, noteHost, type NewStream } from '../logs/store';
import { broadcastLines } from '../logs/tail';
import { MOCK_SERVER_CONTAINERS, SERVER_SPECS } from '../mock-data/servers';
import type { MetricSnapshot } from '../types';

/**
 * Demo logs: a day of believable lines for the simulated fleet, then a live
 * trickle. Every line is flagged simulated and removed when a demo goes live.
 *
 * Every five hours the database on docker03 restarts, and what depends on it
 * complains for a few minutes, so there is always something to find.
 */

const [ERR, WARN, NOTICE, INFO, DEBUG] = [3, 4, 5, 6, 7];
const SEED_MS = 24 * 3_600_000;
const INCIDENT_EVERY_MS = 5 * 3_600_000;
const INCIDENT_MS = 4 * 60_000;

/** When the database was down during the seeded day, newest first. */
export function demoDatabaseOutages(now: number): number[] {
  const last = Math.floor(now / INCIDENT_EVERY_MS) * INCIDENT_EVERY_MS;
  return Array.from({ length: SEED_MS / INCIDENT_EVERY_MS }, (_, i) => last - i * INCIDENT_EVERY_MS).filter((t) => t > now - SEED_MS && t + 10 * 60_000 < now);
}

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];
const int = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1));
const lan = () => `192.168.1.${int(20, 240)}`;
/** Addresses reserved for documentation, so the demo names nobody. */
const wan = () => `${pick(['203.0.113', '198.51.100'])}.${int(2, 250)}`;
const hex = (n: number) => Array.from({ length: n }, () => int(0, 15).toString(16)).join('');
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (ts: number) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const day = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

type Template = [weight: number, level: number, text: (ts: number) => string];

interface Source {
  host: string;
  stream: NewStream;
  /** Average seconds between lines. */
  every: number;
  lines: Template[];
  /** What it logs while the database is down. */
  incident?: { every: number; lines: Template[] };
}

function unit(host: string, name: string, every: number, lines: Template[], incident?: Source['incident']): Source {
  return { host, stream: { source: 'journal', unit: name, container: '', image: '', project: '', service: '' }, every, lines, incident };
}

function container(host: string, name: string, every: number, lines: Template[], incident?: Source['incident']): Source {
  const image = MOCK_SERVER_CONTAINERS[host].find((c) => c.name === name)!.image;
  const project = { docker01: 'monitoring', docker02: 'media', docker03: 'apps' }[host] ?? '';
  return { host, stream: { source: 'container', unit: '', container: name, image, project, service: name }, every, lines, incident };
}

const sshd: Template[] = [
  [5, INFO, () => `Accepted publickey for lab from ${lan()} port ${int(40_000, 60_000)} ssh2: ED25519 SHA256:${hex(24)}`],
  [4, INFO, () => `Connection closed by ${lan()} port ${int(40_000, 60_000)}`],
  [2, INFO, () => `Failed password for invalid user ${pick(['admin', 'test', 'oracle', 'ubuntu'])} from ${wan()} port ${int(40_000, 60_000)} ssh2`],
  [1, ERR, () => `error: maximum authentication attempts exceeded for root from ${wan()} port ${int(40_000, 60_000)} ssh2 [preauth]`],
];
const systemd: Template[] = [
  [4, INFO, () => `Started ${pick(['logrotate.service - Rotate log files', 'apt-daily.service - Daily apt download activities', 'fstrim.service - Discard unused blocks', 'man-db.service - Daily man-db regeneration'])}.`],
  [4, INFO, () => `${pick(['logrotate', 'apt-daily', 'fstrim', 'systemd-tmpfiles-clean'])}.service: Deactivated successfully.`],
  [1, WARN, () => `${pick(['snapd', 'smartmontools', 'networkd-dispatcher'])}.service: Consumed ${int(2, 40)}.${int(100, 999)}s CPU time.`],
];
const dockerd: Template[] = [
  [6, INFO, () => `level=info msg="Container ${hex(12)} health status changed" status=healthy`],
  [2, WARN, () => `level=warning msg="error locating sandbox id ${hex(12)}: sandbox not found"`],
  [1, INFO, () => `level=info msg="Pruned unused images" reclaimed=${int(80, 900)}MB`],
];
const kernel: Template[] = [
  [4, INFO, () => `br-${hex(12)}: port ${int(1, 6)}(veth${hex(7)}) entered forwarding state`],
  [2, WARN, () => `nfs: server nas01 not responding, still trying`],
  [2, NOTICE, () => 'nfs: server nas01 OK'],
];
const status = () => pick([200, 200, 200, 200, 200, 200, 204, 301, 304, 404]);

const SOURCES: Source[] = [
  unit('pve0', 'pvedaemon', 70, [
    [6, INFO, () => `<lab@pam> starting task UPID:pve0:${hex(8).toUpperCase()}:vncproxy:${pick([100, 101, 103])}:lab@pam:`],
    [6, INFO, () => `<lab@pam> end task UPID:pve0:${hex(8).toUpperCase()}:vncproxy:${pick([100, 101, 103])}:lab@pam: OK`],
    [1, WARN, () => `authentication failure; rhost=${lan()} user=root@pam msg=Authentication failure`],
  ]),
  unit('pve0', 'pvestatd', 160, [[5, INFO, () => `status update time (${int(5, 9)}.${int(100, 999)} seconds)`], [1, ERR, () => `storage 'nas01-backup' is not online`]]),
  unit('pve0', 'corosync', 220, [[6, INFO, () => '[KNET  ] pmtud: Global data MTU changed to: 1397'], [1, WARN, () => `[KNET  ] link: host: ${int(2, 3)} link: 0 is down`]]),
  unit('pve1', 'pvedaemon', 130, [[5, INFO, () => `<lab@pam> successful auth for user 'lab@pam'`]]),
  unit('pve1', 'sshd', 240, sshd),
  unit('pve2', 'pvescheduler', 260, [[5, INFO, () => `starting new backup job: vzdump ${int(100, 112)} --storage backup01 --mode snapshot`], [5, INFO, () => `INFO: Finished Backup of VM ${int(100, 112)} (00:0${int(1, 9)}:${pad(int(0, 59))})`]]),
  unit('pve2', 'smartd', 420, [[5, INFO, () => `Device: /dev/sd${pick(['a', 'b', 'c'])} [SAT], SMART Usage Attribute: 194 Temperature_Celsius changed from ${int(58, 64)} to ${int(58, 64)}`], [1, WARN, () => 'Device: /dev/sdc [SAT], 1 Currently unreadable (pending) sectors']]),

  unit('docker01', 'docker', 150, dockerd),
  unit('docker01', 'sshd', 300, sshd),
  container('docker01', 'nexora-frontend', 14, [[1, INFO, (ts) => `${lan()} - - [${clock(ts)}] "GET ${pick(['/', '/assets/index.js', '/fleet', '/api/servers', '/api/stats'])} HTTP/1.1" ${status()} ${int(300, 48_000)}`]]),
  container('docker01', 'nexora-backend', 20, [
    [8, INFO, () => `{"level":"info","service":"nexora-backend","method":"GET","path":"${pick(['/api/servers', '/api/stats', '/api/metrics/query'])}","status":200,"durationMs":${int(1, 40)}}`],
    [1, WARN, () => `[proxmox] poll took ${int(2_100, 4_800)}ms, longer than the telemetry interval`],
  ]),
  container('docker01', 'prometheus', 60, [
    [5, INFO, () => `level=info component=tsdb msg="write block" mint=${int(1, 9)} maxt=${int(10, 99)} duration=${int(100, 900)}ms`],
    [2, WARN, () => `level=warn component="scrape manager" scrape_pool=node target=http://192.168.1.40:9100/metrics msg="Error on ingesting out-of-order samples" num_dropped=${int(1, 12)}`],
  ]),
  container('docker01', 'grafana', 40, [
    [6, INFO, () => `logger=context userId=1 orgId=1 t=${hex(6)} level=info msg="Request Completed" method=GET path=/api/dashboards/uid/${hex(8)} status=200 duration=${int(2, 90)}ms`],
    [1, ERR, () => 'logger=tsdb.prometheus level=error msg="Failed to query data" error="context deadline exceeded"'],
  ]),
  container('docker01', 'uptime-kuma', 30, [
    [8, INFO, (ts) => `${day(ts)}T${clock(ts)}Z [MONITOR] INFO: Monitor #${int(1, 14)} '${pick(['Plex', 'Vaultwarden', 'Pi-hole', 'NAS'])}': Successful Response: ${int(4, 180)} ms`],
    [1, WARN, (ts) => `${day(ts)}T${clock(ts)}Z [MONITOR] WARN: Monitor #7 'Jellyfin': Pending: timeout of 48000ms exceeded | Retry: 1`],
  ], { every: 8, lines: [[1, ERR, (ts) => `${day(ts)}T${clock(ts)}Z [MONITOR] ERROR: Monitor #3 'Nextcloud': Failing: Request failed with status code 503`]] }),

  unit('docker02', 'docker', 170, dockerd),
  unit('docker02', 'kernel', 500, kernel),
  container('docker02', 'plex', 45, [
    [6, INFO, () => `Request: [${lan()}:${int(40_000, 60_000)}] GET /video/:/transcode/universal/session/${hex(10)}/base/${pad(int(0, 99))}.ts`],
    [1, WARN, () => `[Transcoder] Throttle - buffered ${int(40, 90)}s ahead, slowing down`],
  ]),
  container('docker02', 'jellyfin', 50, [
    [6, INFO, (ts) => `[${clock(ts)}] [INF] [${int(10, 90)}] Emby.Server.Implementations.Session.SessionManager: Playback progress reported for ${pick(['Living room TV', 'iPad', 'Bedroom'])}`],
    [1, ERR, (ts) => `[${clock(ts)}] [ERR] [${int(10, 90)}] MediaBrowser.MediaEncoding.Transcoding.TranscodeManager: FFmpeg exited with code 187`],
  ]),
  container('docker02', 'sonarr', 75, [[6, INFO, () => `[Info] RssSyncService: RSS Sync Completed. Reports found: ${int(20, 100)}, Reports grabbed: ${int(0, 1)}`], [2, WARN, () => '[Warn] HttpClient: HTTP Error - Res: HTTP/1.1 [GET] 429.TooManyRequests']]),
  container('docker02', 'radarr', 85, [[6, INFO, () => `[Info] DownloadDecisionMaker: Processing ${int(20, 100)} releases`], [1, ERR, () => '[Error] DiskScanService: Access to the path /movies/incoming is denied']]),
  container('docker02', 'transmission', 65, [[5, INFO, () => `Session: Port ${51_413} is open`], [2, DEBUG, () => `announcer: next announce in ${int(600, 1800)} seconds`]]),

  unit('docker03', 'docker', 150, dockerd, { every: 40, lines: [[1, WARN, () => 'level=warning msg="Health check for container postgres error: context deadline exceeded"']] }),
  container('docker03', 'postgres', 55, [
    [6, INFO, (ts) => `${day(ts)} ${clock(ts)} UTC [${int(20, 90)}] LOG:  checkpoint complete: wrote ${int(12, 900)} buffers (${int(0, 5)}.${int(0, 9)}%)`],
    [1, WARN, (ts) => `${day(ts)} ${clock(ts)} UTC [${int(20, 900)}] WARNING:  there is already a transaction in progress`],
  ], { every: 9, lines: [
    [3, 2, (ts) => `${day(ts)} ${clock(ts)} UTC [${int(20, 900)}] FATAL:  the database system is starting up`],
    [1, INFO, (ts) => `${day(ts)} ${clock(ts)} UTC [1] LOG:  database system was interrupted; last known up at ${day(ts)} ${clock(ts - 60_000)} UTC`],
    [1, INFO, (ts) => `${day(ts)} ${clock(ts)} UTC [28] LOG:  redo starts at 0/${hex(7).toUpperCase()}`],
  ] }),
  container('docker03', 'nextcloud', 22, [[1, INFO, (ts) => `${lan()} - lab [${clock(ts)}] "${pick(['GET /remote.php/dav/files/lab/', 'PROPFIND /remote.php/dav/files/lab/Photos', 'GET /ocs/v2.php/apps/notifications/api/v2/notifications'])} HTTP/1.1" ${status()} ${int(200, 9_000)}`]], { every: 2.5, lines: [
    [4, ERR, () => 'SQLSTATE[08006] [7] connection to server at "postgres" (172.20.0.4), port 5432 failed: Connection refused'],
    [2, ERR, (ts) => `${lan()} - lab [${clock(ts)}] "GET /status.php HTTP/1.1" 503 ${int(200, 900)}`],
  ] }),
  container('docker03', 'vaultwarden', 90, [[6, INFO, (ts) => `[${day(ts)} ${clock(ts)}.${int(100, 999)}][request][INFO] GET /api/sync?excludeDomains=true => 200 OK`], [1, WARN, (ts) => `[${day(ts)} ${clock(ts)}.${int(100, 999)}][vaultwarden::api::identity][ERROR] Username or password is incorrect. Try again. IP: ${lan()}.`]], { every: 20, lines: [[1, ERR, (ts) => `[${day(ts)} ${clock(ts)}.${int(100, 999)}][vaultwarden::db][ERROR] Timed out in bb8: connection to postgres refused`]] }),
  container('docker03', 'redis', 110, [[1, INFO, (ts) => `1:M ${clock(ts)}.${int(100, 999)} * Background saving terminated with success`]]),
  container('docker03', 'nginx-proxy-manager', 12, [[9, INFO, (ts) => `[${clock(ts)}] - ${status()} - GET https ${pick(['cloud', 'vault', 'grafana', 'plex'])}.lab "/" [Client ${lan()}] [Length ${int(200, 20_000)}]`], [1, WARN, () => `upstream server temporarily disabled while reading response header from upstream, client: ${lan()}`]], { every: 6, lines: [[1, ERR, () => `connect() failed (111: Connection refused) while connecting to upstream, client: ${lan()}, server: cloud.lab, upstream: "http://192.168.1.32:8081/"`]] }),

  unit('firewall01', 'filterlog', 10, [[1, NOTICE, () => `block,in,wan,tcp ${wan()}:${int(1_024, 65_000)} -> 192.0.2.10:${pick([22, 23, 445, 3389, 8080])} flags:S`]]),
  unit('gateway', 'dhcpd', 90, [[1, INFO, () => `DHCPACK on ${lan()} to ${hex(2)}:${hex(2)}:${hex(2)}:${hex(2)}:${hex(2)}:${hex(2)} via igb1`]]),
  unit('nas01', 'smbd', 120, [[6, INFO, () => `connect to service media by user lab (uid=1000, gid=1000) (pid ${int(1_000, 9_000)})`], [1, WARN, () => `oplock break failed for file Photos/${int(2021, 2026)}/IMG_${int(1_000, 9_999)}.jpg`]]),
  unit('nas01', 'zfs-zed', 900, [[4, INFO, () => `eid=${int(100, 900)} class=scrub_finish pool='tank'`], [1, ERR, () => `eid=${int(100, 900)} class=checksum pool='tank' vdev=sdd1`]]),
  unit('backup01', 'proxmox-backup-proxy', 100, [[6, INFO, () => `GET /chunk: download chunk "/mnt/datastore/main/.chunks/${hex(4)}/${hex(16)}"`], [1, WARN, () => `verify failed: snapshot vm/${int(100, 112)} is missing a chunk`]]),
  unit('pihole', 'pihole-FTL', 9, [[8, INFO, () => `query[A] ${pick(['cloud.lab', 'vault.lab', 'time.example.net', 'updates.example.org'])} from ${lan()}`], [3, INFO, () => `gravity blocked ${pick(['ads', 'telemetry', 'metrics'])}.example.com is 0.0.0.0`]]),
  unit('rocky-db01', 'mariadb', 130, [[6, INFO, () => `[Note] InnoDB: Buffer pool(s) dump completed`], [2, WARN, () => `[Warning] Aborted connection ${int(100, 9_000)} to db: 'app' user: 'app' host: '${lan()}' (Got timeout reading communication packets)`]]),
  unit('dev-fedora01', 'gitlab-runner', 80, [[6, INFO, () => `Job succeeded duration_s=${int(12, 400)} job=${int(1_000, 9_999)} project=${int(2, 20)}`], [1, ERR, () => `Job failed: exit code 1 duration_s=${int(12, 400)} job=${int(1_000, 9_999)}`]]),
  unit('util-debian01', 'cron', 300, [[1, INFO, () => '(root) CMD (cd / && run-parts --report /etc/cron.hourly)']]),
  ...['docker03', 'nas01', 'rocky-db01', 'util-debian01'].flatMap((h) => [unit(h, 'sshd', 420, sshd), unit(h, 'systemd', 480, systemd)]),
];

function draw(lines: Template[]): Template {
  let at = Math.random() * lines.reduce((sum, [w]) => sum + w, 0);
  return lines.find(([w]) => (at -= w) < 0) ?? lines[0];
}

function inIncident(ts: number): boolean {
  return ts % INCIDENT_EVERY_MS < INCIDENT_MS;
}

type Entry = [stream: number, us: number, level: number, msg: string];

/** Lines of one source in [from, to), at random intervals. */
function linesOf(source: Source, index: number, from: number, to: number): Entry[] {
  const out: Entry[] = [];
  let ts = from;
  for (;;) {
    const now = inIncident(ts) && source.incident ? source.incident : source;
    // Not past the start of an incident, or a quiet source would sleep through it
    const next = ts + Math.max(1, -Math.log(1 - Math.random()) * now.every * 1_000);
    const begins = Math.ceil((ts + 1) / INCIDENT_EVERY_MS) * INCIDENT_EVERY_MS;
    if (source.incident && ts < begins && next > begins) {
      ts = begins;
      if (ts >= to) return out;
      continue;
    }
    ts = next;
    if (ts >= to) return out;
    const [, level, text] = draw((inIncident(ts) && source.incident ? source.incident : source).lines);
    out.push([index, Math.floor(ts) * 1_000 + int(0, 999), level, text(ts)]);
  }
}

function write(from: number, to: number, isUp: (host: string) => boolean, live: boolean): number {
  let count = 0;
  for (const host of new Set(SOURCES.map((s) => s.host))) {
    if (!isUp(host)) continue;
    const own = SOURCES.filter((s) => s.host === host);
    const entries = own.flatMap((s, i) => linesOf(s, i, from, to)).sort((a, b) => a[1] - b[1]);
    noteHost(host, SERVER_SPECS.find((s) => s.id === host)!.hostname, { journal: 'ok', ...(MOCK_SERVER_CONTAINERS[host] && { containers: 'ok' }) }, to);
    if (entries.length === 0) continue;
    const { lines } = insertLines(host, own.map((s) => s.stream), entries, true, to);
    if (live) broadcastLines(lines);
    count += lines.length;
  }
  return count;
}

let writtenTo = 0;

/** Fill the last day, or the hole since the demo last ran. */
export function seedDemoLogs(now = Date.now()): number {
  const { last } = logDb().prepare('SELECT MAX(last_ts) AS last FROM log_streams WHERE simulated = 1').get() as { last: number | null };
  const from = Math.max(now - Math.min(SEED_MS, config.logs.historyDays * 86_400_000), (last ?? 0) + 1);
  writtenTo = now;
  return from < now ? write(from, now, () => true, false) : 0;
}

/** The lines since the previous tick. Hosts that are down stay silent. */
export function emitDemoLogs(snapshots: MetricSnapshot[], now = Date.now()): void {
  const up = new Set(snapshots.filter((s) => s.status !== 'offline').map((s) => s.serverId));
  const from = Math.max(writtenTo, now - 60_000);
  writtenTo = now;
  write(from, now, (host) => up.has(host), true);
}
