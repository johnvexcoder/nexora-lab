import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { FIELD, FormRow, Problem } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Status';
import { cn } from '@/lib/utils';

const FORM = 'step-up';

/** A shell can do anything, so whoever sits at the keyboard says once more who they are. */
export function StepUpDialog({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [value, setValue] = useState('');
  const { data, error } = useQuery({ queryKey: ['auth', 'step-up'], queryFn: endpoints.auth.stepUp, gcTime: 0 });
  const totp = data?.method === 'totp';
  const confirm = useMutation({ mutationFn: () => endpoints.auth.confirmStepUp(totp ? { code: value } : { password: value }), onSuccess: onDone, onError: () => setValue('') });
  const ready = data !== undefined && (totp ? /^\d{6}$/.test(value.replace(/\s/g, '')) : value.length > 0);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready && !confirm.isPending) confirm.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Confirm that it is you"
      subtitle="Asked now and then before a terminal opens"
      icon={<ShieldCheck className="size-4" />}
      size="sm"
      busy={confirm.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={confirm.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={!ready || confirm.isPending}>
            {confirm.isPending ? 'Checking…' : 'Open terminal'}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-4">
        {!data ? (
          !error && <Skeleton className="h-14" />
        ) : totp ? (
          <FormRow label="Code from your authenticator app">
            <input key="code" autoFocus value={value} onChange={(e) => setValue(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} className={cn(FIELD, 'font-mono tracking-[0.3em]')} />
          </FormRow>
        ) : (
          <FormRow label="Your password" hint="With two-factor sign-in, a code is asked for instead. You can turn it on in Settings.">
            <input key="password" autoFocus type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="current-password" className={FIELD} />
          </FormRow>
        )}
        <Problem error={error ?? confirm.error} />
      </form>
    </Modal>
  );
}
