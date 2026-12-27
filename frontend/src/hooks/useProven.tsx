import { useState, type ReactNode } from 'react';
import { ApiError } from '@/api/client';
import { StepUpDialog } from '@/components/terminal/StepUpDialog';

/**
 * For what Nexora only does after somebody has said once more who they are:
 * try it, and if it asks, show the question and try again.
 */
export function useProven(why: string): { proven: <T>(run: () => Promise<T>) => Promise<T>; dialog: ReactNode } {
  const [asking, setAsking] = useState<{ done: () => void; close: () => void } | null>(null);

  async function proven<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiError && error.message === 'step_up_required')) throw error;
    }
    await new Promise<void>((resolve, reject) => {
      const settle = (then: () => void) => () => {
        setAsking(null);
        then();
      };
      setAsking({ done: settle(resolve), close: settle(() => reject(new ApiError('cancelled', 0, 'Not done, because you did not confirm that it is you.'))) });
    });
    return run();
  }

  return { proven, dialog: asking && <StepUpDialog why={why} action="Confirm" onDone={asking.done} onClose={asking.close} /> };
}
