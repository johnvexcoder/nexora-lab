import { useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { AuthCard, AuthNote, AuthPage } from '@/components/auth/AuthCard';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/forms';
import { signInProblem } from '@/lib/signIn';
import { useAuthStore } from '@/store/auth';

/** For somebody whose password was chosen by an administrator. Until they have their own, the server refuses everything else. */
export function NewPassword() {
  const user = useAuthStore((s) => s.user);
  const setSession = useAuthStore((s) => s.setSession);
  const logout = useAuthStore((s) => s.logout);
  const [pw, setPw] = useState({ current: '', next: '', again: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = (key: keyof typeof pw) => ({ type: 'password', value: pw[key], onChange: (e: { target: { value: string } }) => setPw((p) => ({ ...p, [key]: e.target.value })), required: true });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.next !== pw.again) return setError('The new passwords are not the same.');
    setError(null);
    setBusy(true);
    try {
      await endpoints.auth.changePassword({ currentPassword: pw.current, newPassword: pw.next });
      setSession(await endpoints.auth.me());
    } catch (err) {
      setError((err instanceof ApiError && err.detail) || signInProblem(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPage>
      <AuthCard title="Choose a new password" subtitle={`The one ${user?.username} has now was only meant for the first time.`} footer={<button type="button" onClick={() => void logout()} className="cursor-pointer hover:text-text-primary">Sign out</button>}>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <input type="text" name="username" autoComplete="username" value={user?.username ?? ''} readOnly hidden />
          <Field label="Password you have now">
            <Input {...field('current')} autoComplete="current-password" autoFocus />
          </Field>
          <Field label="New password">
            <Input {...field('next')} autoComplete="new-password" />
          </Field>
          <Field label="New password again">
            <Input {...field('again')} autoComplete="new-password" />
          </Field>
          {error && <AuthNote>{error}</AuthNote>}
          <Button type="submit" size="lg" disabled={busy} className="w-full">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save and go on
          </Button>
        </form>
      </AuthCard>
    </AuthPage>
  );
}
