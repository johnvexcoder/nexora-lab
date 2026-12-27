import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { Panel } from '@/components/mission/Panel';
import { Skeleton } from '@/components/ui/Status';
import { Segmented } from '@/components/ui/primitives';
import { useLogOverview, useRecentLogs } from '@/hooks/useLogs';
import { fieldFilter } from '@/lib/logQuery';
import { describeSource, logsPath } from '@/lib/logs';
import { useTimeRange } from '@/store/timeRange';
import { LogRow } from './LogRow';

const LINES = 12;

/** The latest lines of one host, and the way to the rest. */
export function HostLogs({ serverId, hostname }: { serverId: string; hostname: string }) {
  const [only, setOnly] = useState<'all' | 'problems'>('all');
  const range = useTimeRange((s) => s.range);
  const navigate = useNavigate();
  const overview = useLogOverview();
  const query = `${fieldFilter('host', hostname)}${only === 'problems' ? ' level:critical,error,warning' : ''}`;
  const sender = overview.data?.hosts.find((h) => h.id === serverId);
  const { data, isError, isLoading } = useRecentLogs(query, LINES, sender !== undefined);

  // Guests without access to logs get the page they always had
  if (overview.error instanceof ApiError && overview.error.status === 403) return null;
  const failing = Object.entries(sender?.status ?? {}).map(([source, state]) => describeSource(source, state)).filter((s) => !s.ok);

  return (
    <Panel
      id="logs"
      title="Logs"
      meta={sender ? 'latest lines, last 24 hours' : undefined}
      flush
      actions={
        sender && (
          <>
            <Segmented<'all' | 'problems'>
              size="xs"
              label="Lines to show"
              value={only}
              onValueChange={setOnly}
              options={[
                { value: 'all', label: 'All' },
                { value: 'problems', label: 'Warnings and errors' },
              ]}
            />
            <Link to={logsPath(query, { range })} className="rounded-md px-2 py-1 text-xs font-medium text-text-muted hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
              Open in Logs
            </Link>
          </>
        )
      }
      footer={failing.length > 0 ? failing.map((s) => `${s.label}: ${s.text}`).join(' ') : undefined}
    >
      {overview.isLoading || isLoading ? (
        <div className="p-4">
          <Skeleton className="h-28" />
        </div>
      ) : !sender ? (
        <Note>This host doesn't send its logs. To turn them on, run the agent's installer again on it with --logs.</Note>
      ) : isError || !data ? (
        <Note>The logs could not be read. Trying again.</Note>
      ) : data.lines.length === 0 ? (
        <Note>{only === 'problems' ? 'No warnings or errors in the last 24 hours.' : 'No lines in the last 24 hours.'}</Note>
      ) : (
        <div className="py-1">
          {data.lines.map((line) => (
            <LogRow
              key={line.id}
              line={line}
              showHost={false}
              // Around the line, so it's in view with what led up to it
              onToggle={() => navigate(logsPath(query, { from: line.ts - 5 * 60_000, to: line.ts + 60_000 }))}
            />
          ))}
        </div>
      )}
    </Panel>
  );
}

function Note({ children }: { children: string }) {
  return <p className="px-6 py-10 text-center text-sm text-text-muted">{children}</p>;
}
