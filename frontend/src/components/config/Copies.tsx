import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cloud, Download, FolderSync, HeartPulse, History, KeyRound, Pencil, Plus, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { CheckRow, FIELD, FormRow, Problem, ROW_BUTTON, Switch } from '@/components/alerts/parts';
import { CopyField } from '@/components/boards/CopyField';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmModal, Modal } from '@/components/ui/Modal';
import { Tooltip } from '@/components/ui/primitives';
import { Skeleton } from '@/components/ui/Status';
import { useClock } from '@/hooks/useClock';
import { useProven } from '@/hooks/useProven';
import { formatMoment } from '@/lib/alerts';
import { describeEvery, formatSize, healthOf, STORAGE_LABEL, type StorageHealth } from '@/lib/copies';
import { cn, relativeTime } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { CopiesResponse, CopyStorage } from '@/types/copies';
import { Section } from './shared';
import { StorageDialog } from './StorageDialog';

const KEY = ['copies'];
const WHY = 'Copies hold everything Nexora knows, so it asks once more who you are.';

const HEALTH: Record<StorageHealth, { tone: 'success' | 'warn' | 'crit' | 'neutral'; label: string }> = {
  good: { tone: 'success', label: 'Up to date' },
  working: { tone: 'neutral', label: 'Working…' },
  waiting: { tone: 'neutral', label: 'First copy soon' },
  untested: { tone: 'crit', label: 'Test failed' },
  failing: { tone: 'crit', label: 'Not arriving' },
  paused: { tone: 'neutral', label: 'Paused' },
};

/** Copies of the database on other machines, how to get them back, and who notices when Nexora is gone. */
export function Copies() {
  const { data, error } = useQuery({ queryKey: KEY, queryFn: endpoints.copies.get, refetchInterval: (q) => (q.state.data?.storages.some((s) => s.busy) ? 1_500 : 15_000) });
  if (!data) return <Section title="Copies on other machines" icon={<FolderSync className="h-4 w-4" />}>{error ? <Problem error={error} /> : <Skeleton className="h-20" />}</Section>;
  return (
    <>
      <Storages data={data} />
      <Recovery madeAt={data.recoveryAt} />
      <SignOfLife heartbeat={data.heartbeat} />
    </>
  );
}

const useRefresh = () => {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: KEY });
};

/* ── Storages ───────────────────────────────────────────────────────── */

function Storages({ data }: { data: CopiesResponse }) {
  const manages = useAuthStore((s) => s.has('backups.manage'));
  const owner = useAuthStore((s) => s.user?.role === 'SUPER_ADMIN');
  const refresh = useRefresh();
  const { proven, dialog } = useProven(WHY);
  const [editing, setEditing] = useState<CopyStorage | 'new' | null>(null);
  const [removing, setRemoving] = useState<CopyStorage | null>(null);
  const [looking, setLooking] = useState<CopyStorage | null>(null);
  const remove = useMutation({ mutationFn: (id: string) => proven(() => endpoints.copies.remove(id)), onSettled: refresh });
  const copyNow = useMutation({ mutationFn: (id: string) => endpoints.copies.copyNow(id), onSettled: refresh });
  const toggle = useMutation({
    mutationFn: ({ storage: { id, name, kind, config, plan }, enabled }: { storage: CopyStorage; enabled: boolean }) => proven(() => endpoints.copies.change(id, { name, kind, config, plan, secrets: {}, enabled })),
    onSettled: refresh,
  });
  const add = (
    <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')} disabled={data.recoveryAt === null}>
      Add storage
    </Button>
  );

  return (
    <Section
      title="Copies on other machines"
      subtitle="If this machine dies, everything in Nexora is still there. Encrypted before they leave"
      icon={<FolderSync className="h-4 w-4" />}
      action={manages && data.storages.length > 0 && add}
    >
      <Problem error={remove.error ?? copyNow.error ?? toggle.error} />
      {data.storages.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-surface-border px-6 py-8 text-center">
          <Cloud className="size-6 text-text-muted" aria-hidden="true" />
          <p className="max-w-md text-sm text-text-secondary">
            Nexora is on this machine only. Add a NAS, a cloud storage or any machine with SSH, as many as you like, and each gets a copy every few minutes.
          </p>
          {manages && (data.recoveryAt === null ? <p className="text-xs text-text-muted">Make a recovery code below first. It opens the copies when this machine is gone.</p> : add)}
        </div>
      ) : (
        <ul className="divide-y divide-surface-border/70 rounded-xl border border-surface-border">
          {data.storages.map((s) => (
            <StorageRow
              key={s.id}
              storage={s}
              actions={
                manages && (
                  <>
                    <Tooltip content="Copy now">
                      <button type="button" className={ROW_BUTTON} aria-label={`Copy to ${s.name} now`} disabled={s.busy !== null || copyNow.isPending} onClick={() => copyNow.mutate(s.id)}>
                        <RefreshCw className={cn('size-4', s.busy && 'animate-spin motion-reduce:animate-none')} />
                      </button>
                    </Tooltip>
                    <Tooltip content="Copies there">
                      <button type="button" className={ROW_BUTTON} aria-label={`Copies on ${s.name}`} onClick={() => setLooking(s)}>
                        <History className="size-4" />
                      </button>
                    </Tooltip>
                    <Tooltip content="Edit">
                      <button type="button" className={ROW_BUTTON} aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                        <Pencil className="size-4" />
                      </button>
                    </Tooltip>
                    <Tooltip content="Remove">
                      <button type="button" className={ROW_BUTTON} aria-label={`Remove ${s.name}`} onClick={() => setRemoving(s)}>
                        <Trash2 className="size-4" />
                      </button>
                    </Tooltip>
                    <span className="ml-1.5 flex">
                      <Switch label={`Copy to ${s.name}`} checked={s.enabled} disabled={toggle.isPending} onChange={(enabled) => toggle.mutate({ storage: s, enabled })} />
                    </span>
                  </>
                )
              }
            />
          ))}
        </ul>
      )}
      {editing && (
        <StorageDialog
          storage={editing === 'new' ? null : editing}
          sizes={data.sizes}
          onSave={async (input) => {
            await proven(() => (editing === 'new' ? endpoints.copies.add(input) : endpoints.copies.change(editing.id, input)));
            await refresh();
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {looking && <CopiesDialog storage={looking} mayRestore={owner} onClose={() => setLooking(null)} />}
      <ConfirmModal
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          remove.mutate(removing!.id);
          setRemoving(null);
        }}
        title={`Remove ${removing?.name}?`}
        confirmLabel="Remove"
        tone="warning"
        description="Nexora sends nothing there any more. The copies that are there stay, and can still be used with the recovery code. Delete them there if you don't want them."
      />
      {dialog}
    </Section>
  );
}

function StorageRow({ storage: s, actions }: { storage: CopyStorage; actions: React.ReactNode }) {
  const now = useClock(15_000).getTime();
  const health = healthOf(s);
  const trouble = s.enabled ? (s.state.error ?? (s.state.testError && `The newest copy can't be restored: ${s.state.testError}`)) : undefined;
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium text-text-primary">
          <span className="wrap-anywhere">{s.name}</span>
          <Badge tone={HEALTH[health].tone}>{HEALTH[health].label}</Badge>
        </p>
        <p className="mt-0.5 text-xs text-text-muted">
          {STORAGE_LABEL[s.kind]} · {describeEvery(s.plan.everySeconds)}
          {s.state.okAt ? ` · last copy ${relativeTime(s.state.okAt)}` : ' · no copy yet'}
        </p>
        {s.state.count !== undefined && s.state.count > 0 && (
          <p className="mt-0.5 text-xs text-text-muted">
            {s.state.count === 1 ? '1 copy' : `${s.state.count} copies`}, {formatSize(s.state.bytes ?? 0)}
            {s.state.oldestAt && s.state.count > 1 && `, back to ${formatMoment(s.state.oldestAt, now)}`}
            {s.state.testedAt && !s.state.testError && ` · restoring tested ${relativeTime(s.state.testedAt)}`}
          </p>
        )}
        {trouble && <p className="mt-1 text-xs text-crit">{trouble}</p>}
        {s.state.sameDisk && (
          <p className="mt-1 flex items-start gap-1.5 text-xs text-warn">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            This folder is on the same disk as Nexora. If that disk dies, the copies die with it.
          </p>
        )}
      </div>
      {actions && <div className="flex items-center gap-0.5">{actions}</div>}
    </li>
  );
}

/* ── Going back ─────────────────────────────────────────────────────── */

const SHOWN = 50;

function CopiesDialog({ storage, mayRestore, onClose }: { storage: CopyStorage; mayRestore: boolean; onClose: () => void }) {
  const refresh = useRefresh();
  const { proven, dialog } = useProven('This replaces everything in Nexora with an older state.');
  const { data, error } = useQuery({ queryKey: ['copies', storage.id], queryFn: () => endpoints.copies.list(storage.id) });
  const [chosen, setChosen] = useState<{ name: string; at: number } | null>(null);
  const [all, setAll] = useState(false);
  const test = useMutation({ mutationFn: () => endpoints.copies.test(storage.id), onSuccess: () => void refresh().then(onClose) });
  const back = useMutation({ mutationFn: (name: string) => proven(() => endpoints.copies.bringBack(storage.id, name)) });
  const copies = data?.copies ?? [];

  if (back.isSuccess) return <Restarting />;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Copies on ${storage.name}`}
      busy={back.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={back.isPending}>
            Close
          </Button>
          <Button variant="outline" onClick={() => test.mutate()} disabled={test.isPending || back.isPending || copies.length === 0}>
            Test the newest one
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-text-secondary">
          {mayRestore ? 'Nexora fetches the copy, checks it, and restarts with it. What changed since then is lost, except that the database of now stays on this machine.' : 'Only a super administrator can go back to one of them.'}
        </p>
        <Problem error={error ?? back.error ?? test.error} />
        {!data && !error && <Skeleton className="h-32" />}
        {data && copies.length === 0 && <p className="py-6 text-center text-sm text-text-muted">There is no copy yet.</p>}
        {copies.length > 0 && (
          <ul className="max-h-80 divide-y divide-surface-border/70 overflow-y-auto rounded-xl border border-surface-border">
            {(all ? copies : copies.slice(0, SHOWN)).map((c) => (
              <li key={c.name} className="flex items-center justify-between gap-3 px-3 py-1.5 text-[13px] text-text-primary">
                <span className="tabular-nums">
                  {new Date(c.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} <span className="text-text-muted">· {relativeTime(c.at)}</span>
                </span>
                {mayRestore && (
                  <Button size="sm" variant="ghost" onClick={() => setChosen(c)} disabled={back.isPending}>
                    Go back to this
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!all && copies.length > SHOWN && (
          <Button size="sm" variant="ghost" onClick={() => setAll(true)} className="self-center">
            Show all {copies.length}
          </Button>
        )}
        {back.isPending && <p role="status" className="text-xs text-text-muted">Fetching and checking the copy…</p>}
      </div>
      <ConfirmModal
        open={chosen !== null}
        onClose={() => setChosen(null)}
        onConfirm={() => {
          back.mutate(chosen!.name);
          setChosen(null);
        }}
        title={chosen ? `Go back to ${new Date(chosen.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}?` : ''}
        confirmLabel="Go back"
        tone="warning"
        description="Users, settings, alerts and history become what they were then. Nexora restarts, so everybody is disconnected for a moment."
      />
      {dialog}
    </Modal>
  );
}

/** Waits until Nexora is there again. */
function Restarting() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const began = Date.now();
    const timer = window.setInterval(() => {
      setLate(Date.now() - began > 60_000);
      // It needs a moment to go down first
      if (Date.now() - began > 4_000) void fetch('/api/health').then((r) => r.ok && window.location.reload(), () => undefined);
    }, 2_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <Modal open onClose={() => undefined} title="Nexora is restarting" busy>
      <p role="status" className="text-[13px] text-text-secondary">
        {late ? 'It is not back yet. With Docker it starts by itself; otherwise start it now. The copy takes its place at that start.' : 'This page loads again as soon as it is back.'}
      </p>
    </Modal>
  );
}

/* ── Recovery ───────────────────────────────────────────────────────── */

function Recovery({ madeAt }: { madeAt: number | null }) {
  const owner = useAuthStore((s) => s.user?.role === 'SUPER_ADMIN');
  const refresh = useRefresh();
  const { proven, dialog } = useProven('With the recovery code one can read everything in Nexora.');
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const make = useMutation({
    mutationFn: () => proven(endpoints.copies.newCode),
    onSuccess: (r) => setCode(r.code),
    onSettled: refresh,
  });
  const kit = useMutation({ mutationFn: () => proven(endpoints.copies.kit), onSuccess: save });
  return (
    <Section
      title="Recovery"
      subtitle="One code brings Nexora back on a new machine"
      icon={<KeyRound className="h-4 w-4" />}
      action={
        owner && (
          <div className="flex flex-wrap items-center gap-2">
            {madeAt !== null && (
              <Button size="sm" variant="ghost" icon={<Download />} onClick={() => kit.mutate()} disabled={kit.isPending}>
                Download the kit
              </Button>
            )}
            <Button size="sm" variant={madeAt === null ? 'primary' : 'outline'} onClick={() => (madeAt === null ? make.mutate() : setAsking(true))} disabled={make.isPending}>
              {madeAt === null ? 'Make a recovery code' : 'New code'}
            </Button>
          </div>
        )
      }
    >
      <p className="text-[13px] leading-relaxed text-text-secondary">
        {madeAt === null
          ? owner
            ? 'The copies are encrypted, and the key is on this machine. The recovery code is the other way to open them. Write it down and keep it away from this machine.'
            : 'There is no recovery code yet. A super administrator can make one. Until then, no storage can be added.'
          : `The code was made ${relativeTime(madeAt)}. Next to the copies lies a recovery kit, which the code opens. On the new machine you need one of the storages, or the downloaded kit, and the code.`}
      </p>
      <Problem error={make.error ?? kit.error} />
      <ConfirmModal
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          make.mutate();
        }}
        title="Make a new recovery code?"
        confirmLabel="Make a new code"
        tone="warning"
        description="The kits on your storages are replaced with the next copy. From then on the old code opens only kits that were downloaded or saved before."
      />
      {code && <CodeDialog code={code} onKit={() => kit.mutate()} kitError={kit.error} onClose={() => setCode(null)} />}
      {dialog}
    </Section>
  );
}

function save(kit: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([kit], { type: 'application/json' }));
  link.download = 'nexora-recovery.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

function CodeDialog({ code, onKit, kitError, onClose }: { code: string; onKit: () => void; kitError: unknown; onClose: () => void }) {
  const [safe, setSafe] = useState(false);
  return (
    <Modal
      open
      onClose={() => safe && onClose()}
      title="Your recovery code"
      footer={
        <>
          <Button variant="outline" icon={<Download />} onClick={onKit}>
            Download the kit
          </Button>
          <Button onClick={onClose} disabled={!safe}>
            Done
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-[13px] text-text-secondary">This is the only time it is shown. Put it in a password manager that doesn&rsquo;t run on this machine, or write it on paper.</p>
        <CopyField value={code} label="Recovery code" />
        <p className="text-xs leading-relaxed text-text-muted">The kit is not secret without the code. It is also saved next to the copies, so downloading it is only needed if you want it in one more place.</p>
        <Problem error={kitError} />
        <CheckRow checked={safe} onChange={setSafe}>
          I have put the code somewhere safe
        </CheckRow>
      </div>
    </Modal>
  );
}

/* ── Sign of life ───────────────────────────────────────────────────── */

function SignOfLife({ heartbeat }: { heartbeat: CopiesResponse['heartbeat'] }) {
  const manages = useAuthStore((s) => s.has('backups.manage'));
  const refresh = useRefresh();
  const { proven, dialog } = useProven('This decides who hears about it when Nexora is gone.');
  const [url, setUrl] = useState('');
  const set = useMutation({ mutationFn: (next: string) => proven(() => endpoints.copies.heartbeat(next)), onSuccess: () => setUrl(''), onSettled: refresh });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (url.trim()) set.mutate(url.trim());
  }
  return (
    <Section
      title="When Nexora itself is gone"
      subtitle="Nexora can't report its own death. Somebody outside has to notice"
      icon={<HeartPulse className="h-4 w-4" />}
      action={heartbeat.set && <Badge tone={heartbeat.error ? 'crit' : 'success'}>{heartbeat.error ? 'Not getting through' : 'Watched'}</Badge>}
    >
      {heartbeat.set ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-text-secondary">
            {heartbeat.host} hears from Nexora every minute{heartbeat.okAt ? `, last ${relativeTime(heartbeat.okAt)}` : ''}. When that stops, it sends you a message.
            {heartbeat.error && <span className="mt-1 block text-xs text-crit">{heartbeat.error}</span>}
          </p>
          {manages && (
            <Button size="sm" variant="ghost" onClick={() => set.mutate('')} disabled={set.isPending}>
              Turn off
            </Button>
          )}
        </div>
      ) : (
        <p className="text-[13px] leading-relaxed text-text-secondary">
          Make a check at Healthchecks.io, or a Push monitor in an Uptime Kuma on another machine, for one sign of life a minute. Then enter the address it gives you.
        </p>
      )}
      {!heartbeat.set && manages && (
        <form onSubmit={submit} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <FormRow label="Address to call every minute">
              <input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hc-ping.com/…" autoComplete="off" spellCheck={false} className={FIELD} />
            </FormRow>
          </div>
          <Button type="submit" disabled={set.isPending || !url.trim()} className="shrink-0">
            {set.isPending ? 'Trying…' : 'Turn on'}
          </Button>
        </form>
      )}
      <Problem error={set.error} />
      {dialog}
    </Section>
  );
}
