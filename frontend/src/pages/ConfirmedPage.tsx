import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CircleCheck, CircleX } from 'lucide-react';
import { AuthCard, AuthPage } from '@/components/auth/AuthCard';
import { CONFIRM_CHANNEL } from '@/lib/confirm';

/** Where a sign-in provider ends when it was asked to confirm something. It tells the window that asked, and closes. */
export default function ConfirmedPage() {
  const failed = useSearchParams()[0].has('failed');

  useEffect(() => {
    const channel = new BroadcastChannel(CONFIRM_CHANNEL);
    channel.postMessage({ ok: !failed });
    channel.close();
    if (!failed) window.close();
  }, [failed]);

  const Icon = failed ? CircleX : CircleCheck;
  return (
    <AuthPage>
      <AuthCard title={failed ? 'Not confirmed' : 'Confirmed'} subtitle={failed ? 'Sign in again, with the same account you use in Nexora. You can close this window.' : 'You can close this window and go on in Nexora.'}>
        <Icon className={`mx-auto size-10 ${failed ? 'text-crit' : 'text-accent'}`} aria-hidden="true" />
      </AuthCard>
    </AuthPage>
  );
}
