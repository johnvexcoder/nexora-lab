import { useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Eye, Link2, MonitorPlay, Pencil, Plus, Trash2, X } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, MultiPicker, Problem, QuietNote, ROW_BUTTON } from '@/components/alerts/parts';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { ConfirmModal, Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Segmented, Tooltip } from '@/components/ui/primitives';
import { useBoardAction, useBoards, useWalls } from '@/hooks/useBoards';
import { useClock } from '@/hooks/useClock';
import { formatSpan, listNames } from '@/lib/alerts';
import { shift } from '@/lib/statusPage';
import { cn } from '@/lib/utils';
import type { BoardSummary, Wall, WallInput } from '@/types/boards';
import { CopyField } from './CopyField';

const EVERY = [10, 15, 30, 60, 120, 300, 600];
const everyText = (s: number) => (s < 60 ? `${s} seconds` : s === 60 ? '1 minute' : s % 60 === 0 ? `${s / 60} minutes` : `${s} seconds`);
/** Screens ask every half minute; the Core notes it once a minute. */
const ON_MS = 3 * 60_000;

const NEW: WallInput = { name: '', boards: [], seconds: 30, theme: 'dark' };

/** Dashboards that take turns on a screen nobody signs in to. */
export function WallsTab() {
  const { data, isError, isFetching, refetch } = useWalls();
  const boards = useBoards().data?.boards;
  const now = useClock(10_000).getTime();
  const [editing, setEditing] = useState<Wall | 'new' | null>(null);
  const [link, setLink] = useState<{ name: string; token: string } | null>(null);
  const [asking, setAsking] = useState<{ wall: Wall; about: 'delete' | 'link' } | null>(null);
  const remove = useBoardAction((id: string) => endpoints.walls.remove(id));
  const renew = useBoardAction((id: string) => endpoints.walls.newLink(id));

  if (isError && !data) return <ErrorState title="Unable to load the wallboards" onRetry={() => void refetch()} retrying={isFetching} />;
  const names = new Map(boards?.map((b) => [b.id, b.name]));

  const seen = (w: Wall) => {
    if (w.seenAt === null) return { on: false, text: 'No screen has opened it yet' };
    return now - w.seenAt < ON_MS ? { on: true, text: 'On a screen now' } : { on: false, text: `Last on a screen ${formatSpan(now - w.seenAt)} ago` };
  };

  return (
    <>
      <Panel title="Wallboards" meta={data ? String(data.walls.length) : undefined} flush actions={<Button size="xs" variant="outline" icon={<Plus />} onClick={() => setEditing('new')}>New wallboard</Button>}>
        {!data ? (
          <Skeleton className="m-4 h-24" />
        ) : data.walls.length === 0 ? (
          <QuietNote>Dashboards can take turns on a TV or an old tablet. The screen gets a link of its own, and nobody has to sign in on it.</QuietNote>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {data.walls.map((w) => {
              const { on, text } = seen(w);
              const shown = w.boards.map((b) => names.get(b)).filter((n) => n !== undefined);
              return (
                <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                  <MonitorPlay className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-text-primary">{w.name}</p>
                    <p className="truncate text-xs text-text-muted">
                      {shown.length === 0 ? (boards ? 'None of its dashboards is there any more' : '…') : listNames(shown)}
                      {shown.length > 1 && `, ${everyText(w.seconds)} each`}
                    </p>
                  </div>
                  <p className="flex shrink-0 items-center gap-1.5 text-xs text-text-muted">
                    <span className={cn('size-1.5 rounded-full', on ? 'bg-success' : 'bg-text-faint')} aria-hidden="true" />
                    {text}
                  </p>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Tooltip content="Look at it"><a href={`/wall?preview=${encodeURIComponent(w.id)}`} target="_blank" rel="noreferrer" className={ROW_BUTTON} aria-label={`Look at ${w.name}`}><Eye className="size-4" /></a></Tooltip>
                    <Tooltip content="New link"><button type="button" onClick={() => setAsking({ wall: w, about: 'link' })} className={ROW_BUTTON} aria-label={`New link for ${w.name}`}><Link2 className="size-4" /></button></Tooltip>
                    <Tooltip content="Edit"><button type="button" onClick={() => setEditing(w)} className={ROW_BUTTON} aria-label={`Edit ${w.name}`}><Pencil className="size-4" /></button></Tooltip>
                    <Tooltip content="Delete"><button type="button" onClick={() => setAsking({ wall: w, about: 'delete' })} className={ROW_BUTTON} aria-label={`Delete ${w.name}`}><Trash2 className="size-4" /></button></Tooltip>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {editing && <WallDialog key={editing === 'new' ? 'new' : editing.id} wall={editing === 'new' ? null : editing} boards={boards ?? []} onClose={() => setEditing(null)} onMade={(name, token) => setLink({ name, token })} />}

      <Modal open={link !== null} onClose={() => setLink(null)} title={`The link for ${link?.name ?? ''}`} icon={<MonitorPlay className="size-4" />} footer={<Button onClick={() => setLink(null)}>I have it</Button>}>
        {link && (
          <div className="flex flex-col gap-3 text-sm text-text-secondary">
            <p>Open this on the screen, once. It remembers it from then on.</p>
            <CopyField value={`${location.origin}/wall#${link.token}`} label="Link for the screen" />
            <p className="text-xs text-text-muted">Nexora keeps no copy, so it is only shown now. Whoever has the link can see what is on these dashboards, and nothing else. You can replace it at any time.</p>
          </div>
        )}
      </Modal>

      <ConfirmModal
        open={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => {
          const { wall, about } = asking!;
          if (about === 'delete') return remove.mutate(wall.id, { onSuccess: () => setAsking(null) });
          renew.mutate(wall.id, { onSuccess: ({ token }) => { setAsking(null); setLink({ name: wall.name, token }); } });
        }}
        title={asking?.about === 'link' ? `Make a new link for ${asking.wall.name}?` : `Delete ${asking?.wall.name ?? ''}?`}
        description={
          <>
            {asking?.about === 'link' ? 'The old one stops working at once. Screens that use it go dark until you open the new one on them.' : 'Screens that show it go dark. The dashboards themselves stay.'}
            <Problem error={remove.error ?? renew.error} />
          </>
        }
        confirmLabel={asking?.about === 'link' ? 'Make a new link' : 'Delete wallboard'}
        tone={asking?.about === 'link' ? 'warning' : 'danger'}
        busy={remove.isPending || renew.isPending}
      />
    </>
  );
}

function WallDialog({ wall, boards, onClose, onMade }: { wall: Wall | null; boards: BoardSummary[]; onClose: () => void; onMade: (name: string, token: string) => void }) {
  const [input, setInput] = useState<WallInput>(() => (wall ? { name: wall.name, boards: wall.boards, seconds: wall.seconds, theme: wall.theme } : NEW));
  const set = (change: Partial<WallInput>) => setInput((i) => ({ ...i, ...change }));
  const names = new Map(boards.map((b) => [b.id, b.name]));
  const shared = boards.filter((b) => b.shared);
  const save = useBoardAction(async () => {
    const body = { ...input, boards: input.boards.filter((b) => names.has(b)) };
    if (wall) await endpoints.walls.save(wall.id, body);
    else return (await endpoints.walls.create(body)).token;
  });
  const submit = () => save.mutate(undefined, { onSuccess: (token) => { onClose(); if (token) onMade(input.name.trim(), token); } });
  const seconds = EVERY.includes(input.seconds) ? EVERY : [...EVERY, input.seconds].sort((a, b) => a - b);

  return (
    <Modal
      open
      onClose={onClose}
      title={wall ? 'Edit wallboard' : 'New wallboard'}
      icon={<MonitorPlay className="size-4" />}
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending || !input.name.trim() || input.boards.length === 0}>{wall ? 'Save' : 'Create wallboard'}</Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (input.name.trim() && input.boards.length > 0) submit(); }}>
        <FormRow label="Name">
          <input value={input.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="TV in the office" className={FIELD} />
        </FormRow>
        <FormRow label="Dashboards" group hint="They take turns in this order, each made to fit the screen. Only dashboards that are shared with everyone can be on it.">
          {input.boards.length > 0 && (
            <ol className="flex flex-col divide-y divide-surface-border/70 rounded-lg border border-surface-border">
              {input.boards.map((id, i) => (
                <li key={id} className="flex items-center gap-0.5 py-0.5 pr-1 pl-3 text-[13px] text-text-primary">
                  <span className="min-w-0 flex-1 truncate">{names.get(id) ?? <span className="text-text-muted">One that is gone</span>}</span>
                  <button type="button" className={ROW_BUTTON} disabled={i === 0} onClick={() => set({ boards: shift(input.boards, i, -1) })} aria-label="Earlier"><ArrowUp className="size-4" /></button>
                  <button type="button" className={ROW_BUTTON} disabled={i === input.boards.length - 1} onClick={() => set({ boards: shift(input.boards, i, 1) })} aria-label="Later"><ArrowDown className="size-4" /></button>
                  <button type="button" className={ROW_BUTTON} onClick={() => set({ boards: input.boards.filter((b) => b !== id) })} aria-label="Take it off"><X className="size-4" /></button>
                </li>
              ))}
            </ol>
          )}
          {shared.length === 0 ? (
            <p className="text-xs text-text-secondary">No dashboard is shared yet. Open one and pick “Share with everyone” first.</p>
          ) : (
            <MultiPicker label="Dashboards" text={input.boards.length === 0 ? 'Pick dashboards' : 'Add or remove'} options={shared.map((b) => ({ key: b.id, name: b.name }))} value={input.boards} onChange={(b) => set({ boards: b })} />
          )}
        </FormRow>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow label="Each one stays for">
            <select value={input.seconds} onChange={(e) => set({ seconds: Number(e.target.value) })} className={FIELD}>
              {seconds.map((s) => <option key={s} value={s}>{everyText(s)}</option>)}
            </select>
          </FormRow>
          <FormRow label="Look" group>
            <Segmented label="Look" value={input.theme} onValueChange={(theme) => set({ theme })} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} />
          </FormRow>
        </div>
        <Problem error={save.error} />
        {wall && (
          <p className="flex items-center gap-1.5 text-xs text-text-muted">
            <ExternalLink className="size-3.5" aria-hidden="true" />
            Screens follow by themselves. Their link stays the same.
          </p>
        )}
      </form>
    </Modal>
  );
}
