/*
 * Nexora's service worker: it makes the app open without a network, and shows
 * notifications while it is closed. It never keeps anything from /api or /ws,
 * so nothing about your lab stays on the phone.
 */
const CACHE = 'nexora-shell-1';
const PAGE = '/index.html';
const LOGO = ['/branding/nexora-core-80.webp', '/branding/nexora-core-160.webp', '/branding/nexora-detailed-160.webp', '/branding/nexora-detailed-320.webp'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([PAGE, ...LOGO])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

const mine = (path) => path.startsWith('/assets/') || path.startsWith('/branding/');

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;

  // Pages: always the newest one, and the last one seen when there is no network
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && (response.headers.get('content-type') || '').startsWith('text/html')) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(PAGE, copy)).then(tidy));
          }
          return response;
        })
        .catch(async () => (await caches.match(PAGE)) || Response.error()),
    );
    return;
  }

  // Files whose name changes with their content
  if (mine(url.pathname)) {
    event.respondWith(
      caches.match(request).then(
        (kept) =>
          kept ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
            }
            return response;
          }),
      ),
    );
  }
});

/** Drop the files of earlier versions, once there are many. */
async function tidy() {
  const cache = await caches.open(CACHE);
  const files = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith('/assets/'));
  if (files.length > 120) await Promise.all(files.slice(0, files.length - 80).map((r) => cache.delete(r)));
}

/* ── Notifications ─────────────────────────────────────────────────── */

self.addEventListener('push', (event) => {
  let note = {};
  try {
    note = event.data.json();
  } catch {
    // Browsers insist that something is shown
  }
  event.waitUntil(
    self.registration.showNotification(String(note.title || 'Nexora'), {
      body: String(note.body || 'Something happened. Open Nexora to see it.'),
      tag: String(note.tag || 'nexora'),
      renotify: !note.quiet,
      silent: Boolean(note.quiet),
      requireInteraction: note.severity === 'critical',
      icon: '/branding/app-192.png',
      badge: '/branding/app-badge-96.png',
      data: { path: note.path },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever a page of this Nexora
  const wanted = new URL(String((event.notification.data && event.notification.data.path) || '/'), self.location.origin);
  const url = wanted.origin === self.location.origin ? wanted.href : self.location.origin;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((w) => w.focused) || windows[0];
      if (!open) return self.clients.openWindow(url);
      await open.focus();
      // The app goes there itself, without loading anew
      open.postMessage({ type: 'open', path: wanted.pathname + wanted.search });
    }),
  );
});
