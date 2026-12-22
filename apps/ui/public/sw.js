// Lets the web app open offline at the bench. The page itself comes from the network first,
// so updates arrive at once; hashed assets never change, so they come from the cache first.
const CACHE = 'wattever-1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('wattever-') && name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  // The first visit loads before this worker exists, so the page lists what it used.
  if (event.data?.kind !== 'cache') return;
  const urls = event.data.urls.filter((url) => new URL(url).href.startsWith(self.registration.scope));
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Drop the previous version's files.
    for (const { url } of await cache.keys()) if (url.includes('/assets/') && !urls.includes(url)) await cache.delete(url);
    await Promise.allSettled(urls.map((url) => cache.add(url)));
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const asset = new URL(request.url).pathname.includes('/assets/');
    const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate', ignoreVary: true });
    if (asset && cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  })());
});
