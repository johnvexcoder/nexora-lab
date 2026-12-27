/** How the window of a sign-in provider tells the page that opened it how it went. */
export const CONFIRM_CHANNEL = 'nexora-confirm';

/**
 * Opens the provider in a small window. It has to open during the click, or
 * browsers block it, so it is there before Nexora knows its address.
 */
export function confirmInWindow(address: () => Promise<{ url: string }>): { result: Promise<boolean>; cancel: () => void } {
  const win = window.open('about:blank', 'nexora-confirm', 'popup,width=520,height=680');
  const channel = new BroadcastChannel(CONFIRM_CHANNEL);
  const close = () => {
    channel.close();
    win?.close();
  };
  const result = new Promise<boolean>((resolve, reject) => {
    if (!win) return reject(new Error('Your browser has blocked the window. Allow pop-ups for Nexora and try again.'));
    channel.onmessage = (e: MessageEvent<{ ok: boolean }>) => resolve(e.data.ok);
    address().then(({ url }) => (win.location.href = url), reject);
  });
  return { result: result.finally(close), cancel: close };
}
