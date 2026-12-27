import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Eye, Megaphone, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { FIELD, FIELD_AREA, FormRow, MultiPicker, Problem, QuietNote, ROW_BUTTON, Switch } from '@/components/alerts/parts';
import { toLocalInput, TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useBoardAction, usePlaces, useStatusSetup } from '@/hooks/useBoards';
import { useClock } from '@/hooks/useClock';
import { describeTarget, KIND_LABEL, newId, noticeSpan, noticeTime, NOTICE_LABEL, shift, sortNotices, targetsOf, withoutItem } from '@/lib/statusPage';
import { cn } from '@/lib/utils';
import type { NoticeKind, PlaceHost, StatusItem, StatusNotice, StatusPageInput } from '@/types/boards';
import { ZoneSelect } from './pickers';
import { StatusView } from './StatusView';

type Editing = { kind: 'item'; group: number; item: StatusItem; fresh: boolean } | { kind: 'notice'; notice: StatusNotice; fresh: boolean };
const NO_PLACES: PlaceHost[] = [];

/** What is on the public status page. */
export function StatusTab() {
  const { data, isError, isFetching, refetch } = useStatusSetup();
  const places = usePlaces().hosts;
  const now = useClock(30_000).getTime();
  const [draft, setDraft] = useState<{ page: StatusPageInput; version: number } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const save = useBoardAction((d: { page: StatusPageInput; version: number }) => endpoints.statusPage.save(d.page, d.version));
  const preview = useBoardAction((page: StatusPageInput) => endpoints.statusPage.preview(page));

  if (isError && !data) return <ErrorState title="Unable to load the status page" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) return <Skeleton className="h-64" />;

  const page = draft?.page ?? data.page;
  const dirty = draft !== null && JSON.stringify(draft.page) !== JSON.stringify(data.page);
  // From the version the first change was made to, so that nobody loses theirs
  const change = (next: StatusPageInput) => setDraft((d) => ({ page: next, version: d?.version ?? data.version }));
  const set = (part: Partial<StatusPageInput>) => change({ ...page, ...part });
  const setGroup = (i: number, part: Partial<StatusPageInput['groups'][number]>) => set({ groups: page.groups.map((g, n) => (n === i ? { ...g, ...part } : g)) });
  const items = page.groups.flatMap((g) => g.items);
  const notices = sortNotices(page.notices, now);

  function finish(done: Editing) {
    if (done.kind === 'item') setGroup(done.group, { items: done.fresh ? [...page.groups[done.group].items, done.item] : page.groups[done.group].items.map((i) => (i.id === done.item.id ? done.item : i)) });
    else set({ notices: done.fresh ? [...page.notices, done.notice] : page.notices.map((n) => (n.id === done.notice.id ? done.notice : n)) });
    setEditing(null);
  }
  const addItem = (group: number) => setEditing({ kind: 'item', group, fresh: true, item: { id: newId(), name: '', description: '', kind: 'host', target: '' } });
  const addNotice = (kind: NoticeKind) => {
    const start = Math.floor(Date.now() / 60_000) * 60_000;
    setEditing({ kind: 'notice', fresh: true, notice: { id: newId(), kind, title: '', text: '', startsAt: start, endsAt: kind === 'maintenance' ? start + 2 * 3_600_000 : null, items: [] } });
  };

  return (
    <>
      <div className="card flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
        <Switch checked={page.enabled} onChange={(enabled) => set({ enabled })} label="Publish the status page" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-text-primary">{page.enabled ? 'Published' : 'Not published'}</p>
          <p className="text-xs text-text-muted">{page.enabled ? 'Everybody who can reach Nexora can read it, without signing in.' : 'Tell friends and family whether things work, without letting them in.'}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => preview.mutate(page)} disabled={preview.isPending} className={TOOLBAR_BUTTON}><Eye className="size-3.5" aria-hidden="true" />Preview</button>
          {data.page.enabled && <a href="/status" target="_blank" rel="noreferrer" className={TOOLBAR_BUTTON}><ExternalLink className="size-3.5" aria-hidden="true" />Open</a>}
        </div>
      </div>
      <Problem error={preview.error} />

      <Panel title="Notices" flush actions={<><Button size="xs" variant="outline" icon={<TriangleAlert />} onClick={() => addNotice('problem')}>Report a problem</Button><Button size="xs" variant="outline" icon={<Megaphone />} onClick={() => addNotice('maintenance')}>Announce</Button></>}>
        {page.notices.length === 0 ? (
          <QuietNote>Say what is wrong, or what you plan to do. Things that are under maintenance don’t count as down.</QuietNote>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {[...notices.now, ...notices.coming, ...notices.over].map((n) => {
              const when = noticeTime(n, now);
              return (
                <Row
                  key={n.id}
                  name={n.title}
                  text={`${NOTICE_LABEL[n.kind]}, ${noticeSpan(n)}`}
                  aside={when === 'now' ? 'On the page' : when === 'coming' ? 'Planned' : 'Over'}
                >
                  {when === 'now' && <Button size="xs" variant="ghost" onClick={() => set({ notices: page.notices.map((x) => (x.id === n.id ? { ...x, endsAt: Math.max(Date.now(), n.startsAt + 1) } : x)) })}>It is over</Button>}
                  <button type="button" className={ROW_BUTTON} onClick={() => setEditing({ kind: 'notice', notice: n, fresh: false })} aria-label={`Edit ${n.title}`}><Pencil className="size-4" /></button>
                  <button type="button" className={ROW_BUTTON} onClick={() => set({ notices: page.notices.filter((x) => x.id !== n.id) })} aria-label={`Remove ${n.title}`}><Trash2 className="size-4" /></button>
                </Row>
              );
            })}
          </ul>
        )}
      </Panel>

      {page.groups.map((g, i) => (
        <Panel
          key={i}
          title={
            <input
              value={g.name}
              maxLength={80}
              onChange={(e) => setGroup(i, { name: e.target.value })}
              placeholder="Group without a name"
              aria-label="Name of the group"
              className="-ml-1.5 h-7 w-56 max-w-full rounded-md bg-transparent px-1.5 text-[13px] font-medium text-text-primary placeholder:font-normal placeholder:text-text-muted hover:bg-surface-hover focus:bg-surface-input focus:outline-hidden focus:ring-2 focus:ring-accent"
            />
          }
          flush
          actions={
            <>
              <Button size="xs" variant="outline" icon={<Plus />} onClick={() => addItem(i)}>Add</Button>
              <button type="button" className={ROW_BUTTON} disabled={i === 0} onClick={() => set({ groups: shift(page.groups, i, -1) })} aria-label="Move the group up"><ArrowUp className="size-4" /></button>
              <button type="button" className={ROW_BUTTON} disabled={i === page.groups.length - 1} onClick={() => set({ groups: shift(page.groups, i, 1) })} aria-label="Move the group down"><ArrowDown className="size-4" /></button>
              <button type="button" className={ROW_BUTTON} onClick={() => { const less = g.items.reduce((p, item) => withoutItem(p, item.id), page); change({ ...less, groups: less.groups.filter((_, n) => n !== i) }); }} aria-label="Remove the group"><Trash2 className="size-4" /></button>
            </>
          }
        >
          {g.items.length === 0 ? (
            <QuietNote>Nothing in it yet. Groups without anything are not shown.</QuietNote>
          ) : (
            <ul className="divide-y divide-surface-border/70">
              {g.items.map((item, n) => {
                const target = describeTarget(item, places ?? NO_PLACES);
                return (
                  <Row key={item.id} name={item.name} text={item.description} aside={places && <span className={cn(target.gone && 'text-warn')}>{target.gone && item.target ? `${target.text}, not there` : target.text}</span>}>
                    <button type="button" className={ROW_BUTTON} disabled={n === 0} onClick={() => setGroup(i, { items: shift(g.items, n, -1) })} aria-label={`Move ${item.name} up`}><ArrowUp className="size-4" /></button>
                    <button type="button" className={ROW_BUTTON} disabled={n === g.items.length - 1} onClick={() => setGroup(i, { items: shift(g.items, n, 1) })} aria-label={`Move ${item.name} down`}><ArrowDown className="size-4" /></button>
                    <button type="button" className={ROW_BUTTON} onClick={() => setEditing({ kind: 'item', group: i, item, fresh: false })} aria-label={`Edit ${item.name}`}><Pencil className="size-4" /></button>
                    <button type="button" className={ROW_BUTTON} onClick={() => change(withoutItem(page, item.id))} aria-label={`Remove ${item.name}`}><Trash2 className="size-4" /></button>
                  </Row>
                );
              })}
            </ul>
          )}
        </Panel>
      ))}
      <Button variant="outline" size="sm" icon={<Plus />} className="self-start" disabled={page.groups.length >= 20} onClick={() => set({ groups: [...page.groups, { name: page.groups.length === 0 ? 'Services' : '', items: [] }] })}>Add a group</Button>

      <Panel title="About the page">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow label="Title"><input value={page.title} maxLength={80} onChange={(e) => set({ title: e.target.value })} className={FIELD} /></FormRow>
          <FormRow label="History" group>
            <Segmented label="History" value={String(page.days)} onValueChange={(d) => set({ days: Number(d) as 30 | 60 | 90 })} options={['30', '60', '90'].map((d) => ({ value: d, label: `${d} days` }))} />
          </FormRow>
          <FormRow label="Introduction" hint="What this is, and whom to ask."><textarea value={page.intro} maxLength={500} rows={3} onChange={(e) => set({ intro: e.target.value })} className={FIELD_AREA} /></FormRow>
          <FormRow label="Time zone" hint="Decides when a day begins."><ZoneSelect value={page.timeZone} onChange={(timeZone) => set({ timeZone })} /></FormRow>
        </div>
      </Panel>

      {(dirty || save.isError) && (
        <div className="sticky bottom-4 z-20 flex flex-wrap items-center gap-2 rounded-card border border-surface-border bg-surface-elevated px-4 py-2.5 shadow-popover max-lg:bottom-0">
          <p className="mr-auto text-[13px] text-text-secondary" role="status">{data.page.enabled || page.enabled ? 'Visitors see it once you save.' : 'Not saved yet.'}</p>
          <Problem error={save.error} />
          <Button variant="ghost" onClick={() => { save.reset(); setDraft(null); }} disabled={save.isPending}>Discard</Button>
          <Button onClick={() => draft && save.mutate(draft, { onSuccess: () => setDraft(null) })} disabled={save.isPending || !dirty}>{save.isPending ? 'Saving…' : page.enabled && !data.page.enabled ? 'Save and publish' : 'Save'}</Button>
        </div>
      )}

      {editing?.kind === 'item' && <ItemDialog start={editing} places={places ?? NO_PLACES} onClose={() => setEditing(null)} onDone={(item) => finish({ ...editing, item })} />}
      {editing?.kind === 'notice' && <NoticeDialog start={editing} items={items} onClose={() => setEditing(null)} onDone={(notice) => finish({ ...editing, notice })} />}
      <Modal open={preview.data !== undefined} onClose={() => preview.reset()} title="As visitors see it" size="xl">
        {preview.data && <div className="py-4"><StatusView page={preview.data} /></div>}
      </Modal>
    </>
  );
}

function Row({ name, text, aside, children }: { name: string; text: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-[13px] text-text-primary">{name}</p>
        {text && <p className="truncate text-xs text-text-muted">{text}</p>}
      </div>
      <p className="max-w-56 truncate text-xs text-text-muted">{aside}</p>
      <div className="flex shrink-0 items-center gap-0.5">{children}</div>
    </li>
  );
}

function ItemDialog({ start, places, onClose, onDone }: { start: { item: StatusItem; fresh: boolean }; places: PlaceHost[]; onClose: () => void; onDone: (item: StatusItem) => void }) {
  const [item, setItem] = useState(start.item);
  const set = (part: Partial<StatusItem>) => setItem((i) => ({ ...i, ...part }));
  const groups = targetsOf(item.kind, places);
  const known = groups.some((g) => g.options.some((o) => o.value === item.target));
  const nameOf = (target: string) => groups.flatMap((g) => g.options).find((o) => o.value === target)?.name ?? '';
  const ready = item.name.trim() !== '' && item.target !== '';
  return (
    <Modal
      open
      onClose={onClose}
      title={start.fresh ? 'Add to the status page' : 'Edit entry'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onDone(item)} disabled={!ready}>{start.fresh ? 'Add' : 'Done'}</Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ready) onDone(item); }}>
        <FormRow label="It stands for a" group>
          <Segmented<StatusItem['kind']> label="It stands for a" value={item.kind} onValueChange={(kind) => set({ kind, target: '' })} options={(['host', 'container', 'stack'] as const).map((k) => ({ value: k, label: KIND_LABEL[k] }))} />
        </FormRow>
        <FormRow label={KIND_LABEL[item.kind]} hint={item.kind === 'stack' ? 'It works well when all of its containers run.' : undefined}>
          <select
            value={item.target}
            className={FIELD}
            // Its own name is a start, until somebody writes a better one
            onChange={(e) => set({ target: e.target.value, name: item.name === '' || item.name === nameOf(item.target) ? nameOf(e.target.value) : item.name })}
          >
            <option value="">{groups.length === 0 ? 'There is none' : 'Pick one'}</option>
            {item.target && !known && <option value={item.target}>{item.target} (not there any more)</option>}
            {groups.map((g) => <optgroup key={g.name} label={g.name}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.name}</option>)}</optgroup>)}
          </select>
        </FormRow>
        <FormRow label="Name on the page" hint="Visitors see this, never the name of the host or container."><input value={item.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="Photos" className={FIELD} /></FormRow>
        <FormRow label="Description"><input value={item.description} maxLength={200} onChange={(e) => set({ description: e.target.value })} placeholder="Optional" className={FIELD} /></FormRow>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function NoticeDialog({ start, items, onClose, onDone }: { start: { notice: StatusNotice; fresh: boolean }; items: StatusItem[]; onClose: () => void; onDone: (notice: StatusNotice) => void }) {
  const [n, setNotice] = useState(start.notice);
  const set = (part: Partial<StatusNotice>) => setNotice((x) => ({ ...x, ...part }));
  const names = new Map(items.map((i) => [i.id, i.name]));
  const wrong = n.endsAt !== null && n.endsAt <= n.startsAt ? 'It has to end after it starts.' : n.kind === 'maintenance' && n.endsAt === null ? 'Say when maintenance ends.' : null;
  const ready = n.title.trim() !== '' && !wrong;
  const time = (text: string) => { const ts = new Date(text).getTime(); return Number.isFinite(ts) ? ts : null; };
  return (
    <Modal
      open
      onClose={onClose}
      title={start.fresh ? 'New notice' : 'Edit notice'}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onDone(n)} disabled={!ready}>{start.fresh ? 'Add' : 'Done'}</Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ready) onDone(n); }}>
        <FormRow label="About" group>
          <Segmented<NoticeKind> label="About" value={n.kind} onValueChange={(kind) => set({ kind, endsAt: kind === 'maintenance' && n.endsAt === null ? n.startsAt + 2 * 3_600_000 : n.endsAt })} options={(['problem', 'maintenance', 'info'] as const).map((k) => ({ value: k, label: NOTICE_LABEL[k] }))} />
        </FormRow>
        <FormRow label="Title"><input value={n.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder={n.kind === 'maintenance' ? 'New disks for the file server' : n.kind === 'problem' ? 'Photos load slowly' : 'There is a new music server'} className={FIELD} /></FormRow>
        <FormRow label="Text" hint="Markdown works here."><textarea value={n.text} maxLength={2_000} rows={4} onChange={(e) => set({ text: e.target.value })} className={FIELD_AREA} /></FormRow>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow label="From"><input type="datetime-local" value={toLocalInput(n.startsAt)} onChange={(e) => { const ts = time(e.target.value); if (ts !== null) set({ startsAt: ts }); }} className={FIELD} /></FormRow>
          <FormRow label="Until" hint={n.kind === 'maintenance' ? undefined : 'Leave it empty while you don’t know.'}><input type="datetime-local" value={toLocalInput(n.endsAt ?? undefined)} onChange={(e) => set({ endsAt: time(e.target.value) })} className={FIELD} /></FormRow>
        </div>
        {wrong && <p role="alert" className="-mt-2 text-xs text-crit">{wrong}</p>}
        {items.length > 0 && (
          <FormRow label="It is about" group hint={n.kind === 'maintenance' ? 'These are shown as under maintenance during that time.' : undefined}>
            <MultiPicker label="It is about" text={n.items.length === 0 ? 'Nothing in particular' : n.items.map((i) => names.get(i)).filter(Boolean).join(', ')} options={items.map((i) => ({ key: i.id, name: i.name }))} value={n.items} onChange={(v) => set({ items: v })} />
          </FormRow>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
