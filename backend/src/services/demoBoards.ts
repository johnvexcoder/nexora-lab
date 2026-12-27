import crypto from 'node:crypto';
import { sha256, createSessionToken } from '../security/crypto';
import { config } from '../config';
import { getDb } from '../db/database';
import { getSetting, setSetting } from '../security/settings';
import type { MetricsProvider } from '../providers/types';
import { insertBoard } from '../boards/store';
import { fillFromHistory, getPage, lastDays, MAX_DAYS, pageSchema, savePage, type PageInput } from '../boards/status';
import { hostBoard, labBoard, screenBoard, startBoard } from '../boards/templates';
import { demoOutage } from './demoHistory';

/** Dashboards, a wallboard and a status page to try in the demo. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SEEDED = 'boards.seeded';

const links = [
  { name: 'Plex', url: 'http://192.168.1.31:32400', description: 'Films and series', icon: 'monitor', watch: 'container:docker02/plex' },
  { name: 'Jellyfin', url: 'http://192.168.1.31:8096', description: 'The same, without an account', icon: 'monitor', watch: 'container:docker02/jellyfin' },
  { name: 'Nextcloud', url: 'http://192.168.1.33:8081', description: 'Files and calendars', icon: 'folder', watch: 'container:docker03/nextcloud' },
  { name: 'Vaultwarden', url: 'http://192.168.1.33:8080', description: 'Passwords', icon: 'lock', watch: 'container:docker03/vaultwarden' },
  { name: 'Grafana', url: 'http://192.168.1.30:3002', description: 'Older dashboards', icon: 'activity', watch: 'container:docker01/grafana' },
  { name: 'Uptime Kuma', url: 'http://192.168.1.30:3001', description: 'Checks from outside', icon: 'activity', watch: 'container:docker01/uptime-kuma' },
  { name: 'Transmission', url: 'http://192.168.1.31:9091', description: 'Downloads', icon: 'server', watch: 'container:docker02/transmission' },
  { name: 'Proxmox', url: 'https://192.168.1.10:8006', description: 'Virtual machines', icon: 'server', watch: 'host:pve0' },
  { name: 'NAS', url: 'http://192.168.1.50', description: 'Shares and snapshots', icon: 'database', watch: 'host:nas01' },
];

function demoPage(now: number): PageInput {
  const outage = demoOutage();
  const night = Math.floor(now / DAY) * DAY + 2 * DAY + 20 * HOUR;
  return pageSchema.parse({
    enabled: true,
    title: 'Home services',
    intro: 'What runs at home, and whether it works right now. If something is broken and not listed here, send me a message.',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    groups: [
      {
        name: 'Media',
        items: [
          { id: 'plex', name: 'Plex', description: 'Films and series', kind: 'container', target: 'docker02/plex' },
          { id: 'jellyfin', name: 'Jellyfin', kind: 'container', target: 'docker02/jellyfin' },
          { id: 'downloads', name: 'Downloads', kind: 'container', target: 'docker02/transmission' },
        ],
      },
      {
        name: 'Files and passwords',
        items: [
          { id: 'cloud', name: 'Cloud', description: 'Files, calendars and contacts', kind: 'stack', target: 'docker03/cloud' },
          { id: 'passwords', name: 'Passwords', kind: 'container', target: 'docker03/vaultwarden' },
          { id: 'backups', name: 'Backups', kind: 'host', target: 'backup01' },
        ],
      },
      {
        name: 'Network',
        items: [
          { id: 'internet', name: 'Internet', kind: 'host', target: 'gateway' },
          { id: 'wifi', name: 'Wi-Fi and switches', kind: 'host', target: 'switch01' },
          { id: 'dns', name: 'Ad blocking', kind: 'host', target: 'pihole' },
        ],
      },
    ],
    notices: [
      { id: 'disks', kind: 'maintenance', title: 'New disks for the storage server', text: 'Films and files are away for about an hour.', startsAt: night, endsAt: night + HOUR, items: ['plex', 'jellyfin', 'cloud'] },
      ...(outage ? [{ id: 'power', kind: 'problem', title: 'No backups for three hours', text: 'The power supply of the backup server broke. A new one is in, and last night\'s backup ran again by hand. **Nothing was lost.**', startsAt: outage.from, endsAt: outage.to, items: ['backups'] }] : []),
    ],
  });
}

/** A pseudo-random number from 0 to 1 that is the same every time. */
const roll = (text: string) => crypto.createHash('sha256').update(text).digest().readUInt32BE(0) / 2 ** 32;

/** Containers have no history from before; make one up that looks like a home lab. */
function seedDays(now: number): void {
  const page = getPage();
  const put = getDb().prepare('INSERT OR IGNORE INTO status_days (item, day, good, total, simulated) VALUES (?, ?, ?, 1440, 1)');
  for (const item of page.groups.flatMap((g) => g.items)) {
    for (const day of lastDays(MAX_DAYS, page.timeZone, now).slice(0, -1)) {
      const luck = roll(`${item.target} ${day}`);
      put.run(`${item.kind}:${item.target}`, day, luck > 0.025 ? 1440 : 1440 - Math.round(luck * 40 * 90));
    }
  }
}

/** Once: what somebody deletes in the demo stays deleted. In a real lab nothing of it is left. */
export async function prepareBoards(provider: MetricsProvider, now = Date.now()): Promise<void> {
  const db = getDb();
  if (!config.mockMode) {
    for (const table of ['boards', 'walls', 'status_days']) db.prepare(`DELETE FROM ${table} WHERE simulated = 1`).run();
    db.prepare("DELETE FROM settings WHERE key IN ('status.page.demo', ?)").run(SEEDED);
    return;
  }
  if (getSetting(SEEDED)) return;
  const shared = { ownerId: null, shared: true, by: 'Nexora' };
  insertBoard({ id: 'demo-lab', board: labBoard(), ...shared, at: now });
  insertBoard({ id: 'demo-start', board: startBoard(links), ...shared, at: now });
  insertBoard({ id: 'demo-host', board: hostBoard('docker02', 'docker02/jellyfin'), ...shared, at: now });
  insertBoard({ id: 'demo-screen', board: screenBoard(), ...shared, at: now });
  // Nobody knows its token: a new link has to be made to put it on a screen
  db.prepare('INSERT OR IGNORE INTO walls (id, token_hash, wall, created_by, created_at, simulated) VALUES (?, ?, ?, ?, ?, 1)')
    .run('demo-wall', sha256(createSessionToken()), JSON.stringify({ name: 'Hallway TV', boards: ['demo-screen', 'demo-lab'], seconds: 30, theme: 'dark' }), 'Nexora', now);
  savePage(demoPage(now), getPage().version, now);
  await fillFromHistory(provider, now);
  seedDays(now);
  setSetting(SEEDED, 'demo');
}
