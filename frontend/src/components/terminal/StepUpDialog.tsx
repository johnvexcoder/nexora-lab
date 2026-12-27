import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, ShieldCheck } from 'lucide-react';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { confirmInWindow } from '@/lib/confirm';
import { cn } from '@/lib/utils';

const FORM = 'step-up';

/** Before something that can do a lot of harm, whoever sits at the keyboard says once more who they are. */
export function StepUpDialog({ why = 'Asked now and then before a terminal opens', action = 'Open terminal', onDone, onClose }: { why?: string; action?: string; onDone: () => void; onClose: () => void }) {
  const [value, setValue] = useState('');
  const { data, error } = useQuery({ queryKey: ['auth', 'step-up'], queryFn: endpoints.auth.stepUp, gcTime: 0 });
  const totp = data?.method === 'totp';
  const typed = totp || data?.method === 'password';

  const elsewhere = useRef<(() => void) | null>(null);
  useEffect(() => () => elsewhere.current?.(), []);

  const confirm = useMutation({
    mutationFn: async () => {
      if (typed) return void (await endpoints.auth.confirmStepUp(totp ? { code: value } : { password: value }));
      const { result, cancel } = confirmInWindow(endpoints.auth.sso.stepUp);
      elsewhere.current = cancel;
      if (!(await result)) throw new ApiError('not_confirmed', 0, `That did not count. Sign in again at ${data?.provider ?? 'your provider'}, with the same account as here.`);
    },
    onSuccess: onDone,
    onError: () => setValue(''),
  });
  // A window somebody has closed never answers, so asking again stays possible
  const waiting = confirm.isPending && !typed;
  const ready = data !== undefined && data.method !== 'none' && (!typed || (totp ? /^(\d{6}|[\dA-F]{4}(-[\dA-F]{4}){2})$/i.test(value.replace(/\s/g, '')) : value.length > 0));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || (confirm.isPending && !waiting)) return;
    elsewhere.current?.();
    confirm.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Confirm that it is you"
      subtitle={why}
      icon={<ShieldCheck className="size-4" />}
      size="sm"
      busy={confirm.isPending && !waiting}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={confirm.isPending && !waiting}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={!ready || (confirm.isPending && !waiting)}>
            {!typed && data?.method === 'sso' ? (
              <>
                <ExternalLink className="size-3.5" /> {waiting ? 'Open it again' : `Go to ${data.provider}`}
              </>
            ) : confirm.isPending ? (
              'Checking…'
            ) : (
              action
            )}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-4">
        {!data ? (
          !error && <Skeleton className="h-14" />
        ) : totp ? (
          <FormRow label="Code from your authenticator app" hint="Without the app, one of your recovery codes does too.">
            <input key="code" autoFocus value={value} onChange={(e) => setValue(e.target.value)} autoComplete="one-time-code" maxLength={16} autoCapitalize="characters" spellCheck={false} className={cn(FIELD, 'font-mono tracking-[0.2em]')} />
          </FormRow>
        ) : data.method === 'password' ? (
          <FormRow label="Your password" hint="With two-factor sign-in, a code is asked for instead. You can turn it on in Settings.">
            <input key="password" autoFocus type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="current-password" className={FIELD} />
          </FormRow>
        ) : data.method === 'sso' ? (
          <p className="text-sm text-text-secondary" role="status">
            {waiting ? `Sign in again in the window of ${data.provider}. Nexora goes on by itself.` : `${data.provider} asks you to sign in again in a small window.`}
          </p>
        ) : (
          <p className="text-sm text-text-secondary">Your account has no password in Nexora, and your sign-in provider can not confirm that it is you. Ask an administrator to give your account a password.</p>
        )}
        <Problem error={error ?? (confirm.error instanceof ApiError || !confirm.error ? confirm.error : new ApiError('failed', 0, confirm.error.message))} />
      </form>
    </Modal>
  );
}
