// Service worker: guarda la app en el equipo para que funcione sin internet.
// La lista de archivos y la versión salen de sw-precache.js (lo genera scripts/precache.mjs).
// La versión va aquí mismo (no solo en sw-precache.js): el navegador compara sw.js byte a byte
// para saber si hay una versión nueva. La reescribe scripts/precache.mjs.
const VERSION = '28c77139a9b3'; // VERSION
importScripts(`sw-precache.js?v=${VERSION}`);

const CACHE = `pdf-facil-${VERSION}`;

self.addEventListener('install', (event) => {
  // cache: 'reload' = pedirlo al servidor, no a la caché HTTP (si no, podría guardar archivos viejos).
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(self.PRECACHE.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('pdf-facil-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// La página pregunta la versión para mostrarla al pie del menú.
self.addEventListener('message', (event) => {
  if (event.data === 'version') event.source?.postMessage({ version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

  if (req.mode === 'navigate') {
    // Siempre la portada guardada: la app decide qué mostrar según el #.
    event.respondWith(caches.match('./index.html').then((r) => r || fetch(req)));
    return;
  }
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      // Recursos que no estaban precargados (ej. cmaps de pdf.js) se guardan al usarse.
      if (res.ok) cache.put(req, res.clone());
      return res;
    }),
  );
});
