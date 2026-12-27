import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '@/api/client';
import { Markdown } from '@/components/boards/Markdown';
import { Snippet } from '@/components/config/ApiAccess';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { cn } from '@/lib/utils';

interface Schema {
  type?: string | string[];
  description?: string;
  enum?: string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
}
interface Operation {
  tags: string[];
  summary: string;
  description: string;
  parameters?: Array<{ name: string; in: string; description: string; required?: boolean; schema: Schema }>;
  requestBody?: { content: { 'application/json': { schema: Schema } } };
  responses: Record<string, { description: string }>;
}
interface OpenApi {
  info: { description: string };
  tags: Array<{ name: string }>;
  paths: Record<string, Record<string, Operation>>;
}

/** The public API, read from the same document that programs get. */
export default function ApiDocsPage() {
  const { data, isError, isFetching, refetch } = useQuery({ queryKey: ['openapi'], queryFn: () => api.get<OpenApi>('/openapi.json'), staleTime: Infinity });
  if (isError && !data) return <ErrorState title="Unable to load the documentation" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) return <Skeleton className="mx-auto h-96 w-full max-w-[1100px]" />;
  const routes = Object.entries(data.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({ path, method, op })));
  const base = `${window.location.origin}/api`;
  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
      <PageHeader
        title="API"
        actions={
          <a href="/api/openapi.json" target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-surface-border px-2.5 text-xs font-medium text-text-muted hover:bg-surface-hover hover:text-text-primary">
            OpenAPI file <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        }
      >
        Everything a token can reach.{' '}
        <Link to="/settings?tab=api" className="underline decoration-text-faint underline-offset-4 hover:text-text-primary">
          Create a token
        </Link>
      </PageHeader>
      <Panel title="How it works">
        <div className="flex flex-col gap-4">
          <Markdown text={data.info.description} />
          <Snippet code={`curl -H "Authorization: Bearer $NEXORA_TOKEN" ${base}/servers`} />
        </div>
      </Panel>
      {data.tags.map((t) => (
        <Panel key={t.name} title={t.name} flush>
          <ul className="divide-y divide-surface-border/70">
            {routes
              .filter((r) => r.op.tags.includes(t.name))
              .map((r) => (
                <Route key={`${r.method} ${r.path}`} {...r} base={base} />
              ))}
          </ul>
        </Panel>
      ))}
    </div>
  );
}

const typeOf = (s: Schema): string => (s.enum ? s.enum.join(' | ') : s.type === 'array' ? `list of ${s.items ? typeOf(s.items) : 'anything'}` : [s.type ?? 'anything'].flat().join(' or '));

function Route({ path, method, op, base }: { path: string; method: string; op: Operation; base: string }) {
  const [open, setOpen] = useState(false);
  const body = op.requestBody?.content['application/json'].schema;
  const fields = [
    ...(op.parameters ?? []).map((p) => ({ name: p.name, where: p.in === 'path' ? 'in the path' : 'in the address', required: p.required, type: typeOf(p.schema), text: p.description })),
    ...Object.entries(body?.properties ?? {}).map(([name, s]) => ({ name, where: 'in the body', required: body?.required?.includes(name), type: typeOf(s), text: s.description ?? '' })),
  ];
  return (
    <li>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-left hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
        <span className={cn('w-12 shrink-0 font-mono text-xs font-semibold', method === 'get' ? 'text-text-secondary' : 'text-accent')}>{method.toUpperCase()}</span>
        <code className="font-mono text-xs wrap-anywhere text-text-primary">{path}</code>
        <span className="basis-full text-xs text-text-muted sm:ml-auto sm:basis-auto">{op.summary}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 px-4 pt-1 pb-4 text-xs leading-relaxed text-text-secondary">
          <Markdown text={`${op.description} ${op.responses['200']?.description ?? op.responses['201']?.description ?? ''}`} className="text-xs!" />
          {fields.length > 0 && (
            <dl className="flex flex-col gap-2">
              {fields.map((f) => (
                <div key={`${f.where}${f.name}`} className="grid gap-x-4 sm:grid-cols-[220px_minmax(0,1fr)]">
                  <dt>
                    <code className="font-mono text-text-primary">{f.name}</code>
                    <span className="block text-text-muted">
                      {f.where}
                      {f.required && ', required'}
                    </span>
                  </dt>
                  <dd className="min-w-0">
                    {f.text && <Markdown text={f.text} className="text-xs!" />}
                    <span className="font-mono wrap-anywhere text-text-muted">{f.type}</span>
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {method === 'get' && <Snippet code={`curl -H "Authorization: Bearer $NEXORA_TOKEN" "${base}${path}"`} />}
        </div>
      )}
    </li>
  );
}
