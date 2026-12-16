// Elementales Comunidad - Service Worker PWA + Notificaciones Push (Pedidos & Gestión)
// Estrategia 100% network-first para documentos HTML + soporte completo de notificaciones OS y App Badge.

const SW_VERSION = 'elementales-pwa-v3';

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

// Pass-through transparente a la red; documentos HTML siempre revalidan contra el servidor
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (event.request.mode === 'navigate' || event.request.destination === 'document') {
    event.respondWith(fetch(event.request, { cache: 'no-cache' }).catch(() => fetch(event.request)));
    return;
  }
  event.respondWith(fetch(event.request));
});

// Recepción de mensajes Push estándar (FCM / Web Push en segundo plano)
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = { body: event.data ? event.data.text() : '' };
  }

  const notif = payload.notification || payload;
  const data = payload.data || payload;
  const isGestion = String(data.app || data.url || '').includes('gestionelemental');

  const title = notif.title || (isGestion ? 'Gestión Elemental · Nuevo aviso' : 'Elementales · Compra Semanal');
  const options = {
    body: notif.body || 'Tenés una novedad en Elementales Comunidad.',
    icon: notif.icon || (isGestion ? '/public/assets/icons/icon-gestion-192.png' : '/public/assets/icons/icon-192.png'),
    badge: '/public/assets/icons/icon-192.png',
    tag: data.tag || ('elementales-' + Date.now()),
    renotify: true,
    vibrate: [180, 90, 180],
    data: {
      url: data.url || (isGestion ? '/gestionelemental/' : '/comprasemanal/'),
      orderId: data.orderId || '',
      app: isGestion ? 'gestion' : 'pedidos'
    }
  };

  event.waitUntil((async () => {
    await self.registration.showNotification(title, options);
    try {
      const badgeNum = Number(data.badgeCount || 0);
      if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
        if (badgeNum > 0) await self.navigator.setAppBadge(badgeNum);
        else await self.navigator.setAppBadge();
      }
    } catch (e) {}
  })());
});

// Disparo de notificación del sistema operativo desde la página abierta (Android/iOS PWA/Desktop)
self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'ELEMENTALES_SHOW_NOTIFICATION' && msg.title) {
    const isGestion = msg.app === 'gestion';
    event.waitUntil(
      self.registration.showNotification(msg.title, {
        body: msg.body || '',
        icon: msg.icon || (isGestion ? '/public/assets/icons/icon-gestion-192.png' : '/public/assets/icons/icon-192.png'),
        badge: '/public/assets/icons/icon-192.png',
        tag: msg.tag || ('el-local-' + Date.now()),
        renotify: true,
        vibrate: [180, 90, 180],
        data: {
          url: msg.url || (isGestion ? '/gestionelemental/' : '/comprasemanal/'),
          orderId: msg.orderId || '',
          app: isGestion ? 'gestion' : 'pedidos'
        }
      }).catch(() => {})
    );
  }
});

// Al tocar la notificación en el teléfono, abre o enfoca la app correspondiente
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (let i = 0; i < allClients.length; i++) {
      const client = allClients[i];
      try {
        const cUrl = new URL(client.url);
        const tUrl = new URL(targetUrl, self.location.origin);
        if (cUrl.origin === tUrl.origin && cUrl.pathname.replace(/\/index\.html$/, '/') === tUrl.pathname.replace(/\/index\.html$/, '/')) {
          await client.focus();
          client.postMessage({ type: 'ELEMENTALES_NOTIF_CLICKED', data: event.notification.data || {} });
          return;
        }
      } catch (e) {}
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});
