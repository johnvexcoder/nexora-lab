import type { MetricsProvider } from '../providers/types';
import type { AuthContext } from '../security/session';
import { aboutCall, suggestionIn, titleOf, type CopilotEvent } from './copilot';
import type { Message, ToolCall } from './providers/types';
import { runTool, type ToolName } from './tools';

/**
 * The copilot of the demo. No AI is asked: a few rules pick real tools by
 * the words in the question and put what they return into sentences. It is
 * there to show how the copilot works, and it says what it is.
 */

type Json = Record<string, any>;

interface DemoInput {
  auth: AuthContext;
  provider: MetricsProvider;
  timeZone: string;
  question: string;
  /** Name of the host somebody is looking at. */
  page: string | null;
  signal?: AbortSignal;
  onEvent?(e: CopilotEvent): void;
  /** Milliseconds between words; tests don't wait. */
  pace?: number;
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason as Error)), { once: true });
  });

const list = (items: string[]) => items.map((i) => `- ${i}`).join('\n');
const clock = (at: string) => at.slice(5, 16);

export async function answerDemo(o: DemoInput): Promise<Message[]> {
  const added: Message[] = [];
  const pace = o.pace ?? 14;
  let n = 0;
  const look = async (name: ToolName, args: Json): Promise<Json> => {
    const call: ToolCall = { id: `demo_${Date.now().toString(36)}_${n++}`, name, args };
    o.onEvent?.({ type: 'tool', id: call.id, name, title: titleOf(name), about: aboutCall(name, args) });
    const { text, error } = await runTool({ provider: o.provider, auth: o.auth, timeZone: o.timeZone, source: 'Copilot', signal: o.signal }, name, args);
    if (pace > 0) await wait(350, o.signal);
    const suggestion = suggestionIn(name, text, error);
    o.onEvent?.({ type: 'tool-done', id: call.id, error, ...(suggestion && { suggestion }) });
    added.push({ role: 'assistant', text: '', calls: [call] }, { role: 'tools', results: [{ id: call.id, name, text, error }] });
    return error ? { problem: text } : (JSON.parse(text) as Json);
  };
  const text = await compose(o.question, o.page, look);
  const full = `${text}\n\n*This is the demo: these are real lookups on made-up data, put into words by a few rules. Connect an AI in your own Nexora and it can answer anything.*`;
  for (const word of full.match(/\s*\S+/g) ?? []) {
    o.onEvent?.({ type: 'text', delta: word });
    if (pace > 0) await wait(pace, o.signal);
  }
  added.push({ role: 'assistant', text: full, calls: [] });
  return added;
}

async function compose(question: string, page: string | null, look: (name: ToolName, args: Json) => Promise<Json>): Promise<string> {
  const q = question.toLowerCase();
  const has = (...words: string[]) => words.some((w) => new RegExp(`\\b${w}`, 'i').test(q));
  const { hosts = [] } = await look('list_hosts', {});
  const names = (hosts as Json[]).map((h) => String(h.name));
  const named = names.filter((h) => q.includes(h.toLowerCase())).sort((a, b) => b.length - a.length)[0];
  const host = named ?? page ?? undefined;
  const incident = /(?:incident|#)\s*#?(\d+)/.exec(q)?.[1];

  if (incident) {
    const i = await look('get_incident', { number: Number(incident) });
    if (i.problem) return String(i.problem);
    const before = (i.changesBefore ?? []) as string[];
    return `**Incident #${i.number}: ${i.title}** began ${i.opened} and ${i.over ? `was over after ${i.lasted}` : 'is still open'}.\n\n${list((i.alerts as Json[]).map((a) => `${a.host}: ${a.summary} (${a.severity})`))}\n\n${before.length > 0 ? `Shortly before, this was changed:\n\n${list(before.slice(-5))}` : 'Nothing was changed on its hosts in the six hours before, so a change is unlikely to be the cause.'}`;
  }

  if (has('restart') && !has('why', 'what', 'when', 'before', 'needs?')) {
    // Somebody looking at one host may well mean a container on another
    const { containers = [] } = await look('list_containers', named ? { host: named } : {});
    const c = (containers as Json[]).filter((x) => q.includes(String(x.name).toLowerCase())).sort((a, b) => Number(b.host === page) - Number(a.host === page))[0];
    if (c) {
      const s = await look('suggest_action', { host: c.host, action: 'container.restart', args: { name: c.name }, reason: `Asked for in a conversation: "${question.slice(0, 200)}"` });
      return s.problem ? `That won't work: ${s.problem}` : `Restarting \`${c.name}\` on ${c.host} is ready. Nothing happens until you approve it.`;
    }
  }

  if (has('hot', 'warm', 'temp', 'heiß', 'cool')) {
    const target = host ?? (await look('get_overview', {})).busiest?.temperatureC?.[0]?.split(' ')[0];
    if (!target) return 'No host reports a temperature.';
    const [t, cpu] = [await look('query_metrics', { metric: 'temp', hosts: [target], range: '24h' }), await look('query_metrics', { metric: 'cpu', hosts: [target], range: '24h' })];
    const [temp, load] = [t.hosts?.[0], cpu.hosts?.[0]] as [Json | undefined, Json | undefined];
    if (!temp || temp.noData) return `${target} reports no temperature.`;
    const together = load && !load.noData ? Math.abs(Date.parse(load.highest.at) - Date.parse(temp.highest.at)) < 45 * 60_000 : false;
    return `**${target} is at ${temp.latest} °C.** Over the last 24 hours it was ${temp.average} °C on average and peaked at ${temp.highest.value} °C (${clock(temp.highest.at)}).\n\n${load && !load.noData ? `Its CPU averaged ${load.average}% and peaked at ${load.highest.value}% (${clock(load.highest.at)}). ${together ? 'The two peaks are close together, so load explains the heat.' : 'The two peaks are apart, so load alone does not explain it. Check the airflow and the fans.'}` : ''}${temp.unusual ? `\n\nUnusual for this time of day:\n\n${list(temp.unusual)}` : ''}`;
  }

  if (has('storage', 'disk', 'space', 'full')) {
    const s = await look('query_metrics', { metric: 'disk', range: '7d', ...(host && { hosts: [host] }) });
    const rows = ((s.hosts ?? []) as Json[]).filter((h) => !h.noData).sort((a, b) => b.latest - a.latest).slice(0, 5);
    if (rows.length === 0) return 'There is no storage history yet.';
    const top = rows[0];
    const perDay = (top.latest - top.lowest.value) / 7;
    return `**${top.host} is the fullest, at ${top.latest}%.**${perDay > 0.3 ? ` It grew by about ${perDay.toFixed(1)} points a day over the last week. At that rate it is full in ${Math.ceil((100 - top.latest) / perDay)} days.` : ' It has been steady over the last week.'}\n\n| Host | Now | 7 days ago or lowest |\n| --- | --- | --- |\n${rows.map((r) => `| ${r.host} | ${r.latest}% | ${r.lowest.value}% |`).join('\n')}`;
  }

  if (has('update', 'patch', 'security', 'upgrade')) {
    const { hosts: u = [] } = await look('list_updates', {});
    const open = (u as Json[]).filter((h) => h.pending > 0).sort((a, b) => (b.security ?? 0) - (a.security ?? 0));
    if (open.length === 0) return 'Everything is up to date.';
    const waiting = (u as Json[]).filter((h) => h.waitsForRestart).map((h) => h.host);
    return `**${open.reduce((sum, h) => sum + h.pending, 0)} updates wait on ${open.length} hosts**, ${open.reduce((sum, h) => sum + (h.security ?? 0), 0)} of them for security.\n\n${list(open.slice(0, 8).map((h) => `${h.host}: ${h.pending}${h.security ? `, ${h.security} for security` : ''}`))}${waiting.length > 0 ? `\n\nWaiting for a restart: ${waiting.join(', ')}.` : ''}\n\nStart with the hosts that have security updates. Runbooks → Updates rolls them out in groups.`;
  }

  if (has('log', 'error', 'crash')) {
    const r = await look('search_logs', { query: `${host ? `host:${host} ` : ''}level:error,critical`, range: '24h', limit: 100 });
    if (r.problem) return String(r.problem);
    const lines = (r.lines ?? []) as string[];
    if (lines.length === 0) return `No errors${host ? ` on ${host}` : ''} in the last 24 hours.`;
    const by = new Map<string, number>();
    for (const l of lines) {
      const key = l.split(' ').slice(2, 4).join(' / ');
      by.set(key, (by.get(key) ?? 0) + 1);
    }
    return `**${r.more ? 'More than ' : ''}${lines.length} errors${host ? ` on ${host}` : ''} in the last 24 hours.** They come from:\n\n${list([...by].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, c]) => `${k}: ${c}`))}\n\nThe latest one:\n\n\`\`\`\n${lines[0]}\n\`\`\``;
  }

  if (has('changed', 'happened', 'night', 'yesterday', 'today', 'summar', 'before', 'why', 'when')) {
    const r = await look('what_changed', { range: has('week') ? '7d' : '24h', ...(host && { host }) });
    const incidents = await look('list_incidents', { range: '24h', ...(host && { host }) });
    const events = (r.events ?? []) as string[];
    const changes = events.filter((e) => /\[(action|runbook|restart)\]/.test(e));
    const found = (incidents.incidents ?? []) as Json[];
    return `**${found.length === 0 ? 'No incidents' : found.length === 1 ? 'One incident' : `${found.length} incidents`}${host ? ` on ${host}` : ''} in the last 24 hours**, and ${changes.length === 0 ? 'nothing was changed' : `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`}.${found.length > 0 ? `\n\n${list(found.slice(0, 5).map((i) => `#${i.number} ${i.title}, ${i.over ? `over after ${i.lasted}` : 'still open'}`))}` : ''}${changes.length > 0 ? `\n\nWhat was changed:\n\n${list(changes.slice(-6).map((e) => e.replace(/^\d{4}-(\S+ \d\d:\d\d):\d\d \[\w+\] /, '$1 ')))}` : ''}`;
  }

  if (host) {
    const h = await look('get_host', { host });
    const firing = (h.firingAlerts ?? []) as string[];
    return `**${h.name} is ${h.status}**, up for ${h.up}. CPU ${h.cpuPercent}%, memory ${h.memoryPercent}%, storage ${h.storagePercent}%${h.temperatureC ? `, ${h.temperatureC} °C` : ''}.\n\n${firing.length > 0 ? `It needs attention:\n\n${list(firing)}` : 'No alerts fire there.'}${h.containers ? `\n\nContainers: ${h.containers}.` : ''}`;
  }

  const o = await look('get_overview', {});
  const active = (o.activeIncidents ?? []) as Json[];
  return `**${o.hosts.online} of ${o.hosts.total} hosts are online.** ${active.length === 0 ? 'There are no open incidents.' : `${active.length} open ${active.length === 1 ? 'incident' : 'incidents'}:`}${active.length > 0 ? `\n\n${list(active.slice(0, 5).map((i) => `#${i.number} ${i.title} (${i.severity})`))}` : ''}\n\nWhat stands out:\n\n${list([`Fullest storage: ${o.busiest.storagePercent.map((s: string) => `${s}%`).join(', ')}`, `Highest CPU: ${o.busiest.cpuPercent.map((s: string) => `${s}%`).join(', ')}`, ...(o.containersNotRunning.length > 0 ? [`Containers not running or unhealthy: ${o.containersNotRunning.slice(0, 5).join(', ')}`] : []), ...(o.updates ? [`Pending updates: ${o.updates.pending}`] : [])])}`;
}
