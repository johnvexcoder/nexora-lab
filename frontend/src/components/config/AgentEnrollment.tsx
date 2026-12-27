import { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Ticket, Plus, Trash2, ShieldCheck, Check, Copy, X, Info } from 'lucide-react';
import { api, ApiError, BACKEND_URL } from '@/api/client';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Modal, ConfirmModal } from '@/components/ui/Modal';
import { Field, Input, Select } from '@/components/ui/forms';
import { cn } from '@/lib/utils';

export interface AgentPki {
  caFingerprint: string;
  caExpiresAt: number;
  clientCertDays: number;
  mtlsPort: number;
  mtlsUrl: string;
  serverName: string;
  mtlsEnabled: boolean;
}

interface EnrollmentToken {
  id: string;
  label: string;
  max_uses: number;
  uses: number;
  expires_at: number;
  created_by: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  status: 'active' | 'expired' | 'used' | 'revoked';
}

export const GET_SH = 'https://github.com/johnvexcoder/nexora-agent/releases/latest/download/get.sh';

const TTL_OPTIONS = [
  { minutes: 15, label: '15 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 1440, label: '24 hours' },
  { minutes: 10080, label: '7 days' },
];

const STATUS_TONE: Record<EnrollmentToken['status'], 'success' | 'neutral' | 'warn' | 'crit'> = {
  active: 'success',
  used: 'neutral',
  expired: 'warn',
  revoked: 'crit',
};

/** The Core API URL agents should use, as seen from this browser. */
function dashboardApiUrl(): string {
  const u = new URL(BACKEND_URL, window.location.origin);
  return u.href.replace(/\/+$/, '');
}

function isPlainHttpLan(apiUrl: string): boolean {
  const u = new URL(apiUrl);
  return u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

function relative(ts: number): string {
  const diff = ts - Date.now();
  const abs = Math.abs(diff);
  const unit = abs < 3_600_000 ? [60_000, 'm'] : abs < 86_400_000 ? [3_600_000, 'h'] : [86_400_000, 'd'];
  const n = Math.max(1, Math.round(abs / (unit[0] as number)));
  return diff >= 0 ? `in ${n}${unit[1]}` : `${n}${unit[1]} ago`;
}

export function mtlsEndpoint(pki: AgentPki | null): string {
  if (!pki || !pki.mtlsEnabled || !pki.mtlsPort) return '';
  if (pki.mtlsUrl) return pki.mtlsUrl;
  return `https://${new URL(dashboardApiUrl()).hostname}:${pki.mtlsPort}`;
}

/**
 * Enrollment tokens: one-time join codes an agent trades for a client
 * certificate and API key. The secret part is shown once, at creation.
 */
export function AgentEnrollment({ pki, canManage, onEnrolled }: { pki: AgentPki | null; canManage: boolean; onEnrolled: () => void }) {
  const [tokens, setTokens] = useState<EnrollmentToken[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [label, setLabel] = useState('');
  const [ttl, setTtl] = useState(60);
  const [maxUses, setMaxUses] = useState(1);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ token: string; label: string; expiresAt: number; maxUses: number } | null>(null);
  const [revoking, setRevoking] = useState<EnrollmentToken | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ tokens: EnrollmentToken[] }>('/admin/agents/enrollment-tokens');
      setTokens(res.tokens);
    } catch {
      /* no permission */
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Refresh while a token is waiting to be used, so "1/1 used" shows up.
  useEffect(() => {
    if (!tokens.some((t) => t.status === 'active')) return;
    const id = setInterval(() => { void load(); onEnrolled(); }, 10_000);
    return () => clearInterval(id);
  }, [tokens, load, onEnrolled]);

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const res = await api.post<{ token: string; label: string; expires_at: number; max_uses: number }>(
        '/admin/agents/enrollment-tokens',
        { label: label.trim(), ttlMinutes: ttl, maxUses },
      );
      setCreated({ token: res.token, label: res.label, expiresAt: res.expires_at, maxUses: res.max_uses });
      setShowCreate(false);
      setLabel('');
      void load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not create the token');
    } finally {
      setCreating(false);
    }
  };

  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    try {
      await api.delete(`/admin/agents/enrollment-tokens/${revoking.id}`);
      if (created?.token.startsWith(`nxe_${revoking.id}.`)) setCreated(null);
      setRevoking(null);
      void load();
    } finally {
      setBusy(false);
    }
  };

  const visible = showAll ? tokens : tokens.filter((t) => t.status === 'active');
  const endpoint = mtlsEndpoint(pki);

  return (
    <div className="card space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
            <Ticket className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-bold text-text-primary">Enroll a host</div>
            <p className="mt-0.5 max-w-xl text-xs text-text-muted">
              Create a one-time token and run the install command on the host. The agent makes its own key pair and
              receives a client certificate, so after enrollment it authenticates with mutual TLS.
            </p>
          </div>
        </div>
        {canManage && (
          <Button size="sm" onClick={() => { setError(null); setShowCreate(true); }}>
            <Plus className="h-3.5 w-3.5" /> New token
          </Button>
        )}
      </div>

      <AnimatePresence>
        {created && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="rounded-xl border border-success/25 bg-success/5 p-4"
          >
            <TokenReveal created={created} onClose={() => setCreated(null)} />
          </motion.div>
        )}
      </AnimatePresence>

      {tokens.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              {showAll ? 'Recent tokens' : 'Active tokens'}
            </span>
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="cursor-pointer text-[11px] text-text-muted hover:text-text-primary"
            >
              {showAll ? 'Show active only' : `Show all (${tokens.length})`}
            </button>
          </div>
          {visible.length === 0 ? (
            <div className="text-xs text-text-muted">No active tokens.</div>
          ) : (
            visible.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-surface-border/70 px-3 py-2 text-xs">
                <span className="font-mono text-text-secondary">nxe_{t.id}</span>
                <span className="text-text-primary">{t.label || <span className="text-text-muted">No label</span>}</span>
                <Badge tone={STATUS_TONE[t.status]} size="sm">{t.status}</Badge>
                <span className="text-text-muted">{t.uses}/{t.max_uses} used</span>
                <span className="text-text-muted">
                  {t.status === 'active' ? `expires ${relative(t.expires_at)}` : t.revoked_at ? `revoked ${relative(t.revoked_at)}` : `ended ${relative(t.expires_at)}`}
                </span>
                <span className="text-text-muted">by {t.created_by}</span>
                {canManage && t.status === 'active' && (
                  <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setRevoking(t)} aria-label={`Revoke token ${t.id}`}>
                    <Trash2 className="text-crit" /> Revoke
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {pki && (
        <div className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-surface-border/70 pt-3 text-[11px] text-text-muted">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-accent" />
            mTLS listener:{' '}
            {endpoint ? <span className="font-mono text-text-secondary">{endpoint}</span> : <span className="text-warn">disabled (agents use their API key)</span>}
          </span>
          <span className="min-w-0">
            Agent CA (SHA-256):{' '}
            <span className="font-mono break-all text-text-secondary">{pki.caFingerprint}</span>
          </span>
          <span>Certificates last {pki.clientCertDays} days and renew automatically.</span>
        </div>
      )}

      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        title="New enrollment token"
        subtitle="Anyone with the token can join a host until it expires or is used up."
        busy={creating}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setShowCreate(false)} disabled={creating}>Cancel</Button>
            <Button size="sm" onClick={() => void create()} disabled={creating}>
              {creating ? 'Creating…' : 'Create token'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Label" hint="Optional. Shown in this list and the audit log.">
            <Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Rack 2 VMs" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Expires after">
              <Select value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                {TTL_OPTIONS.map((o) => <option key={o.minutes} value={o.minutes}>{o.label}</option>)}
              </Select>
            </Field>
            <Field label="Hosts it can enroll" hint="Use more than one for a batch of hosts.">
              <Input type="number" min={1} max={1000} value={maxUses} onChange={(e) => setMaxUses(Math.max(1, Math.min(1000, Math.floor(Number(e.target.value) || 1))))} />
            </Field>
          </div>
          {error && <div className="rounded-lg border border-crit/25 bg-crit/5 px-3 py-2 text-xs text-crit">{error}</div>}
        </div>
      </Modal>

      <ConfirmModal
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={revoke}
        busy={busy}
        title="Revoke this token?"
        description="Hosts that haven't enrolled with it yet won't be able to. Hosts already enrolled keep working."
        confirmLabel="Revoke"
      />
    </div>
  );
}

function TokenReveal({ created, onClose }: { created: { token: string; label: string; expiresAt: number; maxUses: number }; onClose: () => void }) {
  const apiUrl = dashboardApiUrl();
  const insecure = isPlainHttpLan(apiUrl);
  const flag = insecure ? ' --allow-insecure-http' : '';
  const [logs, setLogs] = useState(false);
  const install = `curl -fsSL ${GET_SH} \\\n  | sudo sh -s -- --dashboard-url ${apiUrl}${flag}${logs ? ' --logs' : ''}`;
  const manual = `sudo nexora-agent enroll --url ${apiUrl}${flag}\nsudo systemctl restart nexora-agent`;
  const [tab, setTab] = useState<'install' | 'manual'>('install');

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-success">Token created{created.label ? `: ${created.label}` : ''}</div>
          <p className="mt-1 text-xs text-text-muted">
            Copy it now. It won't be shown again. It enrolls {created.maxUses === 1 ? 'one host' : `up to ${created.maxUses} hosts`} and
            expires {relative(created.expiresAt)}.
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Dismiss" className="cursor-pointer text-text-muted hover:text-text-primary">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-3 flex gap-1 rounded-lg bg-overlay/5 p-0.5 text-xs">
        {([['install', 'Install and enroll'], ['manual', 'Agent already installed']] as const).map(([id, text]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn('cursor-pointer rounded-md px-3 py-1.5 font-semibold transition-colors', tab === id ? 'bg-accent/15 text-accent' : 'text-text-muted hover:text-text-primary')}
          >
            {text}
          </button>
        ))}
      </div>
      <div className="mt-2">
        <p className="mb-1 text-xs text-text-secondary">1. Run this on the host</p>
        <CopyBlock text={tab === 'install' ? install : manual} />
        <p className="mb-1 mt-3 text-xs text-text-secondary">2. Paste the token when it asks. It stays hidden while you do.</p>
        <CopyBlock text={created.token} />
      </div>
      {tab === 'install' && (
        <label className="mt-2 flex cursor-pointer items-start gap-2 text-xs text-text-secondary">
          <input type="checkbox" checked={logs} onChange={(e) => setLogs(e.target.checked)} className="mt-0.5 accent-accent" />
          <span>
            Send its logs
            <span className="block text-[11px] text-text-muted">
              The system journal, searchable on the Logs page. Logs can contain personal data and secrets. For container logs
              also add <code>--docker</code>, which gives the agent root-equivalent access to Docker.
            </span>
          </span>
        </label>
      )}
      {insecure && (
        <p className="mt-2 flex items-start gap-1.5 text-[11px] text-warn">
          <Info className="mt-px h-3.5 w-3.5 shrink-0" />
          This dashboard is served over plain HTTP, so the command allows it. The token itself never crosses the network,
          and the API key comes back sealed, but HTTPS is still recommended.
        </p>
      )}
    </div>
  );
}

export function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="group relative">
      <pre className="overflow-x-auto rounded-lg bg-surface-input p-3 pr-10 font-mono text-[11px] whitespace-pre-wrap break-all text-text-primary select-all">
        {text}
      </pre>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label="Copy"
        className="absolute top-2 right-2 cursor-pointer rounded-md p-1 text-text-muted transition-colors hover:text-text-primary"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}
