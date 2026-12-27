import { firingAlerts } from '../alerts/incidents';
import { formatValue, severityRank } from '../alerts/model';
import { simulated } from '../alerts/store';
import { config } from '../config';
import { getDb } from '../db/database';
import { METRICS } from '../metrics/catalog';
import type { CheckId } from './book';
import * as demo from './demo';
import { containersOf, descriptionSchema, type OperateHost } from './hosts';
import { look } from './operators';
import { updatesOf } from './updates';

/** What a runbook can look at before, between and after what it does. */

export interface Answer {
  /** `later`: what is known is too old, or isn't known yet. */
  is: 'yes' | 'no' | 'later';
  says: string;
}

const yes = (says: string): Answer => ({ is: 'yes', says });
const no = (says: string): Answer => ({ is: 'no', says });
const later = (says: string): Answer => ({ is: 'later', says });

export function labelOf(check: CheckId, a: Record<string, unknown>): string {
  const name = String(a.name ?? '');
  switch (check) {
    case 'host.online':
      return 'The host is online';
    case 'host.back':
      return 'The host is back after its restart';
    case 'host.needsRestart':
      return 'Installed updates wait for a restart';
    case 'updates.pending':
      return a.security ? 'There are security updates' : 'There are updates';
    case 'container.running':
      return `${name} is running`;
    case 'container.healthy':
      return `${name} is running and healthy`;
    case 'container.unhealthy':
      return `${name} is down or unhealthy`;
    case 'service.running':
      return `${name} is running`;
    case 'pool.healthy':
      return `Pool ${name} is healthy`;
    case 'metric': {
      const metric = a.metric as 'cpu';
      return `${METRICS[metric].label} is ${String(a.op)} ${formatValue(metric, Number(a.value))}`;
    }
    case 'alerts.none':
      return 'No alert is firing on the host';
  }
}

interface World {
  /** When the runbook last changed something there; reports from before don't count. */
  since: number;
  /** The alert that started all this, which is no news. */
  alertId?: number | null;
}

/** Ask. Never changes anything. */
export async function ask(check: CheckId, a: Record<string, unknown>, host: OperateHost, world: World): Promise<Answer> {
  const { server } = host;
  const stale = server.lastSeen <= world.since;
  switch (check) {
    case 'host.online':
      return !host.online ? no(`${host.name} is offline`) : stale ? later('waiting for its next report') : yes('online');
    case 'host.back': {
      // It booted after it was told to
      const booted = server.lastSeen - server.uptimeSeconds * 1_000;
      if (!host.online || stale) return no(`${host.name} is not back yet`);
      if (booted < world.since - 30_000) return no(`${host.name} has not gone down yet`);
      return host.state === 'ready' ? yes(`back since ${Math.max(1, Math.round(server.uptimeSeconds))} s`) : no('its agent is not back yet');
    }
    case 'host.needsRestart':
    case 'updates.pending': {
      const looking = getDb().prepare(`SELECT 1 FROM operations WHERE host = ? AND action LIKE 'updates.%' AND status = 'running' AND simulated = ?`).get(host.key, simulated());
      const known = updatesOf(host.key);
      if (looking || !known || known.checkedAt <= world.since) return later('waiting for the list of updates');
      if (check === 'host.needsRestart') return known.restart ? yes('a restart is needed') : no('no restart is needed');
      const n = known.packages.filter((p) => !a.security || p.security).length;
      return n > 0 ? yes(`${n} waiting`) : no('nothing is waiting');
    }
    case 'container.running':
    case 'container.healthy':
    case 'container.unhealthy': {
      if (!host.online) return no(`${host.name} is offline`);
      if (stale) return later('waiting for the next report');
      const c = containersOf(host).find((x) => x.name === a.name);
      if (!c) return no(`there is no container ${String(a.name)}`);
      const says = !c.running ? 'not running' : c.health && c.health !== 'none' ? c.health : 'running';
      const good = check === 'container.running' ? c.running : check === 'container.healthy' ? c.running && c.health !== 'unhealthy' && c.health !== 'starting' : !c.running || c.health === 'unhealthy';
      return good ? yes(says) : no(says);
    }
    case 'service.running': {
      let found: demo.Service[];
      if (config.mockMode) found = demo.services(host.id);
      else {
        const r = host.agentId ? await look(host.agentId, 'services.list') : null;
        if (!r?.ok) return no(r?.message ?? 'nobody to ask');
        found = Array.isArray(r.data) ? (r.data as demo.Service[]) : [];
      }
      const s = found.find((x) => x.name === String(a.name).replace(/\.service$/, ''));
      return !s ? no(`there is no service ${String(a.name)}`) : s.state === 'running' ? yes('running') : no(s.state);
    }
    case 'pool.healthy': {
      let pools = host.description?.pools ?? [];
      if (!config.mockMode && host.agentId) {
        const r = descriptionSchema.safeParse((await look(host.agentId, 'describe')).data ?? null);
        if (r.success) pools = r.data.pools;
      }
      const p = pools.find((x) => x.name === a.name);
      return !p ? no(`there is no pool ${String(a.name)}`) : p.health === 'ONLINE' ? yes('ONLINE') : no(p.health);
    }
    case 'metric': {
      if (!host.online) return no(`${host.name} is offline`);
      if (stale) return later('waiting for the next report');
      const share = (part: number, of: number) => (of > 0 ? (part / of) * 100 : 0);
      const metric = a.metric as 'cpu' | 'ram' | 'disk' | 'temp' | 'netDown' | 'netUp' | 'load';
      const value = {
        cpu: server.cpu, ram: share(server.ramUsedGb, server.spec.ramTotalGb), disk: share(server.diskUsedGb, server.spec.diskTotalGb),
        temp: server.tempC, netDown: server.netDownMbps, netUp: server.netUpMbps, load: server.load,
      }[metric];
      const past = a.op === 'above' ? value > Number(a.value) : value < Number(a.value);
      return (past ? yes : no)(`now ${formatValue(metric, value)}`);
    }
    case 'alerts.none': {
      const firing = firingAlerts().filter((x) => x.host === host.key && x.id !== world.alertId && severityRank(x.severity) >= severityRank('warning'));
      if (firing.length > 0) return no([...new Set(firing.map((x) => (x.resource ? `${x.rule_name} (${x.resource})` : x.rule_name)))].slice(0, 3).join(', '));
      return host.online ? yes('all quiet') : no(`${host.name} is offline`);
    }
  }
}
