/*
 * REX Quotes service worker: lets the app open and price quotes offline.
 *
 * - Pages: network first, falling back to the last copy (so updates arrive when online).
 * - Built files in /assets: cached once (their names change with every build).
 * - Price list, settings, template and sign-in state: network first, last copy offline.
 * - Everything else under /api: network only (saving offline is handled by the app).
 */
const SHELL = 'rex-shell-v2';
const DATA = 'rex-data-v1';
const OFFLINE_API = ['/api/catalog', '/api/settings', '/api/template/solar', '/api/auth/me'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.json', '/icon-192.png', '/icon-512.png'])).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Signing out clears the cached data, so the next person on this device can't see it offline
self.addEventListener('message', (e) => {
  if (e.data === 'clear-data') e.waitUntil(caches.delete(DATA));
});

async function networkFirst(req, cacheName, cacheKey) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(cacheKey ?? req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(cacheKey ?? req);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // The AI connector's sign-in pages and endpoints are never cached or served from the app shell
  if (url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/') || url.pathname === '/mcp') return;

  if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req, SHELL, '/'));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.open(SHELL).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  if (OFFLINE_API.includes(url.pathname)) {
    // The catalogue is cached without its ?refresh flag
    e.respondWith(networkFirst(req, DATA, url.pathname));
    return;
  }
  if (url.pathname.startsWith('/api/')) return;
  e.respondWith(networkFirst(req, SHELL));
});
