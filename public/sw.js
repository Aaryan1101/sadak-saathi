/* Offline shell. The app opens with no signal; complaints made offline are queued
 * by offline.js and sent later. API calls are never cached. */
const VERSION = 'sadak-saathi-v21';
const SHELL = [
  '/', '/status', '/impact', '/ride', '/manifest.webmanifest', '/css/app.css',
  '/fonts/schibsted-grotesk-latin-700-normal.woff2', '/fonts/schibsted-grotesk-latin-600-normal.woff2', '/fonts/schibsted-grotesk-latin-500-normal.woff2', '/fonts/spline-mono-latin-600-normal.woff2', '/fonts/lato-latin-400-normal.woff2', '/fonts/lato-latin-700-normal.woff2', '/fonts/spline-mono-latin-500-normal.woff2', '/fonts/material-symbols.woff2',
  '/shared/parser.js', '/shared/spoken.js',
  '/js/i18n.js', '/js/voice.js',
  '/js/account.js', '/js/wispr.js', '/js/mine.js', '/js/photo.js', '/js/offline.js',
  '/js/track.js', '/js/pwa.js', '/js/map.js', '/js/ambient.js', '/js/native.js', '/js/config.js', '/js/shell.js', '/js/theme.js', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css',
  '/js/app.js', '/js/status.js', '/js/ride.js', '/js/impact.js',
  '/icons/icon.svg', '/icons/icon-192.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/admin' || url.pathname.startsWith('/js/admin')) return;

  // Pages: try the network (fresh), fall back to the cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match('/'))),
    );
    return;
  }

  // Assets: serve the cached copy immediately and refresh it in the background.
  event.respondWith(
    caches.match(request).then((hit) => {
      const refresh = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => hit);
      return hit || refresh;
    }),
  );
});
