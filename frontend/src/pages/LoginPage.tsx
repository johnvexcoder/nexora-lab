import { useEffect } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { AuthPage } from '@/components/auth/AuthCard';
import { LoadingScreen } from '@/components/auth/RequireAuth';
import { SignIn } from '@/components/auth/SignIn';
import { Unreachable } from '@/components/layout/Unreachable';
import { localPath } from '@/lib/signIn';
import { useAuthStore } from '@/store/auth';

export default function LoginPage() {
  const status = useAuthStore((s) => s.status);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const [params] = useSearchParams();
  const next = localPath(params.get('next'));

  useEffect(() => {
    if (status === 'loading') void bootstrap();
  }, [status, bootstrap]);

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'unreachable') return <Unreachable />;
  if (status === 'authenticated') return <Navigate to={next} replace />;
  return (
    <AuthPage>
      <SignIn to={next} subtitle="Sign in to your homelab" />
    </AuthPage>
  );
}
