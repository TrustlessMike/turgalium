/* =====================================================================
   TURGALIUM — LIGHTWEIGHT PWA SERVICE WORKER
   - Network-first for app shell (HTML, CSS, JS, manifest)
   - Cache-first for immutable /vendor/*, /logos/*, and /icons/*
   - NEVER intercepts or caches /api/*, /mcp, or non-GET requests
   ===================================================================== */

const SHELL_CACHE = 'turgalium-shell-v27';
const STATIC_CACHE = 'turgalium-static-v23';
const ACTIVE_CACHES = new Set([SHELL_CACHE, STATIC_CACHE]);

const PRECACHE_URLS = [
  '/',
  '/manifest.webmanifest',
  '/logos/turgalium.svg?v=7',
  '/icons/icon-192.png?v=4',
  '/icons/controls.svg?v=2',
  '/icon-motion.css?v=1',
  '/icon-motion.js?v=2',
  '/summary.css?v=3',
  '/analysis-view.js?v=2',
  '/fonts/plus-jakarta-sans-latin.woff2?v=1',
  '/fonts/dm-sans-latin.woff2?v=1',
  '/art/sol-tile.webp?v=3',
  '/art/usdc-tile.webp?v=3',
  '/art/sweep.webp?v=3',
  '/art/portfolio.webp?v=3',
  '/art/assistant.webp?v=3',
  '/art/wallet.webp?v=3',
  '/art/activity.webp?v=3',
  '/art/filaments.svg?v=3',
  '/art/route.svg?v=3',
  '/portfolio-monte-carlo.css?v=10',
  '/portfolio-monte-carlo-ui.js?v=9',
  '/portfolio-history.js?v=2',
  '/sol-history.js?v=4',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([caches.open(SHELL_CACHE), caches.open(STATIC_CACHE)])
      .then(([shell, assets]) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            fetch(url, { cache: 'no-cache' }).then((res) => {
              const cache = isImmutableStaticPath(url) ? assets : shell;
              if (res && res.ok) return cache.put(url, res);
              return null;
            })
          )
        )
      )
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (!ACTIVE_CACHES.has(key)) return caches.delete(key);
            return null;
          })
        )
      )
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

function isBypassPath(pathname) {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/mcp' ||
    pathname.startsWith('/mcp/') ||
    pathname === '/openapi.json' ||
    pathname.startsWith('/.well-known/')
  );
}

function isImmutableStaticPath(pathname) {
  return (
    pathname.startsWith('/vendor/') ||
    pathname.startsWith('/logos/') ||
    pathname.startsWith('/icons/')
  );
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok && response.type === 'basic') {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shellFallback = await cache.match('/');
      if (shellFallback) return shellFallback;
    }
    return new Response('Offline — please reconnect to load Turgalium.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

function isVersionedAsset(url) {
  return url.searchParams.has('v') && /\.(js|css|woff2)$/.test(url.pathname);
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  if (cached) return cached;
  const networkRes = await networkPromise;
  if (networkRes) return networkRes;
  return new Response('Offline — asset unavailable.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.destination === 'video' || request.headers.has('Range')) return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (isBypassPath(url.pathname)) return;

  if (isImmutableStaticPath(url.pathname)) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  if (isVersionedAsset(url)) {
    event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
    return;
  }

  event.respondWith(networkFirst(request, SHELL_CACHE));
});
