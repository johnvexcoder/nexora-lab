import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Copy, Plus, Trash2 } from 'lucide-react';
import { CheckRow, FIELD, FIELD_AREA, FormRow, ROW_BUTTON, SeverityPicker } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger, Segmented } from '@/components/ui/primitives';
import { BOARD_METRICS, CALC_LABEL, canSum, COLUMN_LABEL, defaultTitle, isMetric, METRIC_LABEL, SUBJECT_LABEL, WIDGETS } from '@/lib/boards';
import { QUICK_ACTION_ICONS } from '@/lib/quickActionIcons';
import { cn } from '@/lib/utils';
import type { AlertSeverity } from '@/types/alerts';
import type { BoardLink, Calc, StatSubject, TableColumn, Widget, WidgetOf, WidgetOptions, WidgetType } from '@/types/boards';
import { ContainerSelect, HostSelect, HostsPicker, RangeSelect, Select, WatchSelect, ZoneSelect, type Choices } from './pickers';

const metricOptions = BOARD_METRICS.map((m) => ({ value: m, label: METRIC_LABEL[m] }));

/** Everything one can tell a widget. What changes shows on the board at once. */
export function WidgetSettings({ widget, choices, onChange, onDuplicate, onRemove }: { widget: Widget; choices: Choices; onChange: (widget: Widget, about: string) => void; onDuplicate: () => void; onRemove: () => void }) {
  const set = (options: object, about: string) => onChange({ ...widget, options: { ...widget.options, ...options } } as Widget, `${widget.id} ${about}`);
  return (
    <div className="flex flex-col gap-4">
      <FormRow label="Title">
        <input value={widget.title} maxLength={80} onChange={(e) => onChange({ ...widget, title: e.target.value }, `${widget.id} title`)} placeholder={defaultTitle(widget) || 'None'} className={FIELD} />
      </FormRow>
      <Options widget={widget} set={set} choices={choices} />
      <div className="flex items-center gap-2 border-t border-surface-border pt-4">
        <Button variant="outline" size="sm" icon={<Copy />} onClick={onDuplicate}>Duplicate</Button>
        <Button variant="ghost" size="sm" icon={<Trash2 />} onClick={onRemove} className="text-crit!">Remove</Button>
      </div>
    </div>
  );
}

type SetOptions = (options: object, about: string) => void;
type Form<T extends WidgetType> = (props: { o: WidgetOptions[T]; set: (options: Partial<WidgetOptions[T]>, about?: string) => void; choices: Choices }) => ReactNode;

function Options({ widget, set, choices }: { widget: Widget; set: SetOptions; choices: Choices }) {
  const Form = FORMS[widget.type] as Form<WidgetType>;
  return <Form o={widget.options} set={(options, about) => set(options, about ?? Object.keys(options).join())} choices={choices} />;
}

const Hosts = ({ value, set, choices }: { value: string[]; set: (o: { hosts: string[] }) => void; choices: Choices }) => (
  <FormRow label="Hosts" group>
    <HostsPicker value={value} onChange={(hosts) => set({ hosts })} choices={choices} />
  </FormRow>
);

function Limit({ value, min, max, label, onChange }: { value: number; min: number; max: number; label: string; onChange: (n: number) => void }) {
  // While typing it may be out of range, or empty
  const [text, setText] = useState(String(value));
  return (
    <FormRow label={label}>
      <input
        type="number" inputMode="numeric" min={min} max={max} value={text} className={cn(FIELD, 'w-24!')}
        onChange={(e) => { setText(e.target.value); const n = e.target.valueAsNumber; if (Number.isInteger(n) && n >= min && n <= max) onChange(n); }}
        onBlur={() => setText(String(value))}
      />
    </FormRow>
  );
}

const FORMS: { [T in WidgetType]: Form<T> } = {
  stat: ({ o, set, choices }) => {
    const calcs = (['avg', 'max', 'min', ...(canSum(o.show) ? ['sum'] : [])] as Calc[]).map((c) => ({ value: c, label: CALC_LABEL[c] }));
    return (
      <>
        <FormRow label="Show">
          <Select<StatSubject> value={o.show} onChange={(show) => set({ show, calc: o.calc === 'sum' && !canSum(show) ? 'avg' : o.calc })} options={(Object.keys(SUBJECT_LABEL) as StatSubject[]).map((s) => ({ value: s, label: SUBJECT_LABEL[s] }))} />
        </FormRow>
        <Hosts value={o.hosts} set={set} choices={choices} />
        {isMetric(o.show) && (
          <>
            <FormRow label="Of several hosts, show the" group>
              <Segmented<Calc> label="Of several hosts, show the" value={o.calc} onValueChange={(calc) => set({ calc })} options={calcs} />
            </FormRow>
            <CheckRow checked={o.trend} onChange={(trend) => set({ trend })}>Draw the last few minutes next to it</CheckRow>
          </>
        )}
      </>
    );
  },
  gauge: ({ o, set, choices }) => (
    <>
      <FormRow label="Metric">
        <Select value={o.metric} onChange={(metric) => set({ metric })} options={(['cpu', 'ram', 'disk', 'temp'] as const).map((m) => ({ value: m, label: METRIC_LABEL[m] }))} />
      </FormRow>
      <Hosts value={o.hosts} set={set} choices={choices} />
      <FormRow label="Of several hosts, show the" group>
        <Segmented label="Of several hosts, show the" value={o.calc} onValueChange={(calc) => set({ calc })} options={[{ value: 'avg', label: 'Average' }, { value: 'max', label: 'Highest' }]} />
      </FormRow>
    </>
  ),
  chart: ({ o, set, choices }) => (
    <>
      <FormRow label="Metric">
        <Select value={o.metric} onChange={(metric) => set({ metric })} options={metricOptions} />
      </FormRow>
      <FormRow label="Hosts" group hint="Of more than five hosts, it draws the five busiest.">
        <HostsPicker value={o.hosts} onChange={(hosts) => set({ hosts })} choices={choices} />
      </FormRow>
      <FormRow label="Time">
        <RangeSelect value={o.range} onChange={(range) => set({ range })} inherit="As picked at the top" />
      </FormRow>
      <FormRow label="Value per point" group>
        <Segmented label="Value per point" value={o.agg} onValueChange={(agg) => set({ agg })} options={[{ value: 'avg', label: 'Average' }, { value: 'max', label: 'Peak' }]} />
      </FormRow>
      <CheckRow checked={o.compare} onChange={(compare) => set({ compare })} hint="Dashed lines show the same length of time just before.">Compare to before</CheckRow>
    </>
  ),
  table: ({ o, set, choices }) => (
    <>
      <Hosts value={o.hosts} set={set} choices={choices} />
      <FormRow label="Columns" group>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(COLUMN_LABEL) as TableColumn[]).map((c) => (
            <CheckRow key={c} checked={o.columns.includes(c)} onChange={(on) => set({ columns: (Object.keys(COLUMN_LABEL) as TableColumn[]).filter((x) => (x === c ? on : o.columns.includes(x))) })}>{COLUMN_LABEL[c]}</CheckRow>
          ))}
        </div>
      </FormRow>
    </>
  ),
  top: ({ o, set, choices }) => (
    <>
      <FormRow label="Metric">
        <Select value={o.metric} onChange={(metric) => set({ metric })} options={metricOptions} />
      </FormRow>
      <FormRow label="Look at" group>
        <Segmented label="Look at" value={o.of} onValueChange={(of) => set({ of })} options={[{ value: 'all', label: 'Everything' }, { value: 'hosts', label: 'Physical' }, { value: 'guests', label: 'VMs and LXC' }]} />
      </FormRow>
      <Hosts value={o.hosts} set={set} choices={choices} />
      <Limit label="How many" value={o.limit} min={3} max={20} onChange={(limit) => set({ limit })} />
    </>
  ),
  host: ({ o, set, choices }) => (
    <FormRow label="Host">
      <HostSelect value={o.host} onChange={(host) => set({ host })} choices={choices} none="Pick a host" />
    </FormRow>
  ),
  container: ({ o, set, choices }) => (
    <FormRow label="Container">
      <ContainerSelect value={o.container} onChange={(container) => set({ container })} choices={choices} none="Pick a container" />
    </FormRow>
  ),
  uptime: ({ o, set, choices }) => (
    <>
      <Hosts value={o.hosts} set={set} choices={choices} />
      <FormRow label="Time">
        <RangeSelect value={o.range} onChange={(range) => set({ range })} inherit="As picked at the top" />
      </FormRow>
    </>
  ),
  alerts: ({ o, set, choices }) => (
    <>
      <FormRow label="Severity" group>
        <CheckRow checked={o.severity === null} onChange={(all) => set({ severity: all ? null : 'critical' })}>Any severity</CheckRow>
        {o.severity !== null && <SeverityPicker value={o.severity} onChange={(severity: AlertSeverity) => set({ severity })} />}
      </FormRow>
      <FormRow label="Host">
        <HostSelect value={o.host} onChange={(host) => set({ host })} choices={choices} none="All hosts" />
      </FormRow>
      <CheckRow checked={o.resolved} onChange={(resolved) => set({ resolved })}>Also show what is resolved</CheckRow>
      <Limit label="How many at most" value={o.limit} min={3} max={50} onChange={(limit) => set({ limit })} />
    </>
  ),
  logs: ({ o, set }) => (
    <>
      <FormRow label="Search" hint={<>As on the Logs page, like <code>level:error -unit:cron</code>. Variables work too: <code>host:$host</code>.</>}>
        <input value={o.query} maxLength={1000} onChange={(e) => set({ query: e.target.value })} spellCheck={false} autoCapitalize="off" placeholder="Everything" className={cn(FIELD, 'font-mono text-xs!')} />
      </FormRow>
      <Limit label="Lines" value={o.limit} min={5} max={200} onChange={(limit) => set({ limit })} />
      <CheckRow checked={o.wrap} onChange={(wrap) => set({ wrap })}>Break long lines</CheckRow>
    </>
  ),
  topology: () => <p className="text-xs text-text-muted">It shows everything Nexora knows of. There is nothing to set.</p>,
  links: ({ o, set, choices }) => <LinksForm links={o.links} choices={choices} onChange={(links, about) => set({ links }, about)} />,
  text: ({ o, set }) => (
    <FormRow label="Text" hint={<>Markdown: <code># Title</code>, <code>**bold**</code>, <code>*italic*</code>, <code>- list</code>, <code>- [ ] to do</code>, <code>[name](https://…)</code>.</>}>
      <textarea value={o.text} maxLength={10_000} onChange={(e) => set({ text: e.target.value })} rows={12} className={cn(FIELD_AREA, 'font-mono text-xs!')} />
    </FormRow>
  ),
  clock: ({ o, set }) => (
    <>
      <FormRow label="Time zone">
        <ZoneSelect value={o.timeZone} onChange={(timeZone) => set({ timeZone })} here="Of whoever looks at it" />
      </FormRow>
      <CheckRow checked={o.seconds} onChange={(seconds) => set({ seconds })}>Show seconds</CheckRow>
    </>
  ),
};

/* ── Links ──────────────────────────────────────────────────────────── */

function LinksForm({ links, choices, onChange }: { links: BoardLink[]; choices: Choices; onChange: (links: BoardLink[], about?: string) => void }) {
  const [open, setOpen] = useState<number | null>(links.length === 0 ? null : links.length === 1 ? 0 : null);
  const set = (i: number, change: Partial<BoardLink>) => onChange(links.map((l, n) => (n === i ? { ...l, ...change } : l)), `link ${i} ${Object.keys(change).join()}`);
  const swap = (i: number, j: number) => {
    const next = [...links];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
    setOpen((o) => (o === i ? j : o === j ? i : o));
  };
  return (
    <FormRow label="Links" group>
      <ul className="flex flex-col gap-2">
        {links.map((l, i) => {
          const on = open === i;
          const Icon = QUICK_ACTION_ICONS[l.icon] ?? QUICK_ACTION_ICONS.globe;
          return (
            <li key={i} className="rounded-lg border border-surface-border">
              <div className="flex items-center gap-0.5 pr-1">
                <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : i)} className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                  <Icon className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{l.name || <span className="text-text-muted">New link</span>}</span>
                  <ChevronDown className={cn('size-3.5 shrink-0 text-text-muted transition-transform', on && 'rotate-180')} aria-hidden="true" />
                </button>
              </div>
              {on && (
                <div className="flex flex-col gap-3 border-t border-surface-border p-2.5">
                  <FormRow label="Name"><input value={l.name} maxLength={60} onChange={(e) => set(i, { name: e.target.value })} className={FIELD} /></FormRow>
                  <FormRow label="Address"><input value={l.url} maxLength={2000} type="url" onChange={(e) => set(i, { url: e.target.value })} placeholder="https://nas.lan" spellCheck={false} className={FIELD} /></FormRow>
                  <FormRow label="Description"><input value={l.description} maxLength={120} onChange={(e) => set(i, { description: e.target.value })} placeholder="The address, if left empty" className={FIELD} /></FormRow>
                  <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
                    <FormRow label="Icon" group><IconPicker value={l.icon} onChange={(icon) => set(i, { icon })} /></FormRow>
                    <FormRow label="Its dot shows"><WatchSelect value={l.watch} onChange={(watch) => set(i, { watch })} choices={choices} /></FormRow>
                  </div>
                  <div className="flex items-center gap-1">
                    <button type="button" className={ROW_BUTTON} disabled={i === 0} onClick={() => swap(i, i - 1)} aria-label="Move up"><ArrowUp className="size-4" /></button>
                    <button type="button" className={ROW_BUTTON} disabled={i === links.length - 1} onClick={() => swap(i, i + 1)} aria-label="Move down"><ArrowDown className="size-4" /></button>
                    <button type="button" className={cn(ROW_BUTTON, 'ml-auto hover:text-crit!')} onClick={() => { onChange(links.filter((_, n) => n !== i)); setOpen(null); }} aria-label={`Remove ${l.name || 'link'}`}><Trash2 className="size-4" /></button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <Button variant="outline" size="sm" icon={<Plus />} className="self-start" disabled={links.length >= 60} onClick={() => { onChange([...links, { name: '', url: 'https://', description: '', icon: 'globe', watch: '' }]); setOpen(links.length); }}>
        Add a link
      </Button>
    </FormRow>
  );
}

function IconPicker({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  const Icon = QUICK_ACTION_ICONS[value] ?? QUICK_ACTION_ICONS.globe;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Icon: ${value}`} className={cn(FIELD, 'flex w-12! items-center justify-center')}>
          <Icon className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="grid w-60 grid-cols-7 gap-0.5 p-1.5">
        {Object.entries(QUICK_ACTION_ICONS).map(([key, Choice]) => (
          <PopoverClose key={key} asChild>
            <button type="button" aria-label={key} title={key} aria-pressed={key === value} onClick={() => onChange(key)} className={cn(ROW_BUTTON, 'size-8!', key === value && 'bg-surface-active text-text-primary')}>
              <Choice className="size-4" />
            </button>
          </PopoverClose>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** Whether anything in it would be refused, so that it can be said before saving. */
export function problemsOf(w: Widget): string | null {
  if (w.type !== 'links') return null;
  const bad = (w as WidgetOf<'links'>).options.links.find((l) => !l.name.trim() || !/^https?:\/\/[^\s]+$/i.test(l.url.trim()));
  return bad ? `${w.title || WIDGETS.links.label}: ${bad.name.trim() ? `“${bad.name}” needs an address like https://nas.lan` : 'a link has no name'}` : null;
}
