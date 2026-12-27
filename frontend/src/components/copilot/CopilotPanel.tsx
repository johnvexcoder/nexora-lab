import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUp, History, RotateCcw, Settings, Sparkles, Square, SquarePen, Trash2, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { ROW_BUTTON } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from '@/components/ui/primitives';
import { QUESTIONS, useCopilotAction, useCopilotInfo, usePageContext, useSuggestions } from '@/hooks/useCopilot';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { cn, relativeTime } from '@/lib/utils';
import { useCopilotStore } from '@/store/copilot';
import type { CopilotInfo } from '@/types/ai';
import { Answer, Thinking } from './Answer';

const STOPPED: Record<string, string> = {
  length: 'The answer became too long and was cut off.',
  refusal: 'The AI declined to answer this.',
  rounds: 'It looked at a lot and was stopped before it was done. Ask for one thing at a time.',
};

/** Ask about the lab, next to whatever one is looking at. */
export function CopilotPanel() {
  const open = useCopilotStore((s) => s.open);
  const { data: info } = useCopilotInfo();
  if (!open || !info) return null;
  return <Panel info={info} />;
}

function Panel({ info }: { info: CopilotInfo }) {
  const s = useCopilotStore();
  const page = usePageContext();
  const [without, setWithout] = useState<string | null>(null);
  const about = page && without !== `${page.kind}:${page.id}` ? page : null;
  const phone = useMediaQuery('(max-width: 639px)');
  const field = useRef<HTMLTextAreaElement>(null);
  const answers = info.state === 'ready' || info.state === 'demo';

  useEffect(() => {
    // On a phone the keyboard would cover the questions to pick from
    if (!phone) field.current?.focus();
  }, [phone]);

  function send(text: string) {
    if (!text.trim() || s.busy) return;
    s.setDraft('');
    void s.ask(text.trim(), about ? { kind: about.kind, id: about.id } : undefined);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    send(s.draft);
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(s.draft);
    }
  }

  return (
    <aside
      aria-label="Copilot"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) s.hide();
      }}
      className={cn(
        'fixed inset-0 z-50 flex animate-fade-in flex-col bg-base-soft sm:left-auto sm:w-[420px] sm:border-l sm:border-surface-border sm:shadow-popover',
        '3xl:static 3xl:z-auto 3xl:shrink-0 3xl:shadow-none',
      )}
    >
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-surface-border px-3">
        <Sparkles className="mx-1 size-4 text-accent" aria-hidden="true" />
        <h2 className="text-[13px] font-semibold text-text-primary">Copilot</h2>
        <div className="ml-auto flex items-center gap-0.5">
          {answers && (
            <>
              <Past />
              <Tooltip content="New conversation">
                <button type="button" onClick={() => (s.startNew(), field.current?.focus())} disabled={s.messages.length === 0} aria-label="New conversation" className={ROW_BUTTON}>
                  <SquarePen className="size-4" />
                </button>
              </Tooltip>
            </>
          )}
          <Tooltip content="Close">
            <button type="button" onClick={s.hide} aria-label="Close copilot" className={ROW_BUTTON}>
              <X className="size-4" />
            </button>
          </Tooltip>
        </div>
      </header>

      {!answers ? (
        <Setup info={info} />
      ) : (
        <>
          <Conversation info={info} about={about} onAsk={send} />
          <form onSubmit={submit} className="shrink-0 border-t border-surface-border p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <div className="rounded-xl border border-surface-border bg-surface-input focus-within:border-text-faint">
              {about && (
                <div className="flex px-2 pt-2">
                  <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-surface-active py-0.5 pr-0.5 pl-2 text-xs text-text-secondary">
                    <span className="truncate">{about.name}</span>
                    <button type="button" onClick={() => setWithout(`${about.kind}:${about.id}`)} aria-label={`Don't mention ${about.name}`} className="flex size-5 shrink-0 items-center justify-center rounded-sm text-text-muted hover:text-text-primary">
                      <X className="size-3" />
                    </button>
                  </span>
                </div>
              )}
              <textarea
                ref={field}
                value={s.draft}
                onChange={(e) => s.setDraft(e.target.value)}
                onKeyDown={onKey}
                rows={2}
                maxLength={8_000}
                aria-label="Ask about your lab"
                placeholder="Ask about your lab"
                className="block field-sizing-content max-h-48 min-h-14 w-full resize-none bg-transparent px-3 py-2.5 text-[13px] leading-relaxed text-text-primary outline-hidden placeholder:text-text-faint max-sm:text-base"
              />
              <div className="flex items-center gap-2 px-2 pb-2">
                <span className="min-w-0 flex-1 truncate px-1 text-2xs text-text-muted" title={info.connection ? `${info.connection.label}, ${info.connection.model}` : undefined}>
                  {info.state === 'demo' ? 'Demo, answers without an AI' : `${info.connection?.model}. It can be wrong.`}
                </span>
                {s.busy ? (
                  <Button size="icon" variant="secondary" onClick={s.halt} aria-label="Stop" icon={<Square className="fill-current" />} />
                ) : (
                  <Button type="submit" size="icon" disabled={!s.draft.trim()} aria-label="Send" icon={<ArrowUp />} />
                )}
              </div>
            </div>
          </form>
        </>
      )}
    </aside>
  );
}

function Conversation({ info, about, onAsk }: { info: CopilotInfo; about: ReturnType<typeof usePageContext>; onAsk: (text: string) => void }) {
  const { messages, busy, problem, stop, unanswered, ask } = useCopilotStore();
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const waiting = useSuggestions().data?.suggestions.filter((x) => x.status === 'open').length ?? 0;

  useEffect(() => {
    if (messages.at(-1)?.role === 'user') atEnd.current = true;
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [messages, problem]);

  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
    >
      {messages.length === 0 ? (
        <div className="flex min-h-full flex-col justify-end gap-5">
          <div>
            <p className="text-[15px] font-semibold tracking-tight text-text-primary">What do you want to know?</p>
            <p className="mt-1.5 text-xs leading-relaxed text-text-muted">{describe(info)}</p>
            {waiting > 0 && (
              <Link to="/runbooks?tab=suggestions" className="mt-3 inline-block rounded-xs text-xs font-medium text-accent hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                {waiting === 1 ? 'One suggestion waits' : `${waiting} suggestions wait`} for a decision
              </Link>
            )}
          </div>
          <ul className="flex flex-col gap-1.5" aria-label="Questions to start with">
            {QUESTIONS[about?.kind ?? 'none'].map((q) => (
              <li key={q}>
                <button type="button" onClick={() => onAsk(q)} className="w-full rounded-lg border border-surface-border bg-surface px-3 py-2 text-left text-[13px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                  {q}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div role="log" aria-label="Conversation" aria-busy={busy} className="flex flex-col gap-5">
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <p key={i} className="max-w-[88%] self-end rounded-xl bg-surface-active px-3 py-2 text-[13px] leading-relaxed whitespace-pre-line wrap-anywhere text-text-primary">
                {m.text}
              </p>
            ) : (
              <Answer key={i} parts={m.parts} busy={busy && i === messages.length - 1} />
            ),
          )}
          {busy && messages.at(-1)?.role === 'user' && <Thinking />}
          {(problem || (stop && stop !== 'end') || (unanswered && !busy)) && (
            <div role={problem ? 'alert' : undefined} className="flex flex-col items-start gap-2 text-xs leading-relaxed text-text-muted">
              <p>{problem ?? (stop && STOPPED[stop]) ?? 'Stopped.'}</p>
              {unanswered && !busy && (
                <Button size="sm" variant="outline" icon={<RotateCcw />} onClick={() => void ask()}>
                  Ask again
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function describe(info: CopilotInfo): string {
  const looks = `It looks at hosts, metrics, alerts${info.logs ? ', logs' : ''} and what was changed. It can suggest an action; you decide.`;
  if (info.state === 'demo') return `${looks} In this demo a few rules answer from made-up data, not an AI.`;
  const to = info.connection?.local ? `the ${info.connection.provider === 'custom' ? '' : `${info.connection.label} `}server you entered` : info.connection?.label;
  return `${looks} What it looks up is sent to ${to}, without the secrets Nexora recognizes.`;
}

function Setup({ info }: { info: CopilotInfo }) {
  return (
    <div className="flex flex-1 flex-col items-start justify-center gap-3 px-6">
      <p className="text-[15px] font-semibold tracking-tight text-text-primary">{info.state === 'off' ? 'The copilot is switched off' : 'No AI is connected yet'}</p>
      <p className="text-[13px] leading-relaxed text-text-muted">
        Connect Claude, ChatGPT, Gemini, Grok or another one with an API key, or a model on your own hardware for free. Until then nothing about your lab is sent anywhere.
      </p>
      {info.may.manage ? (
        <Link to="/settings?tab=copilot" onClick={() => useCopilotStore.getState().hide()} className="inline-flex h-8 items-center gap-2 rounded-lg bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover">
          <Settings className="size-4" aria-hidden="true" /> Set it up
        </Link>
      ) : (
        <p className="text-[13px] text-text-secondary">Somebody who manages this Nexora can do that in Settings.</p>
      )}
    </div>
  );
}

function Past() {
  const [open, setOpen] = useState(false);
  const { chat, resume, startNew } = useCopilotStore();
  const { data } = useQuery({ queryKey: ['ai', 'chats'], queryFn: endpoints.ai.chats, enabled: open });
  const remove = useCopilotAction((id: string) => endpoints.ai.removeChat(id));
  const chats = data?.chats ?? [];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Earlier conversations">
        <PopoverTrigger asChild>
          <button type="button" aria-label="Earlier conversations" className={ROW_BUTTON}>
            <History className="size-4" />
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent className="w-80 max-w-[calc(100vw-1.5rem)] p-1">
        {chats.length === 0 && <p className="px-3 py-6 text-center text-xs text-text-muted">{data ? 'Your conversations show up here. Only you see them.' : 'Loading…'}</p>}
        <ul className="max-h-80 overflow-y-auto">
          {chats.map((c) => (
            <li key={c.id} className={cn('group flex items-center rounded-md hover:bg-surface-hover', c.id === chat && 'bg-surface-active')}>
              <button type="button" onClick={() => (setOpen(false), void resume(c.id))} className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                <span className="block truncate text-[13px] text-text-primary">{c.title}</span>
                <span className="text-2xs text-text-muted">{relativeTime(c.updatedAt)}</span>
              </button>
              <button type="button" onClick={() => remove.mutate(c.id, { onSuccess: () => c.id === chat && startNew() })} aria-label={`Delete "${c.title}"`} className={cn(ROW_BUTTON, 'mr-1')}>
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
