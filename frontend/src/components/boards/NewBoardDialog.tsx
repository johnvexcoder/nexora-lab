import { useRef, useState } from 'react';
import { FileUp, LayoutGrid } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { CheckRow, FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { useBoardAction, useBoardTemplates } from '@/hooks/useBoards';
import { fromFile } from '@/lib/boards';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { Board } from '@/types/boards';
import { BoardThumb } from './BoardThumb';

const EMPTY: Board = { name: 'New dashboard', description: '', range: '1h', variables: [], widgets: [] };

/** A new board: empty, from a template, or from a file. */
export function NewBoardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useBoardTemplates(open);
  const canShare = useAuthStore((s) => s.has)('dashboard.configure');
  const [from, setFrom] = useState('');
  const [file, setFile] = useState<Board | null>(null);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const create = useBoardAction(({ board, share }: { board: Board; share: boolean }) => endpoints.boards.create(board, share));

  const starts = [{ id: '', board: EMPTY, hint: 'Put it together yourself.' }, ...(data?.templates ?? []).map((t) => ({ ...t, hint: t.board.description }))];
  const chosen = file && from === 'file' ? file : (starts.find((s) => s.id === from)?.board ?? EMPTY);

  function close() {
    create.reset();
    setFrom('');
    setFile(null);
    setName('');
    setShared(false);
    setUnreadable(null);
    onClose();
  }

  async function read(picked: File | undefined) {
    if (!picked) return;
    setUnreadable(null);
    create.reset();
    try {
      setFile(fromFile(await picked.text()));
      setFrom('file');
    } catch (err) {
      setUnreadable(err instanceof Error ? err.message : 'This file could not be read.');
    }
  }

  function submit() {
    const board = { ...chosen, name: name.trim() || chosen.name };
    create.mutate({ board, share: shared }, {
      onSuccess: (made) => {
        close();
        navigate(`/boards/${made.id}?edit=1`);
      },
    });
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="New dashboard"
      subtitle="Everything can be changed later."
      icon={<LayoutGrid className="size-4" />}
      size="lg"
      busy={create.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={create.isPending}>Cancel</Button>
          <Button onClick={submit} disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create dashboard'}</Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <FormRow label="Name">
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={chosen.name} className={FIELD} />
        </FormRow>
        <FormRow label="Start with" group>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {starts.map((s) => (
              <Choice key={s.id} on={from === s.id} name={s.id ? s.board.name : 'Empty'} hint={s.hint} onPick={() => setFrom(s.id)}>
                <BoardThumb widgets={s.board.widgets} className="h-16" />
              </Choice>
            ))}
            {!data && <Skeleton className="h-32" />}
            <Choice on={from === 'file'} name={file ? file.name : 'From a file'} hint={file ? `${file.widgets.length} widgets` : 'One that was exported, here or elsewhere.'} onPick={() => (file && from !== 'file' ? setFrom('file') : input.current?.click())}>
              {file ? <BoardThumb widgets={file.widgets} className="h-16" /> : <span className="flex h-16 items-center justify-center text-text-muted"><FileUp className="size-5" aria-hidden="true" /></span>}
            </Choice>
          </div>
        </FormRow>
        <input ref={input} type="file" accept=".json,application/json" className="hidden" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} aria-label="Dashboard file" />
        {unreadable && <p role="alert" className="text-xs text-crit">{unreadable}</p>}
        {canShare && <CheckRow checked={shared} onChange={setShared} hint="Everybody who signs in can see it. Only administrators can change it.">Share it with everyone</CheckRow>}
        <Problem error={create.error} />
      </form>
    </Modal>
  );
}

function Choice({ on, name, hint, onPick, children }: { on: boolean; name: string; hint: string; onPick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cn('flex min-w-0 flex-col overflow-hidden rounded-lg border bg-surface-input text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent', on ? 'border-accent' : 'border-surface-border hover:border-text-faint')}
    >
      <span className="block w-full border-b border-surface-border bg-base p-2">{children}</span>
      <span className="block w-full p-2">
        <span className="block truncate text-[13px] font-medium text-text-primary">{name}</span>
        <span className="mt-0.5 line-clamp-2 block text-xs text-text-muted">{hint}</span>
      </span>
    </button>
  );
}
