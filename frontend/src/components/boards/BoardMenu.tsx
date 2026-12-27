import { useState, type ReactNode } from 'react';
import { Copy, Download, Lock, Trash2, Users } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { Problem } from '@/components/alerts/parts';
import { ConfirmModal } from '@/components/ui/Modal';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/primitives';
import { useBoardAction } from '@/hooks/useBoards';
import { dropDraft } from '@/hooks/useDraft';
import { fileName, toFile } from '@/lib/boards';
import { useAuthStore } from '@/store/auth';
import type { BoardMeta } from '@/types/boards';

/** What one can do with a board besides looking at it. */
export function BoardMenu({ meta, name, children, onDeleted }: { meta: BoardMeta; name: string; children: ReactNode; onDeleted?: () => void }) {
  const canShare = useAuthStore((s) => s.has)('dashboard.configure');
  const navigate = useNavigate();
  const [asking, setAsking] = useState<'delete' | 'unshare' | null>(null);
  const share = useBoardAction((shared: boolean) => endpoints.boards.share(meta.id, shared));
  const remove = useBoardAction(() => endpoints.boards.remove(meta.id));
  const copy = useBoardAction(async () => {
    const { board } = await endpoints.boards.get(meta.id);
    return endpoints.boards.create({ ...board, name: `${board.name.slice(0, 73)} (copy)` }, false);
  });
  const save = useBoardAction(async () => {
    const { board } = await endpoints.boards.get(meta.id);
    const url = URL.createObjectURL(new Blob([toFile(board)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName(board.name);
    a.click();
    URL.revokeObjectURL(url);
  });
  const error = share.error ?? copy.error ?? save.error;

  return (
    <>
      <Menu>
        <MenuTrigger asChild>{children}</MenuTrigger>
        <MenuContent className="min-w-52">
          <MenuItem icon={<Copy />} onSelect={() => copy.mutate(undefined, { onSuccess: (made) => navigate(`/boards/${made.id}`) })}>Make a copy for me</MenuItem>
          <MenuItem icon={<Download />} onSelect={() => save.mutate(undefined)}>Export as a file</MenuItem>
          {canShare && (meta.shared || meta.mine) && (
            <MenuItem icon={meta.shared ? <Lock /> : <Users />} onSelect={() => (meta.shared ? setAsking('unshare') : share.mutate(true))}>
              {meta.shared ? 'Stop sharing' : 'Share with everyone'}
            </MenuItem>
          )}
          {meta.canEdit && (
            <>
              <MenuSeparator />
              <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => setAsking('delete')}>Delete</MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
      {error && <div className="fixed right-4 bottom-20 z-50 max-w-sm bg-surface lg:bottom-4"><Problem error={error} /></div>}
      <ConfirmModal
        open={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => {
          if (asking === 'unshare') return share.mutate(false, { onSuccess: () => setAsking(null) });
          remove.mutate(undefined, { onSuccess: () => { dropDraft(meta.id); setAsking(null); onDeleted?.(); } });
        }}
        title={asking === 'unshare' ? `Stop sharing ${name}?` : `Delete ${name}?`}
        description={
          <>
            {asking === 'unshare' ? `Only ${meta.owner && !meta.mine ? meta.owner : 'you'} will see it. Wallboards no longer show it.` : meta.shared ? 'It is gone for everyone, and wallboards no longer show it.' : 'This cannot be undone.'}
            <Problem error={asking === 'unshare' ? share.error : remove.error} />
          </>
        }
        confirmLabel={asking === 'unshare' ? 'Stop sharing' : 'Delete dashboard'}
        tone={asking === 'unshare' ? 'warning' : 'danger'}
        busy={remove.isPending || share.isPending}
      />
    </>
  );
}
