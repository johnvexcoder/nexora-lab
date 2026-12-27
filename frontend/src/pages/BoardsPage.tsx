import { useState } from 'react';
import { Ellipsis, LayoutGrid, Plus, Search, Users } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { ROW_BUTTON } from '@/components/alerts/parts';
import { BoardMenu } from '@/components/boards/BoardMenu';
import { BoardThumb } from '@/components/boards/BoardThumb';
import { NewBoardDialog } from '@/components/boards/NewBoardDialog';
import { StatusTab } from '@/components/boards/StatusTab';
import { WallsTab } from '@/components/boards/WallsTab';
import { PageHeader } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { EmptyState, ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { useBoards } from '@/hooks/useBoards';
import { useClock } from '@/hooks/useClock';
import { formatSpan } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { BoardSummary } from '@/types/boards';

const TABS = [
  { id: 'boards', label: 'Dashboards' },
  { id: 'walls', label: 'Wallboards' },
  { id: 'status', label: 'Status page' },
] as const;
const SEARCH_FROM = 9;

export default function BoardsPage() {
  const [params] = useSearchParams();
  const canConfigure = useAuthStore((s) => s.has)('dashboard.configure');
  const [creating, setCreating] = useState(false);
  const tabs = TABS.filter((t) => t.id === 'boards' || canConfigure);
  const tab = tabs.find((t) => t.id === params.get('tab'))?.id ?? 'boards';

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
      <PageHeader title="Dashboards" actions={tab === 'boards' && <Button icon={<Plus />} onClick={() => setCreating(true)}>New dashboard</Button>}>
        What you want to see together, in one place
      </PageHeader>
      {tabs.length > 1 && (
        <nav aria-label="Dashboards" className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto border-b border-surface-border px-4 sm:mx-0 sm:px-0">
          {tabs.map((t) => (
            <Link
              key={t.id}
              to={t.id === 'boards' ? '/boards' : `/boards?tab=${t.id}`}
              aria-current={tab === t.id ? 'page' : undefined}
              className={cn(
                '-mb-px flex h-9 shrink-0 items-center border-b-2 px-2.5 text-[13px] font-medium transition-colors focus-visible:rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
                tab === t.id ? 'border-accent text-text-primary' : 'border-transparent text-text-muted hover:text-text-primary',
              )}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      )}
      {tab === 'boards' && <List onCreate={() => setCreating(true)} />}
      {tab === 'walls' && <WallsTab />}
      {tab === 'status' && <StatusTab />}
      <NewBoardDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function List({ onCreate }: { onCreate: () => void }) {
  const { data, isError, isFetching, refetch } = useBoards();
  const [text, setText] = useState('');
  const now = useClock(60_000).getTime();
  if (isError && !data) return <ErrorState title="Unable to load the dashboards" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) return <Skeleton className="h-56" />;
  if (data.boards.length === 0) {
    return <EmptyState title="No dashboards yet" copy="Start from a template or an empty one, and put your hosts, charts, logs and links where you want them." icon={<LayoutGrid className="size-6" />} action={<Button icon={<Plus />} onClick={onCreate}>New dashboard</Button>} />;
  }
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = data.boards.filter((b) => words.every((w) => `${b.name} ${b.description}`.toLowerCase().includes(w))).sort((a, b) => a.name.localeCompare(b.name));
  const groups = [
    { name: 'Shared with everyone', list: found.filter((b) => b.shared) },
    { name: 'Only for you', list: found.filter((b) => !b.shared) },
  ].filter((g) => g.list.length > 0);

  return (
    <>
      {data.boards.length >= SEARCH_FROM && (
        <label className="relative max-w-xs">
          <span className="sr-only">Find a dashboard</span>
          <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-text-muted" aria-hidden="true" />
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a dashboard" className="input-focus h-8 w-full rounded-lg border border-surface-border bg-surface-input pr-2.5 pl-8.5 text-[13px] text-text-primary placeholder:text-text-muted" />
        </label>
      )}
      {groups.length === 0 && <p className="py-8 text-center text-sm text-text-muted">None is called that.</p>}
      {groups.map((g) => (
        <section key={g.name} aria-label={g.name}>
          <h2 className="mb-2 text-[13px] font-medium text-text-secondary">{g.name}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {g.list.map((b) => <Card key={b.id} board={b} now={now} />)}
          </ul>
        </section>
      ))}
    </>
  );
}

function Card({ board: b, now }: { board: BoardSummary; now: number }) {
  return (
    <li className="card group relative flex min-w-0 flex-col overflow-hidden transition-colors hover:border-text-faint/60">
      <div className="border-b border-surface-border bg-base px-3 pt-3">
        <BoardThumb widgets={b.widgets} className="h-24" />
      </div>
      <div className="flex items-start gap-2 py-2.5 pr-2 pl-3.5">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-medium">
            <Link to={`/boards/${b.id}`} className="text-text-primary outline-hidden after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset">{b.name}</Link>
          </h3>
          <p className="truncate text-xs text-text-muted">{b.description || (b.widgets.length === 0 ? 'Empty' : b.widgets.length === 1 ? '1 widget' : `${b.widgets.length} widgets`)}</p>
          <p className="mt-1 flex items-center gap-1.5 truncate text-xs text-text-faint">
            {b.shared && <Users className="size-3.5 shrink-0" aria-hidden="true" />}
            <span className="truncate text-text-muted">{b.mine || !b.owner ? '' : `${b.owner}, `}{now - b.updatedAt < 60_000 ? 'changed just now' : `changed ${formatSpan(now - b.updatedAt)} ago`}</span>
          </p>
        </div>
        <div className="relative z-10">
          <BoardMenu meta={b} name={b.name}>
            <button type="button" className={ROW_BUTTON} aria-label={`More for ${b.name}`}><Ellipsis className="size-4" /></button>
          </BoardMenu>
        </div>
      </div>
    </li>
  );
}
