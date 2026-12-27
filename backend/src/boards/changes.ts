/** Tells open dashboards and wallboards that a board, a wall or the status page changed. They fetch it themselves. */

let listener: (() => void) | null = null;
let queued = false;

export function onBoardsChanged(fn: () => void): void {
  listener = fn;
}

/** Many changes in one go are one message. */
export function boardsChanged(): void {
  if (queued || !listener) return;
  queued = true;
  setTimeout(() => {
    queued = false;
    listener?.();
  }, 250).unref();
}
