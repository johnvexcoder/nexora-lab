import { lazy, type ComponentType } from 'react';

const loaders: Array<() => Promise<unknown>> = [];

/** A page that comes in a file of its own, so that the first one is there sooner. */
export function page(load: () => Promise<{ default: ComponentType }>) {
  loaders.push(load);
  return lazy(load);
}

let fetched = false;

/** Fetches the other pages while nothing else is going on, so that each opens at once. */
export function fetchPages(): void {
  if (fetched) return;
  fetched = true;
  const idle = window.requestIdleCallback ?? ((done: () => void) => setTimeout(done, 200));
  const next = (left: typeof loaders) => {
    if (left.length === 0) return;
    // What fails now is tried again when the page is opened
    idle(() => void left[0]().catch(() => undefined).then(() => next(left.slice(1))));
  };
  next(loaders);
}

const RELOADED = 'nexora-reloaded';

/** After an update the files of the old version are gone. The new page knows the new ones. */
export function reloadAfterUpdate(): void {
  window.addEventListener('vite:preloadError', (event) => {
    if (!navigator.onLine || Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < 60_000) return;
    event.preventDefault();
    sessionStorage.setItem(RELOADED, String(Date.now()));
    location.reload();
  });
}
