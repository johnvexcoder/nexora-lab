import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Ban, ChartLine, Check, Copy, Filter, ListTree, Server } from 'lucide-react';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { onlyValue, toggleValue, type LogField } from '@/lib/logQuery';
import { formatLogDate, LEVEL_META, metricsAt, prettyJson } from '@/lib/logs';
import { cn } from '@/lib/utils';
import type { LogLine } from '@/types';
import { Message } from './LogRow';

/** Everything about one line, and what to do next with it. */
export function LogLineDetails({ line, terms, query, onQuery, onContext }: { line: LogLine; terms: string[]; query: string; onQuery: (query: string) => void; onContext: () => void }) {
  const [copied, setCopied] = useState(false);
  const json = prettyJson(line.message);
  const fields: Array<[LogField, string, string]> = [
    ['host', 'Host', line.host.name],
    ['container', 'Container', line.container],
    ['unit', 'Unit', line.unit],
    ['level', 'Level', line.level],
  ];

  return (
    <div className="border-y border-surface-border bg-base-soft px-4 py-3">
      <pre className="max-h-80 overflow-auto font-mono text-[11.5px] leading-5 break-words whitespace-pre-wrap text-text-primary">
        <Message text={json ?? line.message} terms={terms} />
      </pre>
      <dl className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
        <Field label="Time">{formatLogDate(line.ts)}</Field>
        {fields.map(
          ([field, label, value]) =>
            value && (
              <Field key={field} label={label}>
                {field === 'level' ? LEVEL_META[line.level].label : value}
                <button type="button" onClick={() => onQuery(onlyValue(query, field, value))} title="Show only these" aria-label={`Show only ${label.toLowerCase()} ${value}`} className={ICON}>
                  <Filter className="size-3" />
                </button>
                <button type="button" onClick={() => onQuery(toggleValue(query, field, value, true))} title="Hide these" aria-label={`Hide ${label.toLowerCase()} ${value}`} className={ICON}>
                  <Ban className="size-3" />
                </button>
              </Field>
            ),
        )}
      </dl>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onContext} className={TOOLBAR_BUTTON}>
          <ListTree className="size-3.5" aria-hidden="true" />
          Surrounding lines
        </button>
        {line.host.id && (
          <>
            <Link to={metricsAt(line.host.id, line.ts)} className={TOOLBAR_BUTTON}>
              <ChartLine className="size-3.5" aria-hidden="true" />
              Metrics at this time
            </Link>
            <Link to={`/servers/${encodeURIComponent(line.host.id)}`} className={TOOLBAR_BUTTON}>
              <Server className="size-3.5" aria-hidden="true" />
              Open host
            </Link>
          </>
        )}
        {navigator.clipboard && (
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(line.message).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1_200);
              })
            }
            className={TOOLBAR_BUTTON}
          >
            {copied ? <Check className="size-3.5 text-success" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
            {copied ? 'Copied' : 'Copy line'}
          </button>
        )}
      </div>
    </div>
  );
}

const ICON =
  'flex size-5 items-center justify-center rounded-sm text-text-muted hover:bg-surface-active hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent';

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <dt className="text-text-muted">{label}</dt>
      <dd className="flex min-w-0 items-center gap-0.5 text-text-secondary">{children}</dd>
    </div>
  );
}
