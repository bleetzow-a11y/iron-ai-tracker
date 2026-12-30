/* Only public app assets are cached. OpenAI requests and user data never enter Cache Storage. */
const scope = self.registration.scope;
const cachePrefix = `iron-ai-shell:${scope}:`;
const cacheName = `${cachePrefix}v17`;
const shell = new URL('./index.html', scope).href;
const assets = [
  './index.html', './styles.css', './workouts.js', './app.js', './running-data.js', './running.js', './manifest.json',
  './assets/training-hero.webp', './assets/icon-192.png', './assets/icon-512.png', './assets/icon-maskable.png',
  './assets/fonts/barlow-condensed-700.woff2', './assets/fonts/dm-sans.woff2',
  './assets/vendor/chart.umd.min.js'
].map(file => new URL(file, scope).href);
const libraries = [
  'https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.1.17',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.9/dist/chart.umd.min.js'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(assets.map(url => new Request(url, { cache: 'reload' })));
    // A CDN outage should not stop the core PWA from installing.
    await Promise.allSettled(libraries.map(url => {
      const request = new Request(url, { mode: 'cors', credentials: 'omit', signal: AbortSignal.timeout(8000) });
      return cache.add(request);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Hash navigation belongs to the app shell; real helper HTML pages retain their own response.
  const isNavigation = request.mode === 'navigate' && [scope, shell].includes(url.origin + url.pathname);
  if (!isNavigation && !assets.includes(request.url) && !libraries.includes(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(isNavigation ? shell : request);
    if (cached) return cached;
    const response = await fetch(request);
    if (!isNavigation && response.ok) await cache.put(request, response.clone()).catch(() => {});
    return response;
  })());
});

