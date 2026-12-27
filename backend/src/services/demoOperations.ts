import crypto from 'node:crypto';
import { getDb } from '../db/database';
import type { MetricsProvider } from '../providers/types';
import type { ActionId } from '../operate/catalog';
import * as demo from '../operate/demo';
import { Hosts } from '../operate/hosts';
import { getBook } from '../operate/runbooks';
import type { Lane, RunState } from '../operate/runs';
import { noteUpdates } from '../operate/updates';

/** What was done in the demo before anybody opened it. */

const MIN = 60_000;
const HOUR = 60 * MIN;

interface Past {
  host: string;
  action: ActionId;
  label: string;
  by: string;
  ago: number;
  took: number;
  message: string;
  output?: string;
  ok?: boolean;
  args?: Record<string, unknown>;
}

export function seedDemoOperations(provider: MetricsProvider, now = Date.now()): void {
  const db = getDb();
  // Which updates wait is made up anew at each start
  db.prepare('DELETE FROM host_updates WHERE simulated = 1').run();
  demo.updateHosts.forEach((host, i) => noteUpdates(host, demo.updates(host), now - (i * 17 + 25) * MIN));
  if ((db.prepare('SELECT COUNT(*) AS n FROM operations WHERE simulated = 1').get() as { n: number }).n > 0) return;

  const hosts = new Hosts(provider);
  const name = (host: string) => hosts.get(host)?.name ?? host;
  const insert = db.prepare(
    `INSERT INTO operations (id, action, host, host_name, args, label, status, message, exit, output, by, run_id, created_at, ended_at, simulated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  const past = (p: Past, runId: number | null = null): string => {
    const id = crypto.randomUUID();
    insert.run(id, p.action, p.host, name(p.host), JSON.stringify(p.args ?? {}), p.label, p.ok === false ? 'failed' : 'ok', p.message, p.ok === false ? 1 : 0, Buffer.from(p.output ?? ''), p.by, runId, now - p.ago, now - p.ago + p.took);
    return id;
  };

  db.transaction(() => {
    past({ host: 'docker03', action: 'container.restart', label: 'Restart container postgres', by: 'sam', ago: 31 * HOUR, took: 9_000, message: 'postgres restarted', output: 'stop postgres\nstart postgres\n', args: { name: 'postgres' } });
    past({ host: 'util-debian01', action: 'service.restart', label: 'Restart service smartmontools', by: 'alex', ago: 26 * HOUR, took: 2_000, ok: false, message: 'systemctl: exit status 1', output: 'Job for smartmontools.service failed because the control process exited with error code.\nSee "systemctl status smartmontools.service" for details.\n', args: { name: 'smartmontools' } });
    past({ host: 'pve2', action: 'updates.install', label: 'Install all updates', by: 'alex', ago: 50 * HOUR, took: 4 * MIN, message: 'Updates installed', output: '7 packages to upgrade\nSetting up pve-manager (8.4.1) ...\nSetting up proxmox-kernel-6.8 (6.8.12-11) ...\n', args: { security: false } });
    past({ host: 'docker01', action: 'script.run', label: 'Run script dump-databases', by: 'sam', ago: 7 * HOUR, took: 41_000, message: 'dump-databases finished', output: 'dump-databases: starting\ndump-databases: 3 of 3 done\n', args: { name: 'dump-databases' } });

    const run = (id: string, cause: 'schedule' | 'manual', ago: number, took: number, order: 'together' | 'one-by-one', lanes: (runId: number) => Lane[], o: { status?: string; message?: string; by?: string } = {}) => {
      const book = getBook(`demo-${id}`);
      if (!book) return;
      const { lastInsertRowid } = db
        .prepare(`INSERT INTO runs (runbook_id, name, cause, status, message, steps, state, by, created_at, ended_at, simulated) VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, 1)`)
        .run(book.id, book.name, cause, o.status ?? 'ok', o.message ?? '', JSON.stringify(book.steps), o.by ?? 'Nexora', now - ago, o.status === 'approval' ? null : now - ago + took);
      const all = lanes(Number(lastInsertRowid));
      const state: RunState = { inputs: Object.fromEntries(book.inputs.map((i) => [i.name, i.default])), stages: order === 'together' ? [all] : all.map((l) => [l]) };
      db.prepare('UPDATE runs SET state = ? WHERE id = ?').run(JSON.stringify(state), lastInsertRowid);
    };

    const pruned = [['docker01', '4.2'], ['docker02', '1.1'], ['docker03', '2.7']];
    run('prune-docker', 'schedule', 3 * 24 * HOUR, 7_000, 'together', (runId) =>
      pruned.map(([host, gb]): Lane => {
        const ago = 3 * 24 * HOUR;
        const message = `5 image layers removed, ${gb} GB freed`;
        const operation = past({ host, action: 'docker.prune', label: 'Clean up Docker', by: 'Clean up Docker (runbook)', ago, took: 6_000, message, output: 'removing unused images (all: false)\nemptying the build cache\n', args: { all: false } }, runId);
        return { host, name: name(host), status: 'ok', since: now - ago, steps: [{ status: 'ok', operation, message, startedAt: now - ago, endedAt: now - ago + 6_000 }] };
      }),
    );
    // Something to say yes or no to
    const waiting = getBook('demo-security-updates');
    run('security-updates', 'manual', 40 * MIN, 0, 'one-by-one', () =>
      (waiting?.hosts ?? []).map((host): Lane => ({ host, name: name(host), status: 'waiting', since: 0, steps: waiting!.steps.map(() => ({ status: 'waiting' })) })), { status: 'approval', by: 'sam' });
  })();
}
