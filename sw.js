// Elementales Comunidad - Service Worker liviano para PWA
// Estrategia 100% network-first: nunca sirve HTML, precios ni pedidos desactualizados.

const SW_VERSION = 'elementales-pwa-v2';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Pass-through transparente a la red; documentos HTML siempre revalidan contra el servidor (evita caché viejo de GitHub Pages)
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (event.request.mode === 'navigate' || event.request.destination === 'document') {
    event.respondWith(fetch(event.request, { cache: 'no-cache' }).catch(() => fetch(event.request)));
    return;
  }
  event.respondWith(fetch(event.request));
});
