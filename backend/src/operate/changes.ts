/** Tells open dashboards that something about actions, runs or updates changed. They fetch it themselves. */

let listener: (() => void) | null = null;
let queued = false;

export function onOperateChanged(fn: () => void): void {
  listener = fn;
}

/** Many changes in one go are one message. */
export function operateChanged(): void {
  if (queued || !listener) return;
  queued = true;
  setTimeout(() => {
    queued = false;
    listener?.();
  }, 250).unref();
}
