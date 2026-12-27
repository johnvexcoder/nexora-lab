import { FIELD, MultiPicker } from '@/components/alerts/parts';
import { listNames } from '@/lib/alerts';
import { TIME_RANGES } from '@/store/timeRange';
import type { BoardVariable, PlaceHost } from '@/types/boards';
import type { HistoryRange } from '@/types';

/** What can be picked on a board: its variables, hosts and containers. */
export interface Choices {
  variables: BoardVariable[];
  places: PlaceHost[];
}

const variableName = (v: BoardVariable) => `$${v.name} (${v.label || 'picked at the top'})`;
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

export function Select<T extends string>({ value, onChange, options, label }: { value: T; onChange: (value: T) => void; options: Array<{ value: T; label: string }>; label?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as T)} className={FIELD} aria-label={label}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** Several hosts, or all of them. */
export function HostsPicker({ value, onChange, choices, label = 'Hosts' }: { value: string[]; onChange: (value: string[]) => void; choices: Choices; label?: string }) {
  const options = [...choices.variables.filter((v) => v.kind === 'host').map((v) => ({ key: `$${v.name}`, name: variableName(v) })), ...choices.places.map((p) => ({ key: p.key, name: p.name }))];
  const names = new Map(options.map((o) => [o.key, o.name]));
  return <MultiPicker label={label} text={value.length === 0 ? 'All hosts' : listNames(value.map((v) => names.get(v) ?? 'a host that is gone'))} options={options} value={value} onChange={onChange} />;
}

/** A place that is picked but gone still has to show up, or something else seems to be picked. */
const Gone = ({ value, known }: { value: string; known: boolean }) => (value && !known ? <option value={value}>{value} (not there any more)</option> : null);

export function HostSelect({ value, onChange, choices, none, withVariables = true, label }: { value: string; onChange: (value: string) => void; choices: Choices; none: string; withVariables?: boolean; label?: string }) {
  const variables = withVariables ? choices.variables.filter((v) => v.kind === 'host') : [];
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={FIELD} aria-label={label}>
      <option value="">{none}</option>
      <Gone value={value} known={variables.some((v) => `$${v.name}` === value) || choices.places.some((p) => p.key === value)} />
      {variables.length > 0 && <optgroup label="Variables">{variables.map((v) => <option key={v.name} value={`$${v.name}`}>{variableName(v)}</option>)}</optgroup>}
      <optgroup label="Hosts">{[...choices.places].sort(byName).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</optgroup>
    </select>
  );
}

export function ContainerSelect({ value, onChange, choices, none, withVariables = true, label }: { value: string; onChange: (value: string) => void; choices: Choices; none: string; withVariables?: boolean; label?: string }) {
  const variables = withVariables ? choices.variables.filter((v) => v.kind === 'container') : [];
  const known = variables.some((v) => `$${v.name}` === value) || choices.places.some((p) => p.containers.some((c) => `${p.key}/${c.name}` === value));
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={FIELD} aria-label={label}>
      <option value="">{none}</option>
      <Gone value={value} known={known} />
      {variables.length > 0 && <optgroup label="Variables">{variables.map((v) => <option key={v.name} value={`$${v.name}`}>{variableName(v)}</option>)}</optgroup>}
      {[...choices.places].sort(byName).filter((p) => p.containers.length > 0).map((p) => (
        <optgroup key={p.key} label={p.name}>
          {[...p.containers].sort(byName).map((c) => <option key={c.name} value={`${p.key}/${c.name}`}>{c.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

/** What the dot of a link is about: a host or a container, as `host:…` or `container:…`. */
export function WatchSelect({ value, onChange, choices, label }: { value: string; onChange: (value: string) => void; choices: Choices; label?: string }) {
  const places = [...choices.places].sort(byName);
  const known = places.some((p) => value === `host:${p.key}` || p.containers.some((c) => value === `container:${p.key}/${c.name}`));
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={FIELD} aria-label={label}>
      <option value="">Nothing</option>
      <Gone value={value} known={known} />
      <optgroup label="Hosts">{places.map((p) => <option key={p.key} value={`host:${p.key}`}>{p.name}</option>)}</optgroup>
      {places.filter((p) => p.containers.length > 0).map((p) => (
        <optgroup key={p.key} label={`Containers on ${p.name}`}>
          {[...p.containers].sort(byName).map((c) => <option key={c.name} value={`container:${p.key}/${c.name}`}>{c.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export function RangeSelect({ value, onChange, inherit }: { value: HistoryRange | null; onChange: (value: HistoryRange | null) => void; inherit?: string }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as HistoryRange | null)} className={FIELD}>
      {inherit && <option value="">{inherit}</option>}
      {TIME_RANGES.map((r) => <option key={r.value} value={r.value}>{r.long}</option>)}
    </select>
  );
}

const ZONES = (Intl as { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf?.('timeZone') ?? ['UTC'];

export function ZoneSelect({ value, onChange, here }: { value: string; onChange: (value: string) => void; here?: string }) {
  const zones = value && !ZONES.includes(value) ? [value, ...ZONES] : ZONES;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={FIELD}>
      {here && <option value="">{here}</option>}
      {zones.map((z) => <option key={z} value={z}>{z.replaceAll('_', ' ')}</option>)}
    </select>
  );
}
