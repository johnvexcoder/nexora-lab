import type { OperatorSession, SessionEvents } from './channel';
import { services, updates } from './demo';
import { containersOf, type OperateHost } from './hosts';

/** A pretend shell for the demo. It knows a few commands and runs none of them. */

const PAD = (rows: string[][]) => {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] + 3))).join('')).join('\n');
};

function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  return `${d > 0 ? `${d} days, ` : ''}${h}:${String(m).padStart(2, '0')}`;
}

function answer(line: string, host: OperateHost, container: string): string | null {
  const [cmd, ...args] = line.split(/\s+/);
  const { server } = host;
  const gb = (n: number) => `${n.toFixed(1)}G`;
  switch (cmd) {
    case '':
      return '';
    case 'help':
      return 'This shell is simulated. It knows: help, whoami, hostname, uname, date, uptime, free, df, ps, docker ps, systemctl status, apt list, echo, clear, exit';
    case 'whoami':
      return container ? 'root' : 'admin';
    case 'hostname':
      return container || server.spec.hostname;
    case 'uname':
      return args.includes('-a') ? `Linux ${server.spec.hostname} 6.1.0-31-amd64 #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux` : 'Linux';
    case 'date':
      return new Date().toString();
    case 'uptime':
      return ` ${new Date().toTimeString().slice(0, 8)} up ${uptime(server.uptimeSeconds)},  1 user,  load average: ${[server.load, server.load * 0.94, server.load * 0.9].map((n) => n.toFixed(2)).join(', ')}`;
    case 'free':
      return PAD([['', 'total', 'used', 'free'], ['Mem:', gb(server.spec.ramTotalGb), gb(server.ramUsedGb), gb(server.spec.ramTotalGb - server.ramUsedGb)], ['Swap:', '2.0G', '0.0G', '2.0G']]);
    case 'df':
      return PAD([['Filesystem', 'Size', 'Used', 'Avail', 'Use%', 'Mounted on'], ['/dev/sda1', gb(server.spec.diskTotalGb), gb(server.diskUsedGb), gb(server.spec.diskTotalGb - server.diskUsedGb), `${Math.round((server.diskUsedGb / server.spec.diskTotalGb) * 100)}%`, '/']]);
    case 'ps':
      return PAD([['PID', 'TTY', 'TIME', 'CMD'], ['1204', 'pts/0', '00:00:00', 'bash'], ['1377', 'pts/0', '00:00:00', 'ps']]);
    case 'docker':
      if (container || containersOf(host).length === 0) break;
      if (args[0] !== 'ps') return 'Usage here: docker ps';
      return PAD([['CONTAINER ID', 'IMAGE', 'STATUS', 'NAMES'], ...containersOf(host).filter((c) => c.running || args.includes('-a')).map((c) => [c.id, c.image, c.running ? `Up${c.health && c.health !== 'none' ? ` (${c.health})` : ''}` : 'Exited (0)', c.name])]);
    case 'systemctl': {
      if (container) break;
      const s = services(host.id).find((x) => x.name === (args[1] ?? '').replace(/\.service$/, ''));
      return s ? `● ${s.name}.service - ${s.description}\n     Active: ${s.state === 'running' ? '\x1b[32mactive (running)\x1b[0m' : s.state === 'failed' ? '\x1b[31mfailed\x1b[0m' : 'inactive (dead)'}` : `Try: systemctl status ${services(host.id)[0]?.name ?? 'ssh'}`;
    }
    case 'apt':
      if (container || updates(host.id).manager !== 'apt') break;
      return updates(host.id).packages.map((p) => `\x1b[32m${p.name}\x1b[0m ${p.to} [upgradable from: ${p.from}]`).join('\n') || 'All packages are up to date.';
    case 'echo':
      return args.join(' ');
    case 'clear':
      return '\x1b[2J\x1b[H';
    case 'exit':
    case 'logout':
      return null;
  }
  return `${container ? 'sh' : 'bash'}: ${cmd}: not part of this simulated shell. Try: help`;
}

export function demoShell(host: OperateHost, container: string, events: SessionEvents): OperatorSession {
  const prompt = container ? '# ' : `\x1b[32madmin@${host.server.spec.hostname.split('.')[0]}\x1b[0m:\x1b[34m~\x1b[0m$ `;
  const print = (text: string) => events.output?.(Buffer.from(text.replace(/\n/g, '\r\n')));
  let line = '';
  const history: string[] = [];
  let at = 0;
  let over = false;

  setTimeout(() => {
    if (over) return;
    events.note?.({ opened: true, user: 'admin' });
    print(`\x1b[33mThis is a demo: the shell is simulated and nothing in it is real. Type "help".\x1b[0m\n${prompt}`);
  }, 350).unref();

  const end = (message: string) => {
    if (over) return;
    over = true;
    events.result({ ok: true, exit: 0, message, unknown: false, endedAt: Date.now() });
  };
  const replace = (next: string) => {
    print(`${'\b \b'.repeat(line.length)}${next}`);
    line = next;
  };
  const enter = () => {
    print('\n');
    const typed = line.trim();
    line = '';
    if (typed) history.push(typed);
    at = history.length;
    const said = answer(typed, host, container);
    if (said === null) return end('The shell ended.');
    print(said ? `${said}${said.endsWith('\x1b[H') ? '' : '\n'}${prompt}` : prompt);
  };

  return {
    input: (data) => {
      const text = data.toString('utf8');
      if (text === '\x1b[A' || text === '\x1bOA') return void (at > 0 && replace(history[--at]));
      if (text === '\x1b[B' || text === '\x1bOB') return void (at < history.length && replace(history[++at] ?? ''));
      if (text.startsWith('\x1b')) return;
      for (const c of text) {
        if (over) return;
        if (c === '\r' || c === '\n') enter();
        else if (c === '\x7f' || c === '\b') {
          if (line) {
            line = line.slice(0, -1);
            print('\b \b');
          }
        } else if (c === '\x03') {
          line = '';
          print(`^C\n${prompt}`);
        } else if (c === '\x04') {
          if (!line) return end('The shell ended.');
        } else if (c >= ' ' && line.length < 500) {
          line += c;
          print(c);
        }
      }
    },
    resize: () => {},
    grant: () => {},
    hangup: () => end('Closed.'),
    close: () => {
      over = true;
    },
  };
}
