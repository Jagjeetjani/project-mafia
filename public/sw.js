// Project Mafia PWA Service Worker — Versioned Offline Shell, Hashed Chunk Cache & Safe Fallbacks
const BUILD_VERSION = 'dev-v1';
const CACHE_NAME = `project-mafia-${BUILD_VERSION}`;
const FONT_CACHE = 'project-mafia-fonts-v1';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './logo.png',
  './logo-maskable.png',
  './favicon.png',
  './apple-touch-icon.png',
  './payment-qr.jpg'
];

function isBypassHost(hostname) {
  return (
    hostname.includes('firebaseio.com') ||
    hostname.includes('firebasedatabase.app') ||
    hostname.endsWith('firebaseapp.com') ||
    hostname === 'accounts.google.com' ||
    hostname.includes('identitytoolkit.googleapis.com') ||
    hostname.includes('securetoken.googleapis.com') ||
    (hostname.includes('googleapis.com') && !hostname.includes('fonts.googleapis.com'))
  );
}

function isFontRequest(hostname) {
  return hostname === 'fonts.googleapis.com' || hostname === 'fonts.gstatic.com';
}

function isHashedAsset(pathname) {
  return /\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.(js|css|woff2?|png|jpg|jpeg|webp|svg)$/.test(pathname);
}

// Install: Precache critical shell + all build-emitted chunks/assets with HTTP cache bypass
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const uniqueAssets = Array.from(new Set(PRECACHE_ASSETS));
    await cache.addAll(
      uniqueAssets.map((url) => new Request(url, { cache: 'reload' }))
    );
    await self.skipWaiting();
  })());
});

// Support explicit activation message from registration listener
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Activate: Clean up outdated deployment caches and claim all clients
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key !== CACHE_NAME && key !== FONT_CACHE)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

// Fetch: Network-first navigations with awaited fallback, Cache-first hashed chunks, bypass Firebase APIs
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (isBypassHost(url.hostname)) return;
  if (url.origin === self.location.origin && url.pathname.startsWith('/__/')) return;

  // Font stylesheets & font binaries (cross-origin): Stale-while-revalidate in dedicated font cache
  if (isFontRequest(url.hostname)) {
    event.respondWith((async () => {
      const cache = await caches.open(FONT_CACHE);
      const cached = await cache.match(req);
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && (res.ok || res.type === 'opaque')) {
            cache.put(req, res.clone());
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }
      return (await networkFetch) || new Response('', { status: 504 });
    })());
    return;
  }

  // Leave other third-party requests untouched
  if (url.origin !== self.location.origin) return;

  // Navigation requests (SPA HTML shell): Network-first with awaited offline index fallback
  if (req.mode === 'navigate' || req.destination === 'document') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const networkResponse = await fetch(req);
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          await cache.put('./index.html', networkResponse.clone());
        }
        return networkResponse;
      } catch {
        const fallback =
          (await cache.match('./index.html', { ignoreSearch: true })) ||
          (await cache.match('./', { ignoreSearch: true })) ||
          (await cache.match(req));
        return fallback || new Response('Offline: application shell is not cached yet.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  // Immutable content-hashed Vite bundles (/assets/*-<hash>.js|css): Cache-first within active release cache
  if (isHashedAsset(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        const networkResponse = await fetch(req);
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          await cache.put(req, networkResponse.clone());
        }
        return networkResponse;
      } catch {
        return new Response('Offline: requested module unavailable in cache.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  // Unhashed same-origin assets (manifest, icons, QR): Stale-while-revalidate inside versioned cache
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req);
    const networkFetch = fetch(req)
      .then(async (networkResponse) => {
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          await cache.put(req, networkResponse.clone());
        }
        return networkResponse;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(networkFetch);
      return cached;
    }
    return (await networkFetch) || new Response('Offline', { status: 503 });
  })());
});
