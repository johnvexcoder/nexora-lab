import { useMemo, useState, type ReactNode } from 'react';
import { Check, CircleCheck, Info, OctagonAlert, Search, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Popover, PopoverContent, PopoverTrigger, Segmented } from '@/components/ui/primitives';
import { problemText, useAlertRules } from '@/hooks/useAlerts';
import { SEVERITY_META } from '@/lib/constants';
import { describeHosts, type Scope } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { selectServers, useTelemetryStore } from '@/store/telemetry';
import type { AlertHost, AlertSeverity } from '@/types/alerts';

/* ── Severity ───────────────────────────────────────────────────────── */

const ICON: Record<AlertSeverity, LucideIcon> = { critical: OctagonAlert, warning: TriangleAlert, info: Info };

/** Shape and colour say how bad it is; the name is there for everyone else. */
export function SeverityIcon({ severity, resolved, className }: { severity: AlertSeverity; resolved?: boolean; className?: string }) {
  const Icon = resolved ? CircleCheck : ICON[severity];
  const label = resolved ? `Resolved, was ${SEVERITY_META[severity].label.toLowerCase()}` : SEVERITY_META[severity].label;
  return <Icon role="img" aria-label={label} className={cn('size-4 shrink-0', resolved ? 'text-text-muted' : SEVERITY_META[severity].text, className)} />;
}

export function SeverityPicker({ value, onChange, label = 'Severity' }: { value: AlertSeverity; onChange: (s: AlertSeverity) => void; label?: string }) {
  return (
    <Segmented<AlertSeverity>
      label={label}
      value={value}
      onValueChange={onChange}
      options={(['critical', 'warning', 'info'] as const).map((s) => ({
        value: s,
        label: (
          <>
            <SeverityIcon severity={s} className="size-3.5" />
            {SEVERITY_META[s].label}
          </>
        ),
      }))}
    />
  );
}

/* ── Hosts ──────────────────────────────────────────────────────────── */

/** Host names by the key rules use. */
export function useHostNames(): ReadonlyMap<string, string> {
  const { data } = useAlertRules();
  const servers = useTelemetryStore(useShallow(selectServers));
  return useMemo(() => new Map([...servers.map((s) => [s.spec.id, s.spec.name] as const), ...(data?.hosts ?? []).map((h) => [h.key, h.name] as const)]), [data, servers]);
}

/** Pick several things from a list by name, with a search box once it is long. */
export function MultiPicker({
  label,
  text,
  options,
  value,
  onChange,
}: {
  label: string;
  text: string;
  options: Array<{ key: string; name: string }>;
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const [filter, setFilter] = useState('');
  // Something that is gone can still be chosen; show it so it can be dropped
  const gone = value.filter((v) => !options.some((o) => o.key === v)).map((key) => ({ key, name: 'No longer there' }));
  const shown = [...[...options].sort((a, b) => a.name.localeCompare(b.name)), ...gone].filter((o) => o.name.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <Popover onOpenChange={() => setFilter('')}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`${label}: ${text}`} className={cn(FIELD, 'flex min-w-0 items-center text-left hover:border-text-faint/60')}>
          <span className="truncate">{text}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5">
        {options.length > 8 && (
          <label className="mb-1 flex items-center gap-2 rounded-md px-2 text-text-muted">
            <Search className="size-3.5" aria-hidden="true" />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find" aria-label={`Find in ${label.toLowerCase()}`} className="h-8 min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-hidden placeholder:text-text-faint" />
          </label>
        )}
        <ul className="max-h-64 overflow-y-auto" aria-label={label}>
          {shown.map((o) => {
            const on = value.includes(o.key);
            return (
              <li key={o.key}>
                <label className="flex h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 text-[13px] text-text-secondary hover:bg-surface-hover hover:text-text-primary">
                  <input type="checkbox" checked={on} onChange={() => onChange(on ? value.filter((v) => v !== o.key) : [...value, o.key])} className="peer sr-only" />
                  <span aria-hidden="true" className={cn('flex size-4 shrink-0 items-center justify-center rounded-sm border peer-focus-visible:ring-2 peer-focus-visible:ring-accent', on ? 'border-transparent bg-accent text-on-accent' : 'border-surface-border bg-surface-input')}>
                    {on && <Check className="size-3" strokeWidth={3} />}
                  </span>
                  <span className="truncate">{o.name}</span>
                </label>
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-2 py-3 text-center text-xs text-text-muted">Nothing by that name.</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function HostScope({ hosts, scope, canExcept = false, onChange }: { hosts: AlertHost[]; scope: Scope; canExcept?: boolean; onChange: (scope: Scope) => void }) {
  const names = new Map(hosts.map((h) => [h.key, h.name]));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented<Scope['mode']>
        label="Which hosts"
        value={scope.mode}
        onValueChange={(mode) => onChange({ ...scope, mode })}
        options={[{ value: 'all', label: 'All hosts' }, { value: 'only', label: 'Only some' }, ...(canExcept ? [{ value: 'except' as const, label: 'All except' }] : [])]}
      />
      {scope.mode !== 'all' && (
        <div className="min-w-0 flex-1 basis-48">
          <MultiPicker
            label="Hosts"
            text={scope.hosts.length === 0 ? 'Choose hosts' : describeHosts({ hosts: scope.hosts }, names)}
            options={hosts}
            value={scope.hosts}
            onChange={(next) => onChange({ ...scope, hosts: next })}
          />
        </div>
      )}
    </div>
  );
}

/* ── Forms ──────────────────────────────────────────────────────────── */

const CONTROL = 'input-focus rounded-lg border border-surface-border bg-surface-input px-2.5 text-[13px] text-text-primary placeholder:text-text-faint';
export const FIELD = `${CONTROL} h-8 w-full`;
/** Sits within a sentence, as wide as it needs. */
export const FIELD_INLINE = `${CONTROL} h-8 w-auto`;
export const FIELD_AREA = `${CONTROL} w-full py-2 leading-relaxed`;

/** One labelled part of a form. */
export function FormRow({ label, hint, children, group }: { label: string; hint?: ReactNode; children: ReactNode; group?: boolean }) {
  const text = (
    <>
      <span className="text-xs font-medium text-text-secondary">{label}</span>
      {children}
      {hint && <span className="text-xs leading-relaxed text-text-muted">{hint}</span>}
    </>
  );
  // Several controls under one name are a group, not a label
  return group ? (
    <div role="group" aria-label={label} className="flex flex-col gap-1.5">
      {text}
    </div>
  ) : (
    <label className="flex flex-col gap-1.5">{text}</label>
  );
}

export function CheckRow({ checked, onChange, children, hint }: { checked: boolean; onChange: (next: boolean) => void; children: ReactNode; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-[13px] text-text-secondary">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
      <span aria-hidden="true" className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border peer-focus-visible:ring-2 peer-focus-visible:ring-accent', checked ? 'border-transparent bg-accent text-on-accent' : 'border-surface-border bg-surface-input')}>
        {checked && <Check className="size-3" strokeWidth={3} />}
      </span>
      <span>
        {children}
        {hint && <span className="block text-xs leading-relaxed text-text-muted">{hint}</span>}
      </span>
    </label>
  );
}

export function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-lg border border-crit/30 bg-crit/5 px-3 py-2 text-xs text-text-secondary">
      {problemText(error)}
    </p>
  );
}

/** An on/off switch for a row in a list. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default disabled:opacity-60',
        checked ? 'bg-accent' : 'bg-text-faint/60',
      )}
    >
      <span className={cn('inline-block size-3.5 rounded-full bg-white shadow-sm transition-transform', checked ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
  );
}

export const ROW_BUTTON =
  'flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50';

export function QuietNote({ children }: { children: ReactNode }) {
  return <p className="px-6 py-10 text-center text-sm text-text-muted">{children}</p>;
}
