import { useEffect } from 'react';
import { CloudOff } from 'lucide-react';
import { AuthCard, AuthPage } from '@/components/auth/AuthCard';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/store/auth';

/** The app opens without a network too, but then there is nothing to show. */
export function Unreachable() {
  const bootstrap = useAuthStore((s) => s.bootstrap);

  useEffect(() => {
    const again = () => void bootstrap();
    const timer = window.setInterval(again, 10_000);
    window.addEventListener('online', again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', again);
    };
  }, [bootstrap]);

  return (
    <AuthPage>
      <AuthCard title="Nexora can't be reached" subtitle={navigator.onLine ? 'Its server does not answer. It may be restarting, or you are not in your home network or VPN.' : 'This device is offline.'}>
        <div className="flex flex-col items-center gap-5" role="status">
          <CloudOff className="size-9 text-text-muted" aria-hidden="true" />
          <p className="text-xs text-text-muted">It is tried again every 10 seconds.</p>
          <Button onClick={() => void bootstrap()}>Try now</Button>
        </div>
      </AuthCard>
    </AuthPage>
  );
}
