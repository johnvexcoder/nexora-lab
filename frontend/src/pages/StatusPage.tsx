import { useEffect } from 'react';
import { ActivitySquare, CloudOff } from 'lucide-react';
import { ApiError } from '@/api/client';
import { Alone } from '@/components/boards/Alone';
import { StatusView } from '@/components/boards/StatusView';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Status';
import { useStatusPage } from '@/hooks/useBoards';
import { hasThemePreference, useTheme } from '@/store/theme';

/** The public status page. Nobody signs in here. */
export default function StatusPage() {
  const { data, error, refetch, isFetching } = useStatusPage();
  const showAs = useTheme((s) => s.showAs);

  // Visitors get what their system uses, unless they picked something in Nexora
  useEffect(() => {
    if (hasThemePreference()) return;
    const light = window.matchMedia('(prefers-color-scheme: light)');
    const follow = () => showAs(light.matches ? 'light' : 'dark');
    follow();
    light.addEventListener('change', follow);
    return () => light.removeEventListener('change', follow);
  }, [showAs]);

  const title = data?.title;
  useEffect(() => {
    if (!title) return;
    const before = document.title;
    document.title = title;
    return () => { document.title = before; };
  }, [title]);

  const none = error instanceof ApiError && error.status === 404;
  return (
    <div tabIndex={0} role="region" aria-label="Status" className="h-dvh overflow-y-auto bg-base outline-hidden">
      <main className="px-4 py-10 sm:px-6 sm:py-16">
        {none ? (
          <Alone icon={<ActivitySquare />} title="There is no status page here" text="Whoever runs this server has not published one." />
        ) : data ? (
          <StatusView
            page={data}
            footer={
              <footer className="border-t border-surface-border pt-4 text-xs text-text-muted">
                {error ? <span className="text-warn">This may be out of date: the server does not answer right now. </span> : 'This page keeps itself up to date. '}
                Days are counted in {data.timeZone.replaceAll('_', ' ')} time.
              </footer>
            }
          />
        ) : error ? (
          <Alone icon={<CloudOff />} title="The server does not answer" text="It may be restarting. This page tries again by itself.">
            <Button variant="outline" onClick={() => void refetch()} disabled={isFetching}>Try again</Button>
          </Alone>
        ) : (
          <Skeleton className="mx-auto h-80 w-full max-w-[760px]" />
        )}
      </main>
    </div>
  );
}
