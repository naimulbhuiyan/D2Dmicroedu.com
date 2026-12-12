/* microedu.com service worker — makes the site an installable app.
   Strategy: API calls always go to the network (live data, never
   cached); pages are network-first with a cached fallback so the app
   still opens offline; static assets are stale-while-revalidate. */
const CACHE = 'microedu-v10';
const SHELL = [
  '/', '/help', '/dashboard', '/register', '/teachers', '/plans',
  '/faq', '/activity', '/styles.css', '/app.js', '/manifest.json',
  '/logo.svg', '/icon-192.png', '/icon-512.png', '/icon-180.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  /* Live data: never cache API responses. */
  if (url.pathname.startsWith('/api/')) return;

  /* Pages: fresh first, cached copy when offline. */
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, copy));
          return res;
        })
        .catch(() => caches.match(event.request).then(hit => hit || caches.match('/')))
    );
    return;
  }

  /* Static assets: serve cache instantly, refresh in the background. */
  event.respondWith(
    caches.match(event.request).then(hit => {
      const refresh = fetch(event.request)
        .then(res => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(event.request, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || refresh;
    })
  );
});
