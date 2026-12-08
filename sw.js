// Elementales Comunidad - Service Worker liviano para PWA
// Estrategia 100% network-first: nunca sirve HTML, precios ni pedidos desactualizados.

const SW_VERSION = 'elementales-pwa-v1';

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

// Pass-through transparente a la red para cumplir con el requisito PWA sin cachear datos dinámicos
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
