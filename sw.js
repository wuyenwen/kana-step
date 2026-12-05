const CACHE_NAME = 'kanastep-v4.3.0';
const AUDIO_CACHE_NAME = 'kanastep-audio-v1';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/tokens.css',
  './css/styles.css',
  './js/app.js',
  './js/storage.js',
  './js/audio.js',
  './js/canvas.js',
  './js/quiz.js',
  './js/pronunciation.js',
  './js/drive-sync.js',
  './data/kana-data.json',
  './data/curriculum-plan.json',
  './data/confusables.json',
  './data/pronunciation-drills.json',
  './audio/audio-manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const keepCaches = new Set([CACHE_NAME, AUDIO_CACHE_NAME]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => !keepCaches.has(key))
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Strictly pass through all cross-origin requests (e.g. script.google.com, script.googleusercontent.com)
  // and all non-GET requests (e.g. POST sync payloads) without intercepting!
  if (url.origin !== self.location.origin) return;
  if (request.method !== 'GET') return;

  // Dynamic Cache-First for ./audio/**/*.mp3 so played pronunciation clips stay cached offline
  if (url.pathname.includes('/audio/') && url.pathname.endsWith('.mp3')) {
    event.respondWith(
      caches.open(AUDIO_CACHE_NAME).then((audioCache) =>
        audioCache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((response) => {
            if (response && response.ok && response.status === 200) {
              audioCache.put(request, response.clone());
            }
            return response;
          });
        })
      )
    );
    return;
  }

  // Navigation requests: network-first with cache fallback for offline PWA launch
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Core static assets & JSON data: stale-while-revalidate for fast offline-first UX
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
