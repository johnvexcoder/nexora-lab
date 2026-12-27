import { useCallback, useState } from 'react';
import { ErrorState } from '@/components/ui/StateViews';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useLogContext } from '@/hooks/useLogs';
import { formatLogDate, sourceName } from '@/lib/logs';
import type { LogLine } from '@/types';
import { LogRow } from './LogRow';

/** What happened just before and after one line, whatever the search was. */
export function LogContextDialog({ line, onClose }: { line: LogLine | null; onClose: () => void }) {
  // Keeps the last line while the dialog fades out
  const [shown, setShown] = useState(line);
  if (line && line !== shown) setShown(line);
  const [scope, setScope] = useState<'stream' | 'host'>('stream');
  const { data, isError, isPlaceholderData, refetch, isFetching } = useLogContext(line, scope);

  // Centre the line once it's there
  const center = useCallback((el: HTMLDivElement | null) => el?.scrollIntoView({ block: 'center' }), []);

  return (
    <Modal open={line !== null} onClose={onClose} title="Surrounding lines" subtitle={shown ? `${sourceName(shown)} on ${shown.host.name}, ${formatLogDate(shown.ts)}` : undefined} size="xl" className="lg:max-w-5xl">
      <div className="flex flex-col gap-3">
        <Segmented<'stream' | 'host'>
          label="Lines to show"
          value={scope}
          onValueChange={setScope}
          options={[
            { value: 'stream', label: `Only ${shown ? sourceName(shown) : 'this source'}` },
            { value: 'host', label: 'Everything on the host' },
          ]}
          className="self-start"
        />
        {isError ? (
          <ErrorState title="Unable to load these lines" onRetry={() => void refetch()} retrying={isFetching} />
        ) : !data ? (
          <Skeleton className="h-[50dvh]" />
        ) : (
          <div className={`h-[50dvh] overflow-y-auto rounded-lg border border-surface-border bg-surface py-1 ${isPlaceholderData ? 'opacity-60' : ''}`} tabIndex={0} role="region" aria-label="Surrounding lines, oldest first">
            {data.lines.map((l) => (
              <div key={l.id} ref={l.id === shown?.id ? center : undefined}>
                <LogRow line={l} showHost={false} current={l.id === shown?.id} wrap />
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-text-muted">Up to 50 lines before and after, from the same day. Oldest first.</p>
      </div>
    </Modal>
  );
}
