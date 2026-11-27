// Service worker: guarda la app en el equipo para que funcione sin internet.
// La lista de archivos y la versión salen de sw-precache.js (lo genera scripts/precache.mjs).
// La versión va aquí mismo (no solo en sw-precache.js): el navegador compara sw.js byte a byte
// para saber si hay una versión nueva. La reescribe scripts/precache.mjs.
const VERSION = '251fe8234ca4'; // VERSION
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

// Compartir hacia la app (Web Share Target): el POST de "Compartir → PDF Fácil" trae los archivos.
// Se guardan aparte (esta caché no la borra la limpieza de versiones) y se vuelve a la app con una marca;
// la página los recupera y los borra (ver js/app.js).
const SHARE_CACHE = 'compartido-pdffacil';
async function recibirCompartidos(req) {
  const volver = Response.redirect(new URL('./?compartido=1#/menu', self.registration.scope).href, 303);
  try {
    const form = await req.formData();
    const files = form.getAll('archivos').filter((f) => typeof f !== 'string');
    await caches.delete(SHARE_CACHE);
    const cache = await caches.open(SHARE_CACHE);
    let i = 0;
    for (const f of files) {
      await cache.put(
        new URL(`compartido/${i++}`, self.registration.scope).href,
        new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-nombre': encodeURIComponent(f.name || 'archivo') } }),
      );
    }
  } catch (e) {
    console.warn('No se pudo recibir lo compartido', e);
  }
  return volver;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method === 'POST' && new URL(req.url).pathname === new URL('compartir', self.registration.scope).pathname) {
    event.respondWith(recibirCompartidos(req));
    return;
  }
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
