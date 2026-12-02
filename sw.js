/* ============================================================
   Service Worker — caché del cascarón + librería Leaflet
   ============================================================ */

const CACHE_NAME = 'geopwa-v4';
const LIB_CACHE  = 'geopwa-lib';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== LIB_CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Archivos de la app: primero caché, si no hay, red
  if (url.origin === location.origin) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
    return;
  }

  // Leaflet (unpkg): se guarda al primer uso para que la app abra sin internet
  if (url.hostname === 'unpkg.com') {
    e.respondWith(
      caches.open(LIB_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        const red = fetch(req)
          .then((r) => { if (r.ok || r.type === 'opaque') cache.put(req, r.clone()); return r; })
          .catch(() => hit);
        return hit || red;
      })
    );
  }
  // Teselas del mapa: siempre desde la red (no se guardan)
});
