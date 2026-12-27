import { endpoints } from '@/api/endpoints';
import { localPath } from '@/lib/signIn';
import type { PushDevice, PushWishes } from '@/types/push';

/** The app on phones and computers: its service worker, and the notifications that reach it. */

/** Browsers offer to install once, before anybody asks; this keeps the offer until somebody does. */
interface InstallOffer extends Event {
  prompt: () => Promise<unknown>;
}
let offer: InstallOffer | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

export const watchInstall = (f: () => void): (() => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};
export const canInstall = (): boolean => offer !== null;
export async function install(): Promise<void> {
  const asked = offer;
  offer = null;
  changed();
  await asked?.prompt();
}

/** Opened from the home screen or the dock, and not in a browser tab. */
export const installed = (): boolean => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

const apple = (): boolean => /iPhone|iPad/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

/** Why this browser can't get notifications, or null when it can. */
export function pushProblem(): string | null {
  if (!window.isSecureContext) return 'Browsers only allow notifications over https. Put Nexora behind a reverse proxy with a certificate, and open it at that address.';
  if (apple() && !installed()) return 'On an iPhone or iPad, first add Nexora to the home screen: open the share menu and choose "Add to Home Screen". Then open it from there and come back to this page.';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'This browser can not get notifications. In a private window, that is always so.';
  if (Notification.permission === 'denied') return 'Notifications from this address are blocked in your browser. Allow them in its settings for this site, then come back.';
  return null;
}

/** Called once when the page loads. */
export function startApp(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Without this, Chrome on Android shows a bar of its own
    e.preventDefault();
    offer = e as InstallOffer;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    changed();
  });
  // While developing it would hand out old files
  if (!('serviceWorker' in navigator) || !window.isSecureContext || !import.meta.env.PROD) return;
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((err: unknown) => console.warn('No service worker:', err));
}

/** Somebody has clicked a notification while Nexora was open. */
export function onOpen(goTo: (path: string) => void): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined;
  const heard = (e: MessageEvent<{ type?: string; path?: string }>) => {
    if (e.data.type === 'open' && e.data.path) goTo(localPath(e.data.path));
  };
  navigator.serviceWorker.addEventListener('message', heard);
  return () => navigator.serviceWorker.removeEventListener('message', heard);
}

const bytes = (base64url: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const text = (buffer: ArrayBuffer | null): string => (buffer ? btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '');

async function worker(): Promise<ServiceWorkerRegistration> {
  const waited = new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('The app part of Nexora did not start in this browser. Load the page again.')), 10_000));
  return Promise.race([navigator.serviceWorker.ready, waited]);
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushProblem()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** As on the server: enough of the address to find this browser in the list. */
export async function markOf(endpoint: string): Promise<string> {
  return text(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))).slice(0, 22);
}

/** Has to be called from a click, or browsers don't ask. */
export async function subscribe(key: string, wishes?: PushWishes): Promise<PushDevice> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Your browser did not allow it.');
  const { pushManager } = await worker();
  let subscription = await pushManager.getSubscription();
  // Made for another Nexora, or before its key was lost
  if (subscription && text(subscription.options.applicationServerKey) !== key) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  return register(subscription, wishes);
}

export async function register(subscription: PushSubscription, wishes?: PushWishes): Promise<PushDevice> {
  const { endpoint, keys } = subscription.toJSON();
  const { device } = await endpoints.push.save({ endpoint: endpoint!, keys: { p256dh: keys!.p256dh, auth: keys!.auth }, ...(wishes && { wishes }) });
  return device;
}

/** Say again whose browser this is: after signing in anew, the old session no longer stands for it. */
export async function renewSubscription(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  const { key, devices } = await endpoints.push.list();
  if (!key) return;
  const mark = await markOf(subscription.endpoint);
  if (text(subscription.options.applicationServerKey) !== key) await subscribe(key);
  else if (devices.some((d) => d.mark === mark)) await register(subscription);
  // Signed out here or removed elsewhere: then silence is what somebody wanted
  else await subscription.unsubscribe();
}

export async function unsubscribe(): Promise<void> {
  await (await currentSubscription())?.unsubscribe();
}
