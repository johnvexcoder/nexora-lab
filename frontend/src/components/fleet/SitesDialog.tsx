import { useState, type FormEvent } from 'react';
import { ChevronRight, MapPin, Plus } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { ConfirmModal, Modal } from '@/components/ui/Modal';
import { useSiteAction, useSites } from '@/hooks/useSites';
import { comesAlong, EMPTY_SITE, inOrder } from '@/lib/sites';
import { cn } from '@/lib/utils';
import type { Place, Site, SiteInput } from '@/types/sites';

const FORM = 'site-form';

/** Make sites, and say which hosts are where. */
export function SitesDialog({ onClose }: { onClose: () => void }) {
  const { data } = useSites();
  const [editing, setEditing] = useState<Site | 'new' | null>(null);
  if (!data) return null;
  if (editing) return <SiteForm site={editing === 'new' ? null : editing} sites={data.sites} places={data.places ?? []} onClose={() => setEditing(null)} />;
  return (
    <Modal
      open
      onClose={onClose}
      title="Sites"
      subtitle="For hosts in more than one place"
      icon={<MapPin className="size-4" />}
      footer={<Button onClick={() => setEditing('new')}><Plus className="size-3.5" /> Add a site</Button>}
    >
      {data.sites.length === 0 ? (
        <p className="text-sm text-text-muted">No sites yet. Add one for each place, such as Home, Garage or a rented server, and put your hosts in them. Nexora then shows how each place is doing.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {data.sites.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => setEditing(s)} className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-surface-border bg-surface-input px-4 py-3 text-left transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text-primary">{s.name}</span>
                  <span className="block truncate text-xs text-text-muted">{[`${s.total} host${s.total === 1 ? '' : 's'}`, s.note].filter(Boolean).join(' · ')}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function SiteForm({ site, sites, places, onClose }: { site: Site | null; sites: Site[]; places: Place[]; onClose: () => void }) {
  const [form, setForm] = useState<SiteInput>(site ? { name: site.name, note: site.note, hosts: site.own ?? [] } : EMPTY_SITE);
  const [leaving, setLeaving] = useState(false);
  const save = useSiteAction((input: SiteInput) => (site ? endpoints.sites.update(site.id, input) : endpoints.sites.create(input)));
  const remove = useSiteAction(() => endpoints.sites.remove(site!.id));
  const chosen = new Set(form.hosts);
  const others = new Map(sites.filter((s) => s.id !== site?.id).flatMap((s) => (s.own ?? []).map((key) => [key, s.name] as const)));

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate(form, { onSuccess: onClose });
  }
  const toggle = (key: string) => setForm((f) => ({ ...f, hosts: f.hosts.includes(key) ? f.hosts.filter((h) => h !== key) : [...f.hosts, key] }));

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={site ? site.name : 'New site'}
        icon={<MapPin className="size-4" />}
        busy={save.isPending}
        footer={
          <>
            {site && <Button variant="danger" className="mr-auto" onClick={() => setLeaving(true)}>Delete</Button>}
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" form={FORM} disabled={!form.name.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </>
        }
      >
        <form id={FORM} onSubmit={submit} className="flex flex-col gap-4">
          <FormRow label="Name">
            <input autoFocus value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} maxLength={60} placeholder="Home" className={FIELD} />
          </FormRow>
          <FormRow label="Note" hint="Optional. For example an address, or who to call.">
            <input value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} maxLength={200} className={FIELD} />
          </FormRow>
          <fieldset>
            <legend className="text-xs font-medium text-text-secondary">Hosts there</legend>
            <p className="mt-0.5 text-xs text-text-muted">What runs on a machine comes along with it.</p>
            <ul className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-surface-border bg-surface-input p-1">
              {inOrder(places).map((p) => {
                const along = comesAlong(p, places, chosen);
                const own = chosen.has(p.key);
                return (
                  <li key={p.key}>
                    <label style={{ paddingLeft: `${0.625 + p.depth * 1.25}rem` }} className={cn('flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg pr-2.5 text-sm hover:bg-surface-hover', own || along ? 'text-text-primary' : 'text-text-secondary')}>
                      <input type="checkbox" checked={own} onChange={() => toggle(p.key)} className="size-4 accent-(--color-accent)" />
                      <span className="min-w-0 flex-1 truncate">{p.name}</span>
                      <span className="shrink-0 text-xs text-text-muted">{own ? (others.has(p.key) ? `moves from ${others.get(p.key)}` : '') : others.has(p.key) ? others.get(p.key) : along ? `with ${along.name}` : ''}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
          <Problem error={save.error} />
        </form>
      </Modal>
      <ConfirmModal
        open={leaving}
        title={`Delete ${site?.name}?`}
        description="Its hosts stay as they are. They are just not in a site any more."
        confirmLabel="Delete site"
        busy={remove.isPending}
        onConfirm={() => remove.mutate(undefined, { onSuccess: onClose })}
        onClose={() => setLeaving(false)}
      />
    </>
  );
}
