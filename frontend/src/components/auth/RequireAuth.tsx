import { createContext, useContext, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from '@/store/auth';
import { SignIn } from '@/components/auth/SignIn';
import type { Permission } from '@/types/auth';

export function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-base">
      <div className="flex flex-col items-center gap-3 text-text-muted">
        <Loader2 className="h-6 w-6 animate-spin text-accent" />
        <span className="text-xs tracking-widest uppercase">Loading…</span>
      </div>
    </div>
  );
}

/** Whether something further out asks for the sign-in already. */
const Asked = createContext(false);

/**
 * What is inside needs somebody who is signed in, and with this permission.
 * When a session ends, the page stays as it is behind the sign-in, so that
 * nothing typed is lost.
 */
export function RequireAuth({ permission, guests = false, children }: { permission?: Permission; /** Whoever has no account may see it too. */ guests?: boolean; children: React.ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const has = useAuthStore((s) => s.has);
  const asked = useContext(Asked);
  const { pathname, search } = useLocation();

  useEffect(() => {
    if (status === 'loading') void bootstrap();
  }, [status, bootstrap]);

  if (status === 'loading') return <LoadingScreen />;

  const ask = status === 'anonymous' && !guests && !asked;
  const page =
    permission && status === 'authenticated' && !has(permission) ? (
      <div className="flex min-h-screen items-center justify-center bg-base px-4">
        <div className="card max-w-md p-8 text-center">
          <h1 className="font-display text-xl font-bold text-text-primary">Access denied</h1>
          <p className="mt-2 text-sm text-text-muted">Your account does not have permission to view this page. Contact a super admin.</p>
        </div>
      </div>
    ) : (
      children
    );

  return (
    <Asked value={asked || !guests}>
      <div inert={ask} className={ask ? 'h-full select-none blur-xs' : 'contents'}>
        {page}
      </div>
      {ask && (
        <>
          <div className="fixed inset-0 z-40 bg-base/60 backdrop-blur-xs" />
          <div className="fixed inset-0 z-50 flex overflow-y-auto px-4 py-8">
            <div className="m-auto flex w-full justify-center">
              <SignIn to={pathname + search} subtitle="Sign in to go on" />
            </div>
          </div>
        </>
      )}
    </Asked>
  );
}
