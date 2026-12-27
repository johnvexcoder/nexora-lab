import { Link } from 'react-router-dom';
import { ServerOff } from 'lucide-react';
import { EmptyState } from '@/components/ui/StateViews';
import { useAuthStore } from '@/store/auth';

/** Where a new installation starts. */
export function NoHosts() {
  const maySetUp = useAuthStore((s) => s.has('settings.view'));
  return (
    <EmptyState
      title="No hosts yet"
      copy="Install the Nexora agent on a machine, or connect a Proxmox or Docker provider, and it will appear here within a few seconds."
      icon={<ServerOff className="h-6 w-6" aria-hidden="true" />}
      action={
        maySetUp && (
          <Link
            to="/settings?tab=agents"
            className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-accent px-3.5 text-xs font-medium text-on-accent transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-base"
          >
            Add your first host
          </Link>
        )
      }
    />
  );
}
