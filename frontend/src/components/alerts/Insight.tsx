import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { ArrowLeftRight, Boxes, Gauge, Link2, Repeat, ScrollText, Sparkles, TrendingUp, Wrench, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { Markdown } from '@/components/boards/Markdown';
import { Panel } from '@/components/mission/Panel';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useCopilotOffer } from '@/hooks/useCopilot';
import { formatMoment } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useCopilotStore } from '@/store/copilot';
import type { Hint } from '@/types/ai';
import { Problem } from './parts';

const ICON: Record<Hint['kind'], LucideIcon> = { depends: Link2, together: Boxes, change: Wrench, repeats: Repeat, trend: TrendingUp, load: Gauge, log: ScrollText };

/** What the surroundings of an incident tell: hints from Nexora, and a summary by the AI where there is one. */
export function Insight({ incident, version, now }: { incident: number; /** Changes when the incident has moved on. */ version: string; now: number }) {
  const has = useAuthStore((s) => s.has);
  const allowed = has('notifications.view');
  const client = useQueryClient();
  const offered = useCopilotOffer();
  const key = ['ai', 'incident', incident, version];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => endpoints.ai.insight(incident), enabled: allowed, staleTime: 60_000, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 1 });
  const write = useMutation({ mutationFn: () => endpoints.ai.summarise(incident), onSuccess: () => client.invalidateQueries({ queryKey: ['ai', 'incident', incident] }) });

  if (!allowed || error || !data) return null;
  const { hints, summary, canWrite } = data;
  if (hints.length === 0 && !summary && !canWrite) return null;
  const ask = offered && has('ai.use') && (
    <Button variant="ghost" size="sm" icon={<Sparkles />} onClick={() => useCopilotStore.getState().show()}>
      Ask
    </Button>
  );

  return (
    <Panel id="insight" title="Where to look" actions={ask}>
      <div className="flex flex-col gap-4">
        {summary && (
          <div className="flex flex-col gap-2">
            <Markdown text={summary.text} showLinks />
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
              <span>
                By {summary.model}, {formatMoment(summary.createdAt, now)}. It can be wrong.
                {summary.stale && ' The incident has moved on since.'}
              </span>
              {canWrite && summary.stale && (
                <Button variant="outline" size="xs" disabled={write.isPending} onClick={() => write.mutate()}>
                  {write.isPending ? 'Writing…' : 'Write it again'}
                </Button>
              )}
            </p>
          </div>
        )}
        {hints.length > 0 ? (
          <ul className={cn('flex flex-col gap-2.5', summary && 'border-t border-surface-border/70 pt-4')}>
            {hints.map((h, i) => {
              const Icon = ICON[h.kind] ?? ArrowLeftRight;
              return (
                <li key={i} className="flex items-start gap-2.5 text-[13px] leading-relaxed text-text-secondary">
                  <Icon className={cn('mt-0.5 size-4 shrink-0', h.weight === 'likely' ? 'text-accent' : 'text-text-muted')} aria-hidden="true" />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {h.host ? (
                      <Link to={`/servers/${encodeURIComponent(h.host)}`} className="decoration-text-faint underline-offset-2 hover:text-text-primary hover:underline">
                        {h.text}
                      </Link>
                    ) : (
                      h.text
                    )}
                  </span>
                  {h.weight === 'likely' && <Badge tone="accent">Look here first</Badge>}
                </li>
              );
            })}
          </ul>
        ) : (
          !summary && <p className="text-[13px] text-text-muted">Nexora found nothing around it that stands out.</p>
        )}
        {canWrite && !summary && (
          <Button variant="outline" size="sm" icon={<Sparkles />} className="self-start" disabled={write.isPending} onClick={() => write.mutate()}>
            {write.isPending ? 'Writing. This can take a minute…' : 'Sum it up with AI'}
          </Button>
        )}
        <Problem error={write.error} />
      </div>
    </Panel>
  );
}
