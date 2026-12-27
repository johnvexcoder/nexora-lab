import type { ServerRuntime } from '../types';

/**
 * Current fleet state in the Prometheus text format, for people who already
 * run Prometheus or Grafana. Names match the series Nexora writes to
 * VictoriaMetrics, so a dashboard works against either.
 */

const GIB = 1024 ** 3;

type Labels = Record<string, string>;

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

class Exposition {
  private readonly families = new Map<string, { help: string; lines: string[] }>();

  gauge(name: string, help: string, labels: Labels, value: number | null | undefined): void {
    if (value == null || !Number.isFinite(value)) return;
    let family = this.families.get(name);
    if (!family) this.families.set(name, (family = { help, lines: [] }));
    const rendered = Object.entries(labels).map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',');
    family.lines.push(`${name}{${rendered}} ${value}`);
  }

  toString(): string {
    return [...this.families].map(([name, f]) => `# HELP ${name} ${f.help}\n# TYPE ${name} gauge\n${f.lines.join('\n')}\n`).join('');
  }
}

export function renderPrometheus(servers: ServerRuntime[]): string {
  const out = new Exposition();

  for (const s of servers) {
    const host = { host: s.spec.id };
    const up = s.status !== 'offline';
    out.gauge('nexora_host_info', 'Host identity; the value is always 1.', { ...host, name: s.spec.name, role: s.spec.role, os: s.spec.os, ip: s.spec.ip }, 1);
    out.gauge('nexora_host_up', 'Whether the host is reachable (1) or offline (0).', host, up ? 1 : 0);
    if (!up) continue;

    out.gauge('nexora_host_cpu_percent', 'CPU utilisation.', host, s.cpu);
    if (s.spec.ramTotalGb > 0) {
      out.gauge('nexora_host_memory_percent', 'Memory utilisation.', host, (s.ramUsedGb / s.spec.ramTotalGb) * 100);
      out.gauge('nexora_host_memory_used_bytes', 'Memory in use.', host, s.ramUsedGb * GIB);
      out.gauge('nexora_host_memory_total_bytes', 'Installed memory.', host, s.spec.ramTotalGb * GIB);
    }
    if (s.spec.diskTotalGb > 0) {
      out.gauge('nexora_host_disk_percent', 'Disk space in use.', host, (s.diskUsedGb / s.spec.diskTotalGb) * 100);
      out.gauge('nexora_host_disk_used_bytes', 'Disk space in use.', host, s.diskUsedGb * GIB);
      out.gauge('nexora_host_disk_total_bytes', 'Disk capacity.', host, s.spec.diskTotalGb * GIB);
    }
    out.gauge('nexora_host_temperature_celsius', 'Host temperature.', host, s.tempC > 0 ? s.tempC : null);
    out.gauge('nexora_host_network_receive_bytes_per_second', 'Inbound traffic.', host, s.netDownMbps * 125_000);
    out.gauge('nexora_host_network_transmit_bytes_per_second', 'Outbound traffic.', host, s.netUpMbps * 125_000);
    out.gauge('nexora_host_load1', 'One-minute load average.', host, s.load);
    out.gauge('nexora_host_uptime_seconds', 'Time since boot.', host, s.uptimeSeconds);
    out.gauge('nexora_host_processes', 'Running processes.', host, s.processes);
    out.gauge('nexora_host_health_score', 'Nexora health score, 0 to 100.', host, s.health);

    const seen = new Set<string>();
    for (const sensor of s.sensors ?? []) {
      // Two sensors with the same labels would be a duplicate sample
      const key = `${sensor.kind}\n${sensor.label}`;
      if (!sensor.available || seen.has(key)) continue;
      seen.add(key);
      out.gauge('nexora_host_sensor', 'Hardware sensor reading, in the unit named by the label.', { ...host, kind: sensor.kind, sensor: sensor.label, unit: sensor.unit }, sensor.value);
    }
    for (const c of s.containers ?? []) {
      out.gauge('nexora_container_running', 'Whether the container is running (1) or stopped (0).', { ...host, container: c.name, id: c.id, image: c.image }, c.running ? 1 : 0);
    }
  }
  return out.toString();
}
