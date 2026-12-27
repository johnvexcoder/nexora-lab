import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Ellipsis, LayoutGrid, Maximize, Minimize, Pencil, Plus, Settings2, TriangleAlert, Undo2, X } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { FIELD_INLINE, Problem, ROW_BUTTON } from '@/components/alerts/parts';
import { BoardGrid } from '@/components/boards/BoardGrid';
import { BoardMenu } from '@/components/boards/BoardMenu';
import { BoardSettings } from '@/components/boards/BoardSettings';
import { WIDGET_ICON } from '@/components/boards/icons';
import { SceneProvider } from '@/components/boards/SceneProvider';
import { Stage } from '@/components/boards/Stage';
import { StageBar } from '@/components/boards/StageBar';
import { problemsOf, WidgetSettings } from '@/components/boards/WidgetSettings';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { PageHeader } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { EmptyState, ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Segmented, Tooltip } from '@/components/ui/primitives';
import { useBoard, usePlaces } from '@/hooks/useBoards';
import { dropDraft, hasDraft, useDraft } from '@/hooks/useDraft';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useAvailableRanges } from '@/hooks/useMetrics';
import { choicesFor, currentValues, freshId, makeWidget, nameOf, WIDGET_TYPES, WIDGETS, type Values } from '@/lib/boards';
import { findRoom, tidy } from '@/lib/grid';
import { cn } from '@/lib/utils';
import { parseRange } from '@/store/timeRange';
import type { BoardDetail, BoardVariable, PlaceHost, Widget, WidgetType } from '@/types/boards';
import type { HistoryRange } from '@/types';

const NO_PLACES: PlaceHost[] = [];

export default function BoardPage() {
  const id = useParams().id!;
  const query = useBoard(id);
  if (query.data) return <BoardView key={id} id={id} saved={query.data} />;
  if (!query.isError) return <Skeleton className="h-96 w-full" />;
  return query.error instanceof ApiError && query.error.status === 404 ? (
    <EmptyState title="This dashboard is not there" copy="Somebody deleted it, or it is not shared with you." icon={<LayoutGrid className="size-6" />} action={<Link to="/boards" className={TOOLBAR_BUTTON}>All dashboards</Link>} />
  ) : (
    <ErrorState title="Unable to load this dashboard" onRetry={() => void query.refetch()} retrying={query.isFetching} />
  );
}

type Panel = 'add' | 'board' | 'widget';

function BoardView({ id, saved }: { id: string; saved: BoardDetail }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const editing = saved.canEdit && params.get('edit') === '1';
  const draft = useDraft(id, saved, editing);
  const board = draft.board ?? saved.board;
  const [full, setFull] = useState(false);
  const [leftOver, setLeftOver] = useState(() => hasDraft(id));

  const update = useCallback(
    (changes: Record<string, string | null>) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      }, { replace: true }),
    [setParams],
  );

  const { hosts: places } = usePlaces(editing || board.variables.length > 0);
  const values = useMemo(() => currentValues(board.variables, (name) => params.get(`var-${name}`), places), [board.variables, params, places]);
  const range = parseRange(params.get('range')) ?? board.range;
  const usesRange = board.widgets.some((w) => (w.type === 'chart' || w.type === 'uptime') && w.options.range === null);

  const edit = () => { setLeftOver(false); update({ edit: '1' }); };
  const leave = () => { dropDraft(id); update({ edit: null }); };

  if (full) {
    return (
      <SceneProvider range={range} variables={board.variables} values={values}>
        <Stage fullScreen onExit={() => setFull(false)}>
          {(awake) => (
            <>
              <StageBar name={board.name}>
                <button type="button" onClick={() => setFull(false)} className={cn(ROW_BUTTON, 'transition-opacity', !awake && 'opacity-0')} aria-label="Leave full screen"><Minimize className="size-4" /></button>
              </StageBar>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4"><BoardGrid widgets={board.widgets} fit /></div>
            </>
          )}
        </Stage>
      </SceneProvider>
    );
  }

  return (
    <SceneProvider range={range} variables={board.variables} values={values}>
      {editing && draft.board ? (
        <Editor id={id} saved={saved} draft={draft} places={places ?? NO_PLACES} onLeave={leave} />
      ) : (
        <div className="flex flex-col gap-4">
          <PageHeader
            title={board.name}
            actions={
              <>
                {board.variables.map((v) => <VariablePicker key={v.name} variable={v} variables={board.variables} values={values} places={places ?? NO_PLACES} onPick={(value) => update({ [`var-${v.name}`]: value === v.default ? null : value })} />)}
                {usesRange && <RangePicker value={range} onChange={(r) => update({ range: r === board.range ? null : r })} />}
                <Tooltip content="Full screen">
                  <button type="button" onClick={() => setFull(true)} className={cn(TOOLBAR_BUTTON, 'hidden sm:flex')} aria-label="Full screen"><Maximize className="size-3.5" /></button>
                </Tooltip>
                {saved.canEdit && (
                  <button type="button" onClick={edit} className={TOOLBAR_BUTTON}><Pencil className="size-3.5" aria-hidden="true" />Edit</button>
                )}
                <BoardMenu meta={saved} name={board.name} onDeleted={() => navigate('/boards')}>
                  <button type="button" className={TOOLBAR_BUTTON} aria-label="More"><Ellipsis className="size-3.5" /></button>
                </BoardMenu>
              </>
            }
          >
            <span className="flex min-w-0 items-center gap-x-2">
              <Link to="/boards" className="inline-flex shrink-0 items-center gap-1 rounded-xs hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"><ArrowLeft className="size-3.5" aria-hidden="true" />Dashboards</Link>
              {board.description && <><span className="text-text-faint" aria-hidden="true">·</span><span className="truncate" title={board.description}>{board.description}</span></>}
            </span>
          </PageHeader>
          {leftOver && saved.canEdit && (
            <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-2 text-xs text-text-secondary">
              <span className="mr-auto">You have changes to this dashboard that are not saved.</span>
              <Button variant="ghost" size="sm" onClick={() => { dropDraft(id); setLeftOver(false); }}>Throw them away</Button>
              <Button variant="outline" size="sm" onClick={edit}>Go on editing</Button>
            </div>
          )}
          {board.widgets.length === 0 ? (
            <EmptyState title="Nothing on it yet" copy={saved.canEdit ? 'Add a few widgets, and drag them to where you want them.' : 'Whoever looks after it has not added any widgets.'} icon={<LayoutGrid className="size-6" />} action={saved.canEdit && <Button icon={<Plus />} onClick={edit}>Add widgets</Button>} />
          ) : (
            <BoardGrid widgets={board.widgets} />
          )}
        </div>
      )}
    </SceneProvider>
  );
}

function RangePicker({ value, onChange }: { value: HistoryRange; onChange: (range: HistoryRange) => void }) {
  const ranges = useAvailableRanges();
  return <Segmented<HistoryRange> label="Time" value={value} onValueChange={onChange} options={ranges.map((r) => ({ value: r.value, label: r.label, title: r.long }))} className="no-scrollbar max-w-full overflow-x-auto max-sm:basis-full" />;
}

function VariablePicker({ variable: v, variables, values, places, onPick }: { variable: BoardVariable; variables: BoardVariable[]; values: Values; places: PlaceHost[]; onPick: (value: string) => void }) {
  const choices = choicesFor(v, variables, values, places).sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  const groups = [...new Set(choices.map((c) => c.group))];
  const option = (c: (typeof choices)[number]) => <option key={c.key} value={c.key}>{c.name}</option>;
  return (
    <label className="flex items-center gap-1.5 text-xs text-text-muted">
      {v.label || (v.kind === 'host' ? 'Host' : 'Container')}
      <select value={values[v.name]} onChange={(e) => onPick(e.target.value)} className={cn(FIELD_INLINE, 'max-w-44')}>
        <option value="">{v.kind === 'host' ? 'All hosts' : choices.length === 0 ? 'None there' : 'None'}</option>
        {values[v.name] && !choices.some((c) => c.key === values[v.name]) && <option value={values[v.name]}>{values[v.name]}</option>}
        {groups.length > 1 ? groups.map((g) => <optgroup key={g} label={g}>{choices.filter((c) => c.group === g).map(option)}</optgroup>) : choices.map(option)}
      </select>
    </label>
  );
}

/* ── Editor ─────────────────────────────────────────────────────────── */

function Editor({ id, saved, draft, places, onLeave }: { id: string; saved: BoardDetail; draft: ReturnType<typeof useDraft>; places: PlaceHost[]; onLeave: () => void }) {
  const board = draft.board!;
  const { change, undo, dirty, canUndo } = draft;
  const wide = useMediaQuery('(min-width: 1024px)');
  const client = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(board.widgets.length === 0 ? 'add' : wide ? 'board' : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState<BoardDetail | null>(null);
  const [leaving, setLeaving] = useState(false);

  const widget = board.widgets.find((w) => w.id === selected);
  const choices = useMemo(() => ({ variables: board.variables, places }), [board.variables, places]);
  // A widget that is gone has no settings
  const shown: Panel | null = panel === 'widget' && !widget ? (wide ? 'board' : null) : panel;

  const select = (next: string | null) => {
    setSelected(next);
    setPanel(next ? 'widget' : wide ? 'board' : null);
  };
  const setWidgets = (widgets: Widget[], about: string | null = null) => change({ ...board, widgets }, about);
  const remove = (gone: string) => {
    setWidgets(tidy(board.widgets.filter((w) => w.id !== gone)));
    if (selected === gone) select(null);
  };
  function add(made: Widget) {
    setWidgets([...tidy(board.widgets), made]);
    select(made.id);
    // Once it is there
    window.setTimeout(() => document.getElementById(`widget-${made.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
  }
  const addNew = (type: WidgetType) => add(makeWidget(type, freshId(board.widgets), findRoom(tidy(board.widgets), WIDGETS[type].size)));
  const duplicate = (w: Widget) => add({ ...structuredClone(w), id: freshId(board.widgets), ...findRoom(tidy(board.widgets), w) });

  const save = useCallback(
    async (version: number) => {
      const wrong = board.widgets.map(problemsOf).find(Boolean) ?? (board.name.trim() ? null : 'The dashboard needs a name.');
      if (wrong) return setError(new ApiError('invalid', 400, wrong));
      setSaving(true);
      setError(null);
      try {
        const done = await endpoints.boards.save(id, { ...board, widgets: tidy(board.widgets) }, version);
        client.setQueryData(['boards', 'one', id], done);
        void client.invalidateQueries({ queryKey: ['boards', 'list'] });
        onLeave();
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.message === 'changed') setConflict(await endpoints.boards.get(id).catch(() => null));
        else setError(err);
      } finally {
        setSaving(false);
      }
    },
    [board, client, id, onLeave],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty && !saving) void save(draft.version);
      } else if (e.key.toLowerCase() === 'z' && !e.shiftKey && !typing) {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, saving, save, undo, draft.version]);

  const inside = shown === 'add' ? <Library onAdd={addNew} /> : shown === 'widget' && widget ? (
    <WidgetSettings key={widget.id} widget={widget} choices={choices} onChange={(w, about) => setWidgets(board.widgets.map((x) => (x.id === w.id ? w : x)), about)} onDuplicate={() => duplicate(widget)} onRemove={() => remove(widget.id)} />
  ) : shown === 'board' ? <BoardSettings board={board} choices={choices} onChange={change} /> : null;
  const heading = shown === 'add' ? 'Add a widget' : shown === 'widget' && widget ? WIDGETS[widget.type].label : 'About this dashboard';

  return (
    <div className="flex flex-col gap-4">
      <div className="sticky top-0 z-30 -mx-4 -mt-5 flex flex-wrap items-center gap-2 border-b border-surface-border bg-base/95 px-4 py-2.5 backdrop-blur-md sm:-mx-6 sm:px-6">
        <h1 className="mr-auto min-w-0 truncate text-[15px] font-semibold tracking-tight text-text-primary max-sm:basis-full">
          {board.name || 'No name'}
          <span className="ml-2 text-xs font-normal text-text-muted">{dirty ? 'Not saved yet' : 'Editing'}</span>
        </h1>
        <Button variant="outline" icon={<Plus />} onClick={() => { setSelected(null); setPanel('add'); }}>Add<span className="-ml-1 max-sm:sr-only"> widget</span></Button>
        {!wide && <Button variant="outline" size="icon" onClick={() => setPanel('board')} aria-label="About this dashboard"><Settings2 /></Button>}
        <Tooltip content="Undo" shortcut={['Ctrl', 'Z']}>
          <span><Button variant="outline" size="icon" onClick={undo} disabled={!canUndo} aria-label="Undo"><Undo2 /></Button></span>
        </Tooltip>
        <Button variant="ghost" className="max-sm:ml-auto" onClick={() => (dirty ? setLeaving(true) : onLeave())}>{dirty ? 'Discard' : 'Done'}</Button>
        <Button onClick={() => void save(draft.version)} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save'}</Button>
        {error !== null && <div className="basis-full"><Problem error={error} /></div>}
      </div>
      {!wide && <p className="text-xs text-text-muted">Tap a widget to change it. To move things around, open this on a wider screen.</p>}

      <div className={cn(wide && 'grid grid-cols-[minmax(0,1fr)_320px] items-start gap-4')}>
        <div className="min-w-0">
          {board.widgets.length === 0 ? (
            <EmptyState title="Nothing on it yet" copy="Pick a widget to start with." icon={<LayoutGrid className="size-6" />} action={!wide && <Button icon={<Plus />} onClick={() => setPanel('add')}>Add widget</Button>} />
          ) : (
            <BoardGrid widgets={board.widgets} editing={{ selected, onSelect: select, onChange: (widgets) => setWidgets(widgets), onRemove: remove, canArrange: wide }} />
          )}
        </div>
        {wide ? (
          <aside aria-label={heading} className="card sticky top-16 flex max-h-[calc(100dvh-8.5rem)] flex-col">
            <header className="flex h-10 shrink-0 items-center gap-2 border-b border-surface-border px-4">
              <h2 className="truncate text-[13px] font-medium text-text-primary">{heading}</h2>
              {shown !== 'board' && <button type="button" onClick={() => select(null)} className={cn(ROW_BUTTON, '-mr-2 ml-auto')} aria-label="Close"><X className="size-4" /></button>}
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">{inside}</div>
          </aside>
        ) : (
          <Modal open={inside !== null} onClose={() => { setPanel(null); setSelected(null); }} title={heading} subtitle={widget && shown === 'widget' && nameOf(widget) !== heading ? nameOf(widget) : undefined} footer={shown === 'add' ? undefined : <Button onClick={() => setPanel(null)}>Done</Button>}>
            {inside}
          </Modal>
        )}
      </div>

      <Modal
        open={conflict !== null}
        onClose={() => setConflict(null)}
        title="It was saved in the meantime"
        icon={<TriangleAlert className="size-4" />}
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => { if (conflict) { client.setQueryData(['boards', 'one', id], conflict); draft.restart(conflict); } setConflict(null); }}>Take that version</Button>
            <Button onClick={() => { const v = conflict?.version ?? saved.version; setConflict(null); void save(v); }}>Save mine</Button>
          </>
        }
      >
        <p className="text-sm text-text-secondary">{conflict?.updatedBy ?? 'Somebody'} saved this dashboard while you worked on it. Only one version can stay: yours replaces that one, or your changes are lost.</p>
      </Modal>
      <Modal
        open={leaving}
        onClose={() => setLeaving(false)}
        title="Discard your changes?"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setLeaving(false)}>Keep editing</Button>
            <Button variant="danger" onClick={onLeave}>Discard</Button>
          </>
        }
      >
        <p className="text-sm text-text-secondary">The dashboard stays as it was saved last.</p>
      </Modal>
    </div>
  );
}

function Library({ onAdd }: { onAdd: (type: WidgetType) => void }) {
  return (
    <ul className="-mx-2 flex flex-col">
      {WIDGET_TYPES.map((type) => {
        const Icon = WIDGET_ICON[type];
        return (
          <li key={type}>
            <button type="button" onClick={() => onAdd(type)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-surface-border bg-surface-input text-text-secondary"><Icon className="size-4" aria-hidden="true" /></span>
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-text-primary">{WIDGETS[type].label}</span>
                <span className="block truncate text-xs text-text-muted">{WIDGETS[type].hint}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
