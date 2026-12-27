import type { RuleInput } from './model';

type Default = RuleInput & { id: string };

const rule = (id: string, name: string, severity: RuleInput['severity'], condition: RuleInput['condition'], note = '', enabled = true): Default => ({
  id, name, severity, condition, note, enabled, hosts: [], except: false,
});

/** What a new installation watches. All of it can be changed or deleted. */
export function defaultRules(demo: boolean): Default[] {
  const rules = [
    rule('host-offline', 'Host offline', 'critical', { kind: 'absence', subject: 'host', containers: '', minutes: 2 }),
    rule('container-stopped', 'Container stopped', 'warning', { kind: 'absence', subject: 'container', containers: '', minutes: 2 }),
    rule('container-unhealthy', 'Container unhealthy', 'warning', { kind: 'absence', subject: 'health', containers: '', minutes: 5 }),
    rule('storage-full', 'Storage almost full', 'critical', { kind: 'metric', metric: 'disk', op: 'above', value: 95, minutes: 5 }),
    rule('storage-high', 'Storage filling up', 'warning', { kind: 'metric', metric: 'disk', op: 'above', value: 85, minutes: 5 }),
    rule('memory-high', 'High memory use', 'warning', { kind: 'metric', metric: 'ram', op: 'above', value: 90, minutes: 10 }),
    rule('cpu-high', 'High CPU', 'warning', { kind: 'metric', metric: 'cpu', op: 'above', value: 90, minutes: 10 }),
    rule('temperature-high', 'Running hot', 'warning', { kind: 'metric', metric: 'temp', op: 'above', value: 80, minutes: 5 }),
    // Off in a real lab: it needs days of history, and not everybody wants it
    rule('cpu-unusual', 'Unusual CPU load', 'info', { kind: 'anomaly', metric: 'cpu', direction: 'above', sensitivity: 'medium', minutes: 15 }, '', demo),
  ];
  if (demo) {
    rules.push(
      rule(
        'database-down', 'Apps lost their database', 'critical',
        { kind: 'log', query: 'level:error "connection refused"', op: 'atLeast', count: 5, minutes: 5 },
        'Check postgres on docker03 first. Nextcloud and Vaultwarden reconnect by themselves once it is back.',
      ),
    );
  }
  return rules;
}
