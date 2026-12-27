import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, BookOpen, Check, Copy, ExternalLink, KeyRound, Plus, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { CheckRow, FIELD, FormRow, Problem, QuietNote, ROW_BUTTON } from '@/components/alerts/parts';
import { CopyField } from '@/components/boards/CopyField';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmModal, Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useClock } from '@/hooks/useClock';
import { useProven } from '@/hooks/useProven';
import { agentSetups } from '@/lib/agents';
import { formatMoment } from '@/lib/alerts';
import { cn, relativeTime } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { ApiToken, TokenScope } from '@/types/ai';
import { Section } from './shared';

const DAYS = [
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
  { value: 365, label: 'A year' },
  { value: 0, label: 'Until deleted' },
];

/** Tokens for programs, and how to connect one's own AI agent. */
export function ApiAccess() {
  const [creating, setCreating] = useState<TokenScope[] | null>(null);
  /** Just made. It is shown here until one leaves, and nowhere after that. */
  const [fresh, setFresh] = useState<{ token: string; scopes: TokenScope[] } | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <Agents token={fresh?.scopes.includes('agent') ? fresh.token : undefined} onCreate={() => setCreating(['read', 'agent'])} />
      <Tokens onCreate={() => setCreating(['read'])} />
      <Section title="API" subtitle="For scripts, Home Assistant and whatever else you build" icon={<BookOpen className="h-4 w-4" />}>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/docs/api" className="inline-flex h-8 items-center rounded-lg border border-surface-border px-3 text-[13px] font-medium text-text-primary hover:bg-surface-hover">
            Read the documentation
          </Link>
          <a href="/api/openapi.json" target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] text-text-secondary hover:bg-surface-hover hover:text-text-primary">
            OpenAPI file <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        </div>
      </Section>
      {creating && <TokenDialog start={creating} onClose={() => setCreating(null)} onMade={setFresh} />}
    </div>
  );
}

/* ── Agents ─────────────────────────────────────────────────────────── */

function Agents({ token, onCreate }: { token?: string; onCreate: () => void }) {
  const [id, setId] = useState('claude-code');
  const setups = agentSetups(`${window.location.origin}/api/mcp`, token);
  const agent = setups.find((s) => s.id === id)!;
  const plain = window.location.protocol === 'http:' && !/^(localhost|127\.)/.test(window.location.hostname);
  return (
    <Section
      title="Connect your AI agent"
      subtitle="Your own agent looks at the lab through Nexora's MCP server, with its own login and model"
      icon={<Bot className="h-4 w-4" />}
      action={
        <Button size="sm" icon={<KeyRound />} onClick={onCreate} variant={token ? 'outline' : 'primary'}>
          {token ? 'Another token' : 'Create a token for it'}
        </Button>
      }
    >
      <div className="no-scrollbar -mx-1 overflow-x-auto px-1">
        <Segmented label="Agent" value={id} onValueChange={setId} options={setups.map((s) => ({ value: s.id, label: s.name }))} />
      </div>
      <ol className="flex flex-col gap-4">
        {agent.steps.map((s, i) => (
          <li key={i} className="flex flex-col gap-1.5">
            <p className="text-[13px] text-text-secondary">
              {s.text}
              {s.file && <code className="ml-1.5 font-mono text-xs text-text-primary">{s.file}</code>}
            </p>
            {s.code && <Snippet code={s.code} />}
          </li>
        ))}
      </ol>
      <p className="text-xs leading-relaxed text-text-muted">
        {agent.note && `${agent.note} `}
        {token ? 'The token is filled in above. Copy it now: it is not shown again.' : 'Create a token and it is filled in here.'} The agent can only look, and suggest actions that somebody approves in Nexora.
        {plain && ' This page has no HTTPS, so the token travels unencrypted. Only do that in a network you trust.'}
        {agent.docs && (
          <>
            {' '}
            <a href={agent.docs} target="_blank" rel="noopener noreferrer" className="text-text-secondary underline decoration-text-faint underline-offset-4 hover:text-text-primary">
              Documentation of {agent.name}
            </a>
          </>
        )}
      </p>
    </Section>
  );
}

export function Snippet({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy(from: HTMLElement) {
    const text = from.parentElement!.firstElementChild!;
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    try {
      // Browsers have no clipboard without HTTPS
      if (navigator.clipboard) await navigator.clipboard.writeText(code);
      else if (!document.execCommand('copy')) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      /* it is selected: Ctrl+C does it */
    }
  }
  return (
    <div className="flex items-start rounded-lg border border-surface-border bg-surface-input">
      <pre tabIndex={0} className="min-w-0 flex-1 overflow-x-auto rounded-lg px-3 py-2.5 font-mono text-xs leading-relaxed text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">{code}</pre>
      <button type="button" onClick={(e) => void copy(e.currentTarget)} aria-label={copied ? 'Copied' : 'Copy'} className={cn(ROW_BUTTON, 'm-1 shrink-0')}>
        {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

/* ── Tokens ─────────────────────────────────────────────────────────── */

function Tokens({ onCreate }: { onCreate: () => void }) {
  const has = useAuthStore((s) => s.has);
  const me = useAuthStore((s) => s.user?.username);
  const [all, setAll] = useState(false);
  const [deleting, setDeleting] = useState<ApiToken | null>(null);
  const now = useClock(30_000).getTime();
  const client = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['tokens', all], queryFn: () => endpoints.tokens.list(all) });
  const remove = useMutation({ mutationFn: (id: string) => endpoints.tokens.remove(id), onSettled: () => client.invalidateQueries({ queryKey: ['tokens'] }) });
  const labels = new Map(data?.scopes.map((s) => [s.id, s.label]));
  return (
    <Section
      title="API tokens"
      subtitle="A token can never do more than the person it belongs to"
      icon={<KeyRound className="h-4 w-4" />}
      action={
        <Button size="sm" variant="outline" icon={<Plus />} onClick={onCreate}>
          New token
        </Button>
      }
    >
      {has('users.manage') && (
        <CheckRow checked={all} onChange={setAll}>
          Show everybody&rsquo;s tokens
        </CheckRow>
      )}
      <Problem error={error ?? remove.error} />
      {!data ? (
        !error && <Skeleton className="h-16" />
      ) : data.tokens.length === 0 ? (
        <QuietNote>No tokens yet.</QuietNote>
      ) : (
        <ul className="divide-y divide-surface-border/70 rounded-xl border border-surface-border">
          {data.tokens.map((t) => {
            const over = t.expiresAt !== null && t.expiresAt <= now;
            return (
              <li key={t.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium text-text-primary">
                    <span className="wrap-anywhere">{t.name}</span>
                    <code className="font-mono text-xs font-normal text-text-muted">{t.prefix}…</code>
                    {over && <Badge tone="warn">Expired</Badge>}
                  </p>
                  <p className="mt-0.5 text-xs text-text-muted">
                    {t.scopes.map((s) => labels.get(s) ?? s).join(', ')}
                    {t.owner !== me && ` · of ${t.owner}`}
                  </p>
                  <p className="mt-0.5 text-xs text-text-muted">
                    {t.lastUsedAt ? `Used ${relativeTime(t.lastUsedAt)}${t.lastIp ? ` from ${t.lastIp}` : ''}` : 'Never used'}
                    {!over && (t.expiresAt === null ? ' · does not expire' : ` · until ${formatMoment(t.expiresAt, now)}`)}
                  </p>
                </div>
                <button type="button" onClick={() => setDeleting(t)} aria-label={`Delete ${t.name}`} className={ROW_BUTTON}>
                  <Trash2 className="size-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmModal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
        title={`Delete ${deleting?.name ?? 'token'}?`}
        description="Whatever uses it can not get in any more, from now on."
        confirmLabel="Delete token"
        busy={remove.isPending}
      />
    </Section>
  );
}

function TokenDialog({ start, onClose, onMade }: { start: TokenScope[]; onClose: () => void; onMade: (made: { token: string; scopes: TokenScope[] }) => void }) {
  const [name, setName] = useState(start.includes('agent') ? 'My AI agent' : '');
  const [scopes, setScopes] = useState<TokenScope[]>(start);
  const [days, setDays] = useState(90);
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: ['tokens', false], queryFn: () => endpoints.tokens.list() });
  const { proven, dialog } = useProven('Asked before a token is created');
  const create = useMutation({
    mutationFn: () => proven(() => endpoints.tokens.create({ name: name.trim(), scopes, days: days || null })),
    onSuccess: ({ token }) => {
      onMade({ token, scopes });
      void client.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  const made = create.data?.token;

  function toggle(id: TokenScope, on: boolean) {
    // An agent that sees nothing would be no use
    if (on) setScopes(id === 'agent' ? [...new Set<TokenScope>([...scopes, 'read', 'agent'])] : [...scopes, id]);
    else setScopes(scopes.filter((s) => s !== id && !(id === 'read' && s === 'agent')));
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim() && scopes.length > 0 && !create.isPending) create.mutate();
  }

  if (made) {
    return (
      <Modal open onClose={onClose} title="Your new token" icon={<KeyRound className="size-4" />} footer={<Button onClick={onClose}>Done</Button>}>
        <div className="flex flex-col gap-3">
          <p className="text-[13px] text-text-secondary">Copy it now. Nexora keeps only a fingerprint of it and can not show it again.</p>
          <CopyField value={made} label="Token" />
          {scopes.includes('agent') && <p className="text-xs text-text-muted">It is also filled in under &ldquo;Connect your AI agent&rdquo; until you leave this page.</p>}
        </div>
      </Modal>
    );
  }
  return (
    <>
      <Modal
        open
        onClose={onClose}
        title="New token"
        icon={<KeyRound className="size-4" />}
        busy={create.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={onClose} disabled={create.isPending}>
              Cancel
            </Button>
            <Button type="submit" form="api-token" disabled={!name.trim() || scopes.length === 0 || create.isPending}>
              Create token
            </Button>
          </>
        }
      >
        <form id="api-token" onSubmit={submit} className="flex flex-col gap-4" autoComplete="off">
          <FormRow label="Name" hint="What uses it, so that you know which one to delete later">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required placeholder="Home Assistant" className={FIELD} />
          </FormRow>
          <FormRow label="It may" group>
            <div className="flex flex-col gap-2.5">
              {data?.scopes
                .filter((s) => s.available)
                .map((s) => (
                  <CheckRow key={s.id} checked={scopes.includes(s.id)} onChange={(on) => toggle(s.id, on)} hint={s.description}>
                    {s.label}
                  </CheckRow>
                )) ?? <Skeleton className="h-40" />}
            </div>
          </FormRow>
          <FormRow label="Valid for" group>
            <Segmented label="Valid for" value={String(days)} onValueChange={(v) => setDays(Number(v))} options={DAYS.map((d) => ({ value: String(d.value), label: d.label }))} className="self-start" />
          </FormRow>
          <Problem error={create.error} />
        </form>
      </Modal>
      {dialog}
    </>
  );
}
