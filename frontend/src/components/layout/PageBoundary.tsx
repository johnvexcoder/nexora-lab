import { Component, Suspense, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';

class Boundary extends Component<{ children: ReactNode; path: string }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(before: { path: string }) {
    if (this.state.failed && before.path !== this.props.path) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <EmptyState
        icon={<TriangleAlert className="size-5 text-warn" />}
        title="This page ran into a problem"
        copy="The rest of Nexora still works. Reload to try it again."
        action={<Button onClick={() => location.reload()}>Reload</Button>}
      />
    );
  }
}

/** Waits for a page's own files, and keeps a problem on one page from taking the others along. */
export function PageBoundary({ children, waiting = <Skeleton className="mx-auto h-96 w-full" /> }: { children: ReactNode; waiting?: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Boundary path={pathname}>
      <Suspense fallback={waiting}>{children}</Suspense>
    </Boundary>
  );
}
