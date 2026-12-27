import { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Server,
  Plus,
  Trash2,
  RefreshCw,
  Copy,
  Check,
  Key,
  Clock,
  BookOpen,
  ExternalLink,
  X,
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Radio,
  Lock,
} from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { StatusDot } from '@/components/ui/Status';
import { ConfirmModal } from '@/components/ui/Modal';
import { Tooltip } from '@/components/ui/primitives';
import { useAuthStore } from '@/store/auth';
import { cn } from '@/lib/utils';
import type { OperatorInfo } from '@/types/operate';
import { AgentEnrollment, type AgentPki } from './AgentEnrollment';
import { AgentOperator } from './AgentOperator';

interface Agent {
  id: string;
  host_id: string;
  host_name: string;
  ip: string;
  api_key_prefix: string;
  os: string;
  cpu_cores: number;
  ram_total_gb: number;
  host_type: string;
  cpu_usage: number;
  ram_used_gb: number;
  disk_used_gb: number;
  disk_total_gb: number;
  net_down_mbps: number;
  net_up_mbps: number;
  uptime_seconds: number;
  temp_c: number | null;
  load_1: number;
  containers_json: string;
  status: string;
  last_report_at: number | null;
  /** A place another agent holds already. */
  claims?: { name: string; heldBy: string } | null;
  created_at: number;
  cert_fingerprint: string | null;
  cert_expires_at: number | null;
  enrolled_at: number | null;
  require_mtls: number;
  rotate_requested_at: number | null;
  last_auth: 'mtls' | 'key' | null;
  last_transport: 'stream' | 'http' | null;
  stream?: { connected: boolean; auth: 'mtls' | 'key' | null; since: number | null };
  operator?: OperatorInfo;
}

type PendingAction =
  | { kind: 'rotate-cert'; agent: Agent }
  | { kind: 'require-mtls'; agent: Agent; required: boolean }
  | { kind: 'rotate-key'; agent: Agent }
  | { kind: 'delete'; agent: Agent };

const DAY = 86_400_000;

function daysUntil(ts: number | null): number | null {
  return ts ? Math.floor((ts - Date.now()) / DAY) : null;
}

function SecurityBadges({ agent }: { agent: Agent }) {
  const auth = agent.stream?.connected ? agent.stream.auth : agent.last_auth;
  const certDays = daysUntil(agent.cert_expires_at);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {auth === 'mtls' ? (
        <Tooltip content="Authenticated with its client certificate">
          <span><Badge tone="success" size="sm"><ShieldCheck className="h-3 w-3" /> mTLS</Badge></span>
        </Tooltip>
      ) : auth === 'key' ? (
        <Tooltip content={agent.cert_fingerprint ? 'Has a certificate but is using its API key: the mTLS listener may be unreachable from this host' : 'Authenticates with its API key only'}>
          <span><Badge tone={agent.cert_fingerprint ? 'warn' : 'neutral'} size="sm"><KeyRound className="h-3 w-3" /> API key</Badge></span>
        </Tooltip>
      ) : null}
      {agent.stream?.connected ? (
        <Tooltip content={`Persistent connection open${agent.stream.since ? ` since ${new Date(agent.stream.since).toLocaleString()}` : ''}`}>
          <span><Badge tone="accent" size="sm"><Radio className="h-3 w-3" /> Live</Badge></span>
        </Tooltip>
      ) : agent.last_transport === 'http' ? (
        <Tooltip content="Reports over HTTP polling">
          <span><Badge tone="neutral" size="sm">HTTP</Badge></span>
        </Tooltip>
      ) : null}
      {certDays !== null && (
        <Tooltip content={`Client certificate ${agent.cert_fingerprint?.slice(0, 23)}… expires ${new Date(agent.cert_expires_at!).toLocaleDateString()}`}>
          <span>
            <Badge tone={certDays < 0 ? 'crit' : certDays < 14 ? 'warn' : 'neutral'} size="sm">
              {certDays < 0 ? 'Certificate expired' : `Cert ${certDays}d`}
            </Badge>
          </span>
        </Tooltip>
      )}
      {agent.require_mtls === 1 && (
        <Tooltip content="The API key alone is refused: this agent must use its certificate">
          <span><Badge tone="info" size="sm"><Lock className="h-3 w-3" /> mTLS required</Badge></span>
        </Tooltip>
      )}
      {agent.rotate_requested_at && (
        <Tooltip content="Waiting for the agent to fetch a new certificate">
          <span><Badge tone="warn" size="sm">Rotation pending</Badge></span>
        </Tooltip>
      )}
    </div>
  );
}

function timeAgo(ts: number | null): string {
  if (!ts) return 'Never';
  const diff = Date.now() - ts;
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

function formatBytes(gb: number): string {
  if (gb < 1) return `${Math.round(gb * 1024)} MB`;
  return `${gb.toFixed(1)} GB`;
}

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const OS_TABS = [
  { id: 'proxmox', label: 'Proxmox' },
  { id: 'debian', label: 'Debian' },
  { id: 'ubuntu', label: 'Ubuntu' },
  { id: 'fedora', label: 'Fedora' },
  { id: 'others', label: 'Docker' },
] as const;

export function AgentManager() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [installGuideTarget, setInstallGuideTarget] = useState<{ hostName: string; hostId: string; ip: string; apiKeyPrefix: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [newHostId, setNewHostId] = useState('');
  const [newHostName, setNewHostName] = useState('');
  const [creating, setCreating] = useState(false);
  const [installTab, setInstallTab] = useState('proxmox');
  const [justCreated, setJustCreated] = useState<{ agent: Agent; apiKey: string } | null>(null);
  const [rotatedKey, setRotatedKey] = useState<{ hostName: string; apiKey: string; certificateRevoked: boolean } | null>(null);
  const [pki, setPki] = useState<AgentPki | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'crit'; text: string } | null>(null);
  const canManage = useAuthStore((s) => s.has('settings.manage'));

  const fetchAgents = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.get<{ agents: Agent[] }>('/admin/agents');
      setAgents(res.agents);
    } catch {
      // access denied or not configured
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void fetchAgents(); }, [fetchAgents]);
  useEffect(() => {
    api.get<AgentPki>('/admin/agents/pki').then(setPki).catch(() => setPki(null));
  }, []);
  const refreshQuietly = useCallback(() => {
    api.get<{ agents: Agent[] }>('/admin/agents').then((r) => setAgents(r.agents)).catch(() => {});
  }, []);

  const openInstallGuide = (target: { hostName: string; hostId: string; ip: string; apiKeyPrefix: string } | null) => {
    setInstallGuideTarget(target);
    setShowInstallGuide(true);
  };

  const createAgent = async () => {
    if (!newHostId.trim() || !newHostName.trim()) return;
    setCreating(true);
    try {
      const res = await api.post<{ agentId: string; hostId: string; hostName: string; apiKey: string }>(
        '/admin/agents',
        { hostId: newHostId.trim(), hostName: newHostName.trim() },
      );
      setJustCreated({
        agent: {
          id: res.agentId,
          host_id: res.hostId,
          host_name: res.hostName,
          api_key_prefix: res.apiKey.slice(0, 12),
          ip: '',
          os: '',
          cpu_cores: 0,
          ram_total_gb: 0,
          host_type: 'unknown',
          cpu_usage: 0,
          ram_used_gb: 0,
          disk_used_gb: 0,
          disk_total_gb: 0,
          net_down_mbps: 0,
          net_up_mbps: 0,
          uptime_seconds: 0,
          temp_c: null,
          load_1: 0,
          containers_json: '[]',
          status: 'pending',
          last_report_at: null,
          created_at: Date.now(),
          cert_fingerprint: null,
          cert_expires_at: null,
          enrolled_at: null,
          require_mtls: 0,
          rotate_requested_at: null,
          last_auth: null,
          last_transport: null,
        },
        apiKey: res.apiKey,
      });
      setNewHostId('');
      setNewHostName('');
      setShowCreate(false);
      void fetchAgents();
    } catch {
      // handled by api
    } finally {
      setCreating(false);
    }
  };

  const runPending = async () => {
    if (!pending) return;
    setActionBusy(true);
    const { agent } = pending;
    try {
      switch (pending.kind) {
        case 'delete':
          await api.delete(`/admin/agents/${agent.id}`);
          setNotice({ tone: 'success', text: `${agent.host_name} deleted. Its key and certificate no longer work.` });
          break;
        case 'rotate-key': {
          const res = await api.post<{ apiKey: string; certificateRevoked?: boolean }>(`/admin/agents/${agent.id}/rotate-key`);
          setRotatedKey({ hostName: agent.host_name, apiKey: res.apiKey, certificateRevoked: res.certificateRevoked === true });
          break;
        }
        case 'rotate-cert': {
          const res = await api.post<{ delivered: boolean }>(`/admin/agents/${agent.id}/rotate-certificate`);
          setNotice({
            tone: 'success',
            text: res.delivered
              ? `${agent.host_name} was told to fetch a new certificate now.`
              : `${agent.host_name} will fetch a new certificate with its next report.`,
          });
          break;
        }
        case 'require-mtls':
          await api.put(`/admin/agents/${agent.id}/require-mtls`, { required: pending.required });
          setNotice({
            tone: 'success',
            text: pending.required
              ? `${agent.host_name} must now use its certificate. Its API key alone is refused.`
              : `${agent.host_name} may use its API key again.`,
          });
          break;
      }
      setPending(null);
      void fetchAgents();
    } catch (e) {
      setNotice({ tone: 'crit', text: e instanceof ApiError ? e.message.replace(/_/g, ' ') : 'The action failed' });
      setPending(null);
    } finally {
      setActionBusy(false);
    }
  };

  const copyToClipboard = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(text);
    setTimeout(() => setCopiedKey(null), 3000);
  };


  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-display text-base font-bold text-text-primary">Agents</h3>
          <p className="mt-0.5 text-xs text-text-muted">Remote hosts reporting metrics via the Nexora Agent</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => openInstallGuide(null)}>
            <BookOpen className="h-3.5 w-3.5" /> Installation Guide
          </Button>
          <Button variant="ghost" size="sm" aria-label="Refresh" onClick={() => void fetchAgents()}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" onClick={() => setShowCreate(true)}>
            <Plus className="h-3.5 w-3.5" /> New Agent
          </Button>
        </div>
      </div>

      <AgentEnrollment pki={pki} canManage={canManage} onEnrolled={refreshQuietly} />

      <AnimatePresence>
        {notice && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            role="status"
            className={cn(
              'flex items-start justify-between gap-3 rounded-xl border p-3 text-xs',
              notice.tone === 'success' ? 'border-success/25 bg-success/5 text-success' : 'border-crit/25 bg-crit/5 text-crit',
            )}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="cursor-pointer opacity-70 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {rotatedKey && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="rounded-xl border border-warn/25 bg-warn/5 p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-warn">New API key for {rotatedKey.hostName}</div>
                <p className="mt-1 text-xs text-text-muted">
                  The old key stopped working. Put this one in the agent's key file and restart it. It won't be shown again.{' '}
                  {rotatedKey.certificateRevoked
                    ? 'Its certificate came from the old key, so it was revoked too; the agent requests a new one with the new key.'
                    : 'An enrolled agent keeps reporting with its certificate meanwhile.'}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="rounded-lg bg-surface px-3 py-1.5 font-mono text-xs break-all text-text-primary select-all">{rotatedKey.apiKey}</code>
                  <Button variant="ghost" size="sm" onClick={() => void copyToClipboard(rotatedKey.apiKey)} aria-label="Copy key">
                    {copiedKey === rotatedKey.apiKey ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  </Button>
                </div>
              </div>
              <button type="button" onClick={() => setRotatedKey(null)} aria-label="Dismiss" className="cursor-pointer text-text-muted hover:text-text-primary">
                <X className="h-4 w-4" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Just-created banner with API key */}
      <AnimatePresence>
        {justCreated && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="rounded-xl border border-success/25 bg-success/5 p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-success">Agent created successfully</div>
                <p className="mt-1 text-xs text-text-muted">
                  Copy this API key now — it will not be shown again.
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="rounded-lg bg-surface px-3 py-1.5 text-xs font-mono text-text-primary select-all">
                    {justCreated.apiKey}
                  </code>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void copyToClipboard(justCreated.apiKey)}
                  >
                    {copiedKey === justCreated.apiKey ? (
                      <Check className="h-3.5 w-3.5 text-success" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
              </div>
              <button type="button" aria-label="Close" onClick={() => setJustCreated(null)} className="text-text-muted hover:text-text-primary">
                <X className="h-4 w-4" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Agent list */}
      {loading ? (
        <div className="py-8 text-center text-sm text-text-muted">Loading agents…</div>
      ) : agents.length === 0 ? (
        <div className="card flex flex-col items-center gap-4 py-12 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 text-accent">
            <Server className="h-7 w-7" />
          </div>
          <div>
            <div className="text-sm font-bold text-text-primary">No agents registered yet</div>
            <p className="mt-1.5 max-w-sm text-xs text-text-muted">
              Agents run on remote VMs to report CPU, RAM, disk, network and container metrics back to this dashboard.
              Follow the Installation Guide to get started.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => openInstallGuide(null)}>
              <BookOpen className="h-3.5 w-3.5" /> Installation Guide
            </Button>
            <Button size="sm" onClick={() => setShowCreate(true)}>
              <Plus className="h-3.5 w-3.5" /> Create Agent
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-3">
          {agents.map((agent) => {
            const containers = (() => {
              try { return JSON.parse(agent.containers_json) as Array<{ name: string; running: boolean }>; }
              catch { return []; }
            })();
            const runningCt = containers.filter((c) => c.running).length;

            return (
              <motion.div
                key={agent.id}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                className="card p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-surface-border bg-surface-elevated text-lg">
                      {agent.host_type === 'hypervisor' ? '🖥️' : agent.host_type === 'vm' ? '📦' : '🔧'}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-text-primary">{agent.host_name}</span>
                        <StatusDot status={agent.status === 'online' ? 'online' : agent.status === 'pending' ? 'degraded' : 'offline'} pulse={agent.status === 'online'} />
                        <Badge tone={agent.status === 'online' ? 'success' : agent.status === 'pending' ? 'warn' : 'neutral'}>
                          {agent.status}
                        </Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-muted">
                        <span className="font-mono">{agent.host_id}</span>
                        {agent.ip && <span>{agent.ip}</span>}
                        {agent.os && <span>{agent.os}</span>}
                        {agent.host_type !== 'unknown' && <Badge tone="neutral">{agent.host_type}</Badge>}
                        <span className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          Last report {timeAgo(agent.last_report_at)}
                        </span>
                      </div>
                      <SecurityBadges agent={agent} />
                      {agent.claims && (
                        <p className="mt-2 max-w-xl rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-xs leading-relaxed text-text-secondary">
                          It says it runs on {agent.claims.name}, which belongs to {agent.claims.heldBy} already, so Nexora shows it on its own. If you set up that host again, remove {agent.claims.heldBy}. If not, find out why.
                        </p>
                      )}
                      {agent.status === 'online' && (
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-text-secondary">
                          <span>CPU {agent.cpu_usage.toFixed(1)}%</span>
                          <span>RAM {formatBytes(agent.ram_used_gb)}/{formatBytes(agent.ram_total_gb)}</span>
                          <span>Disk {formatBytes(agent.disk_used_gb)}/{formatBytes(agent.disk_total_gb)}</span>
                          <span>Load {agent.load_1.toFixed(1)}</span>
                          {agent.temp_c != null && <span>{agent.temp_c}°C</span>}
                          {runningCt > 0 && <span>{runningCt} CTs</span>}
                          <span>Up {formatUptime(agent.uptime_seconds)}</span>
                        </div>
                      )}
                      {agent.operator && agent.status !== 'pending' && <AgentOperator agentId={agent.id} info={agent.operator} canManage={canManage} onChanged={refreshQuietly} />}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      title="Installation Guide"
                      onClick={() => openInstallGuide({
                        hostName: agent.host_name,
                        hostId: agent.host_id,
                        ip: agent.ip,
                        apiKeyPrefix: agent.api_key_prefix,
                      })}
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                    </Button>
                    {canManage && agent.cert_fingerprint && (
                      <>
                        <Tooltip content="Issue a new client certificate">
                          <Button variant="ghost" size="sm" aria-label="Rotate certificate" onClick={() => setPending({ kind: 'rotate-cert', agent })}>
                            <RefreshCw className="h-3.5 w-3.5" />
                          </Button>
                        </Tooltip>
                        <Tooltip content={agent.require_mtls ? 'Allow the API key again' : 'Require mTLS (refuse the API key alone)'}>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={agent.require_mtls ? 'Allow API key' : 'Require mTLS'}
                            aria-pressed={agent.require_mtls === 1}
                            onClick={() => setPending({ kind: 'require-mtls', agent, required: agent.require_mtls !== 1 })}
                          >
                            {agent.require_mtls ? <Lock className="h-3.5 w-3.5 text-info" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                          </Button>
                        </Tooltip>
                      </>
                    )}
                    {canManage && (
                      <>
                        <Tooltip content="Rotate the API key">
                          <Button variant="ghost" size="sm" aria-label="Rotate API key" onClick={() => setPending({ kind: 'rotate-key', agent })}>
                            <Key className="h-3.5 w-3.5" />
                          </Button>
                        </Tooltip>
                        <Tooltip content="Delete agent">
                          <Button variant="ghost" size="sm" aria-label="Delete agent" onClick={() => setPending({ kind: 'delete', agent })}>
                            <Trash2 className="h-3.5 w-3.5 text-crit" />
                          </Button>
                        </Tooltip>
                      </>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={runPending}
        busy={actionBusy}
        tone={pending?.kind === 'delete' || pending?.kind === 'rotate-key' ? 'danger' : 'warning'}
        title={
          pending?.kind === 'delete' ? `Delete ${pending.agent.host_name}?`
            : pending?.kind === 'rotate-key' ? `Rotate the API key of ${pending.agent.host_name}?`
              : pending?.kind === 'rotate-cert' ? `Rotate the certificate of ${pending.agent.host_name}?`
                : pending?.kind === 'require-mtls' && pending.required ? `Require mTLS for ${pending.agent.host_name}?`
                  : `Allow the API key for ${pending?.agent.host_name ?? 'this agent'}?`
        }
        description={
          pending?.kind === 'delete' ? 'It stops reporting at once: its API key and certificate are revoked and its live connection is closed.'
            : pending?.kind === 'rotate-key' ? 'The current key stops working immediately, and so does a certificate the agent obtained with it (enrolled certificates stay). You will need to put the new key on the host.'
              : pending?.kind === 'rotate-cert' ? 'The agent generates a new key pair and fetches a new certificate. Its current certificate stays valid until the new one is first used.'
                : pending?.kind === 'require-mtls' && pending.required ? 'Requests that carry only the API key will be refused. If the host can\'t reach the mTLS listener, it will stop reporting.'
                  : 'An agent that can’t reach the mTLS listener may use its API key. Over plain HTTP it stops doing that once mTLS has worked.'
        }
        confirmLabel={
          pending?.kind === 'delete' ? 'Delete' : pending?.kind === 'rotate-key' ? 'Rotate key' : pending?.kind === 'rotate-cert' ? 'Rotate certificate' : pending?.kind === 'require-mtls' && pending.required ? 'Require mTLS' : 'Allow API key'
        }
      />

      {/* Create agent dialog */}
      <AnimatePresence>
        {showCreate && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            onClick={() => setShowCreate(false)}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-md rounded-2xl border border-surface-border bg-surface p-6 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="font-display text-base font-bold text-text-primary">Create New Agent</h3>
              <p className="mt-1 text-xs text-text-muted">
                Assign a unique host ID and display name. The API key will be shown once after creation.
              </p>
              <div className="mt-4 space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-text-secondary">Host ID</label>
                  <input
                    type="text"
                    value={newHostId}
                    onChange={(e) => setNewHostId(e.target.value)}
                    placeholder="e.g. vm-jellyfin"
                    className="w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-text-secondary">Display Name</label>
                  <input
                    type="text"
                    value={newHostName}
                    onChange={(e) => setNewHostName(e.target.value)}
                    placeholder="e.g. Jellyfin Server"
                    className="w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-hidden"
                  />
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setShowCreate(false)}>Cancel</Button>
                <Button size="sm" onClick={() => void createAgent()} disabled={creating || !newHostId.trim() || !newHostName.trim()}>
                  {creating ? 'Creating…' : 'Create Agent'}
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Installation Guide dialog */}
      <AnimatePresence>
        {showInstallGuide && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            onClick={() => setShowInstallGuide(false)}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl border border-surface-border bg-surface p-6 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="font-display text-base font-bold text-text-primary">Installation Guide</h3>
                  <p className="mt-0.5 text-xs text-text-muted">
                    {installGuideTarget
                      ? <>Deploy the Nexora Agent on <b>{installGuideTarget.hostName}</b></>
                      : <>Install the Nexora Agent on any remote server or VM</>
                    }
                  </p>
                </div>
                <button type="button" aria-label="Close" onClick={() => setShowInstallGuide(false)} className="text-text-muted hover:text-text-primary">
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* OS tabs */}
              <div className="mt-4 flex flex-wrap gap-1 rounded-lg bg-overlay/5 p-0.5">
                {OS_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setInstallTab(tab.id)}
                    className={cn(
                      'rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                      installTab === tab.id
                        ? 'bg-accent/15 text-accent'
                        : 'text-text-muted hover:text-text-primary',
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="mt-4 space-y-3">
                <InstallStep num={1} title="Create an enrollment token">
                  <p className="text-xs text-text-muted">
                    Use <b>New token</b> under “Enroll a host”. One token can enroll one host, or a batch if you raise its use count.
                  </p>
                </InstallStep>
                <InstallStep num={2} title={installTab === 'others' ? 'Run the agent container' : 'Install and enroll'}>
                  {installTab === 'others' ? (
                    <>
                      <CodeBlock>{`git clone https://github.com/johnvexcoder/nexora-agent.git && cd nexora-agent
mkdir -p secrets && printf '%s\\n' 'hl_YOUR_KEY' > secrets/agent-api-key && chmod 600 secrets/agent-api-key
DASHBOARD_URL=https://YOUR_DASHBOARD/api docker compose up -d --build`}</CodeBlock>
                      <p className="text-xs text-text-muted">
                        The container uses an API key: create one with <b>New Agent</b>. Token enrollment and mTLS need the native
                        agent (the other tabs).
                      </p>
                    </>
                  ) : (
                    <>
                      <CodeBlock>{`curl -fsSL https://github.com/johnvexcoder/nexora-agent/releases/latest/download/get.sh \
  | sudo sh -s -- --dashboard-url https://YOUR_DASHBOARD/api`}</CodeBlock>
                      <p className="text-xs text-text-muted">
                        It asks for the token. The token panel shows this command with your address. On a plain-HTTP LAN dashboard add <code>--allow-insecure-http</code>.
                        {installTab === 'proxmox' && ' On Proxmox VE, run it on the node itself to report VMs and containers.'}
                      </p>
                    </>
                  )}
                </InstallStep>
                <InstallStep num={3} title="Open the mTLS port">
                  <p className="text-xs text-text-muted">
                    Agents prefer the mTLS listener (port 4443 by default; publish it with AGENT_TLS_BIND_ADDRESS). If it can't be
                    reached they use the API key, so enrollment still works. Once mTLS has worked they don't go back to the key over
                    plain HTTP, so keep the port open.
                  </p>
                </InstallStep>
                <InstallStep num={4} title="Verify">
                  <p className="text-xs text-text-muted">
                    The host appears here with an <b>mTLS</b> and <b>Live</b> badge. On the host, <code>nexora-agent diagnose</code> checks the
                    certificate and both connections.
                  </p>
                </InstallStep>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function InstallStep({ num, title, children }: { num: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-bold text-accent">
        {num}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-text-primary">{title}</div>
        <div className="mt-1">{children}</div>
      </div>
    </div>
  );
}

function CodeBlock({ children }: { children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(String(children));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="relative group">
      <pre className="rounded-lg bg-surface-input p-3 pr-10 text-[11px] font-mono text-text-primary overflow-x-auto whitespace-pre-wrap">
        {children}
      </pre>
      <button
        onClick={() => void copy()}
        className="absolute top-2 right-2 rounded-md p-1 text-text-muted opacity-0 group-hover:opacity-100 transition-opacity hover:text-text-primary cursor-pointer"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}
