import type { Notification } from '../types';
import { NOTIFICATION_TEMPLATES, TEMPLATE_SERVERS, CONTAINER_NAMES } from '../mock-data/notifications';
import { pick, randomInt } from './random';

let seq = 1;

/**
 * Everyday notices for the demo: a backup finished, an image was updated.
 * Trouble is not made up here, it comes from alert rules (src/alerts).
 */
export class NotificationGenerator {
  private lastAt = 0;

  generate(now: number): Notification[] {
    if (now - this.lastAt <= randomInt(Math.random, 45, 120) * 1000) return [];
    this.lastAt = now;
    const tpl = pick(Math.random, NOTIFICATION_TEMPLATES);
    const serverId = pick(Math.random, ['pve0', 'docker01', 'nas01', 'gateway', 'switch01']);
    const meta = TEMPLATE_SERVERS[serverId];
    const vars: Record<string, string> = {
      '{server}': meta.name,
      '{image}': pick(Math.random, CONTAINER_NAMES),
      '{policy}': meta.policy,
      '{dur}': `${randomInt(Math.random, 2, 15)}m ${randomInt(Math.random, 0, 59)}s`,
      '{size}': pick(Math.random, ['412 MB', '1.2 GB', '780 MB', '2.4 GB']),
      '{host}': pick(Math.random, ['*.homelab.local', 'vaultwarden.homelab.local', 'immich.homelab.local']),
      '{n}': String(randomInt(Math.random, 1, 8)),
      '{rate}': `${randomInt(Math.random, 5, 60)}x`,
      '{country}': pick(Math.random, ['RU', 'CN', 'NL', 'US', 'BR']),
      '{dir}': pick(Math.random, ['inbound', 'outbound']),
    };
    let message = tpl.message;
    for (const [k, v] of Object.entries(vars)) message = message.replaceAll(k, v);
    return [{ id: `ntf-demo-${now}-${seq++}`, title: tpl.title, message, severity: tpl.severity, timestamp: now, read: false, serverId }];
  }
}
