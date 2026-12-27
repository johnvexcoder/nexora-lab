import { useMemo, useState } from 'react';
import { Box, Lock, Search, Server } from 'lucide-react';
import { QuietNote } from '@/components/alerts/parts';
import { useOperateHosts } from '@/hooks/useOperate';
import { cn } from '@/lib/utils';
import type { TerminalTarget } from '@/store/terminals';

interface Row {
  target: TerminalTarget;
  detail: string;
  allowed: boolean;
}

/** Everything a shell can be opened in: hosts, and what runs in containers on them. */
export function TargetList({ onPick, busy }: { onPick: (target: TerminalTarget) => void; busy: boolean }) {
  const { hosts, isLoading } = useOperateHosts();
  const [query, setQuery] = useState('');
  const groups = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (text: string) => words.every((w) => text.toLowerCase().includes(w));
    return hosts
      .filter((h) => h.state !== 'agentless' && h.online)
      .map((h) => {
        const host: Row = { target: { host: h.key, hostName: h.name, container: '' }, detail: h.allow.includes('terminal') ? (h.terminalUser ? `as ${h.terminalUser}` : '') : 'not allowed yet', allowed: h.allow.includes('terminal') };
        const containers = h.containers
          .filter((c) => c.running && fits(`${h.name} ${c.name}`))
          .map((c): Row => ({ target: { host: h.key, hostName: h.name, container: c.name }, detail: c.shell ? c.image : 'not allowed yet', allowed: c.shell }));
        return { key: h.key, host, rows: [...(fits(h.name) ? [host] : []), ...containers], ready: host.allowed || containers.some((c) => c.allowed) };
      })
      .filter((g) => g.rows.length > 0)
      .sort((a, b) => Number(b.ready) - Number(a.ready) || a.host.target.hostName.localeCompare(b.host.target.hostName));
  }, [hosts, query]);

  return (
    <div className="flex flex-col">
      <label className="flex h-10 items-center gap-2 border-b border-surface-border/70 px-4 text-text-muted">
        <Search className="size-3.5 shrink-0" aria-hidden="true" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a host or container" aria-label="Find a host or container" autoComplete="off" spellCheck={false} className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-hidden placeholder:text-text-faint" />
      </label>
      {groups.length === 0 ? (
        <QuietNote>{isLoading ? 'Loading…' : query ? 'Nothing by that name is online.' : 'No host with a Nexora Agent is online.'}</QuietNote>
      ) : (
        <ul className="max-h-[52dvh] overflow-y-auto py-1.5">
          {groups.flatMap((g) =>
            g.rows.map(({ target, detail, allowed }) => {
              const Icon = target.container ? Box : Server;
              return (
                <li key={`${target.host}/${target.container}`}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onPick(target)}
                    className={cn(
                      'flex h-9 w-full items-center gap-2.5 pr-4 text-left text-[13px] transition-colors hover:bg-surface-hover/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset disabled:opacity-60',
                      target.container ? 'pl-10' : 'pl-4',
                    )}
                  >
                    <Icon className="size-3.5 shrink-0 text-text-muted" aria-hidden="true" />
                    <span className={cn('shrink-0 truncate', target.container ? 'text-text-secondary' : 'font-medium text-text-primary', !allowed && 'text-text-muted')}>{target.container || target.hostName}</span>
                    {target.container && !g.rows.includes(g.host) && <span className="shrink-0 text-xs text-text-muted">on {target.hostName}</span>}
                    <span className="min-w-0 flex-1 truncate text-right text-xs text-text-muted">{detail}</span>
                    {!allowed && <Lock className="size-3 shrink-0 text-text-faint" aria-hidden="true" />}
                  </button>
                </li>
              );
            }),
          )}
        </ul>
      )}
    </div>
  );
}
