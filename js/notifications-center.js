/* ============================================================================
 * Elementales Comunidad · Centro de Notificaciones, Contador & Push PWA
 * Funciona en AMBAS apps:
 *  - App de Gestión (gestionelemental): alerta en vivo ante nuevos pedidos,
 *    contador en campanita + badge nativo en ícono del teléfono (App Badging API)
 *    + emisor de avisos comunitarios hacia la App de Pedidos.
 *  - App de Pedidos (comprasemanal): recibe avisos comunitarios desde Gestión
 *    (apertura, cierre lunes 15 hs, nafta, retiro) + cambios de estado de sus
 *    propios pedidos, con alertas en el celular y contador en la app.
 * ============================================================================ */
(function (root) {
  'use strict';

  var BASE_TITLE = document.title || 'Elementales Comunidad';
  var ANNOUNCEMENTS_COL = 'anuncios_push';

  var cfg = {
    mode: 'pedidos', // 'gestion' | 'pedidos'
    storagePrefix: 'el_notif_pedidos_v1',
    icon: '/public/assets/icons/icon-192.png',
    targetUrl: '/comprasemanal/',
    accentBg: '#586b35',
    titleLabel: 'Avisos · Compra Semanal'
  };

  var state = {
    initialized: false,
    items: [], // { id, icon, title, body, ts, read, kind, orderId, url }
    seenOrderIds: {},
    baselineLoaded: false,
    myOrderStatuses: {},
    soundEnabled: true,
    popoverOpen: false,
    unsubAnnouncements: null,
    unsubMyOrders: []
  };

  function key(suffix) {
    return cfg.storagePrefix + '_' + suffix;
  }

  function loadJson(k, fallback) {
    try {
      var raw = localStorage.getItem(k);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function saveJson(k, val) {
    try {
      localStorage.setItem(k, JSON.stringify(val));
    } catch (e) {}
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatRelTime(ts) {
    var diff = Math.max(0, Date.now() - Number(ts || 0));
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return 'ahora';
    if (mins < 60) return 'hace ' + mins + ' min';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return 'hace ' + hrs + ' h';
    try {
      return new Date(ts).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return '';
    }
  }

  function playGentleChime() {
    if (!state.soundEnabled) return;
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      var ctx = new AudioCtx();
      var now = ctx.currentTime;
      [587.33, 880].forEach(function (freq, i) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.11);
        gain.gain.setValueAtTime(0.0001, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.09, now + i * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.11 + 0.24);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.11);
        osc.stop(now + i * 0.11 + 0.26);
      });
    } catch (e) {}
  }

  function getPermissionState() {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission || 'default';
  }

  function isIOSBrowserNotInstalled() {
    var ua = navigator.userAgent || '';
    var isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
    return isIOS && !standalone;
  }

  async function requestNotificationPermission() {
    if (typeof Notification === 'undefined') {
      return { granted: false, reason: isIOSBrowserNotInstalled() ? 'ios_install_required' : 'unsupported' };
    }
    try {
      var perm = await Notification.requestPermission();
      renderPopover();
      if (perm === 'granted') {
        fireOSNotification({
          title: cfg.mode === 'gestion' ? '🔔 Alertas activadas en Gestión Elemental' : '🔔 Alertas activadas en Compra Semanal',
          body: cfg.mode === 'gestion'
            ? 'Te vamos a avisar en tu teléfono cada vez que ingrese un pedido nuevo.'
            : 'Vas a recibir avisos cuando abra la compra, cierre, se defina la nafta o esté listo tu pedido.',
          tag: 'el-perm-granted-' + cfg.mode,
          url: cfg.targetUrl
        });
        return { granted: true };
      }
      return { granted: false, reason: perm };
    } catch (e) {
      return { granted: false, reason: 'error' };
    }
  }

  async function fireOSNotification(opts) {
    if (!opts || !opts.title) return false;
    if (getPermissionState() !== 'granted') return false;

    var payload = {
      title: opts.title,
      body: opts.body || '',
      icon: opts.icon || cfg.icon,
      badge: '/public/assets/icons/icon-192.png',
      tag: opts.tag || ('el-' + cfg.mode + '-' + Date.now()),
      renotify: true,
      vibrate: [180, 90, 180],
      data: {
        url: opts.url || cfg.targetUrl,
        orderId: opts.orderId || '',
        app: cfg.mode
      }
    };

    try {
      if ('serviceWorker' in navigator) {
        var reg = await navigator.serviceWorker.ready;
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification(payload.title, payload);
          return true;
        }
        if (reg && reg.active) {
          reg.active.postMessage({
            type: 'ELEMENTALES_SHOW_NOTIFICATION',
            app: cfg.mode,
            title: payload.title,
            body: payload.body,
            icon: payload.icon,
            tag: payload.tag,
            url: payload.data.url,
            orderId: payload.data.orderId
          });
          return true;
        }
      }
    } catch (e) {}

    try {
      var n = new Notification(payload.title, {
        body: payload.body,
        icon: payload.icon,
        tag: payload.tag
      });
      n.onclick = function () {
        try { window.focus(); } catch (err) {}
        n.close();
      };
      return true;
    } catch (e2) {
      return false;
    }
  }

  function getUnreadCount() {
    var count = 0;
    for (var i = 0; i < state.items.length; i++) {
      if (!state.items[i].read) count++;
    }
    return count;
  }

  function syncBadgesAndCounters() {
    var unread = getUnreadCount();

    // 1. Contador en la campanita dentro de la app
    var badgeEl = document.getElementById('el-notif-badge');
    if (badgeEl) {
      if (unread > 0) {
        badgeEl.textContent = unread > 99 ? '99+' : String(unread);
        badgeEl.classList.remove('hidden');
      } else {
        badgeEl.textContent = '0';
        badgeEl.classList.add('hidden');
      }
    }

    var bellBtn = document.getElementById('el-notif-bell-btn');
    if (bellBtn) {
      bellBtn.setAttribute('aria-label', unread > 0 ? ('Notificaciones (' + unread + ' sin leer)') : 'Notificaciones');
    }

    // 2. Contador en la pestaña del navegador
    if (unread > 0) {
      document.title = '(' + unread + ') ' + BASE_TITLE;
    } else {
      document.title = BASE_TITLE;
    }

    // 3. Badge nativo en el ícono de la App instalada (Android, iOS 16.4+ PWA, Windows, macOS)
    try {
      if (typeof navigator.setAppBadge === 'function') {
        if (unread > 0) navigator.setAppBadge(unread).catch(function () {});
        else if (typeof navigator.clearAppBadge === 'function') navigator.clearAppBadge().catch(function () {});
      }
    } catch (e) {}
  }

  function persistItems() {
    if (state.items.length > 40) state.items = state.items.slice(0, 40);
    saveJson(key('items'), state.items);
  }

  function addNotification(item, opts) {
    opts = opts || {};
    if (!item || !item.id) return false;
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === item.id) return false; // Evitar duplicados
    }
    var entry = {
      id: String(item.id),
      icon: item.icon || '🔔',
      title: String(item.title || 'Aviso'),
      body: String(item.body || ''),
      ts: Number(item.ts || Date.now()),
      read: !!opts.alreadyRead,
      kind: item.kind || 'info',
      orderId: item.orderId || '',
      url: item.url || cfg.targetUrl
    };
    state.items.unshift(entry);
    state.items.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    persistItems();
    syncBadgesAndCounters();
    renderPopover();

    if (!opts.silent) {
      playGentleChime();
      fireOSNotification({
        title: entry.icon + ' ' + entry.title,
        body: entry.body,
        tag: entry.id,
        orderId: entry.orderId,
        url: entry.url
      });
      // Mostrar toast discreto en pantalla si la función existe
      if (typeof root.showElementalesToast === 'function') {
        root.showElementalesToast(entry.icon + ' ' + entry.title + (entry.body ? ' — ' + entry.body : ''), 'info');
      }
    }
    return true;
  }

  function markAllRead() {
    state.items.forEach(function (it) { it.read = true; });
    persistItems();
    syncBadgesAndCounters();
    renderPopover();
  }

  function markOneRead(id) {
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === id) {
        state.items[i].read = true;
        var it = state.items[i];
        persistItems();
        syncBadgesAndCounters();
        renderPopover();
        if (cfg.mode === 'gestion' && it.kind === 'new_order' && typeof root.navigateToPanel === 'function') {
          closePopover();
          root.navigateToPanel('semanal');
          if (typeof root.switchAdminTab === 'function') root.switchAdminTab('pedidos');
        }
        break;
      }
    }
  }

  function clearReadNotifications() {
    state.items = state.items.filter(function (it) { return !it.read; });
    persistItems();
    syncBadgesAndCounters();
    renderPopover();
  }

  function toggleSound() {
    state.soundEnabled = !state.soundEnabled;
    saveJson(key('sound'), state.soundEnabled);
    renderPopover();
  }

  // -------------------------------------------------------------------------
  // EMISIÓN DE AVISOS COMUNITARIOS DESDE GESTIÓN -> APP DE PEDIDOS
  // -------------------------------------------------------------------------
  async function publishCommunityAlert(title, body, presetIcon) {
    var cleanTitle = String(title || '').trim();
    var cleanBody = String(body || '').trim();
    if (!cleanTitle) {
      if (typeof root.showElementalesToast === 'function') {
        root.showElementalesToast('Escribí un título para el aviso.', 'warning');
      }
      return { success: false };
    }
    if (typeof root.ElementalesFirebase === 'undefined' || !root.ElementalesFirebase.init || !root.ElementalesFirebase.init() || !root.ElementalesFirebase.db) {
      if (typeof root.showElementalesToast === 'function') {
        root.showElementalesToast('Firebase no está conectado en este momento.', 'error');
      }
      return { success: false };
    }

    var docId = 'ALERT-' + Date.now().toString(36).toUpperCase();
    var payload = {
      id: docId,
      icon: presetIcon || '📣',
      title: cleanTitle,
      body: cleanBody,
      channel: 'comprasemanal',
      createdAt: Date.now(),
      sentBy: (document.getElementById('admin-user-display-name') && document.getElementById('admin-user-display-name').textContent.trim()) || 'Gestión Elemental'
    };

    try {
      await root.ElementalesFirebase.db.collection(ANNOUNCEMENTS_COL).doc(docId).set(payload);
      addNotification({
        id: 'sent-' + docId,
        icon: '📣',
        title: 'Aviso enviado a la App de Pedidos',
        body: cleanTitle + (cleanBody ? ' · ' + cleanBody : ''),
        ts: Date.now(),
        kind: 'sent_alert'
      }, { alreadyRead: true, silent: true });
      if (typeof root.showElementalesToast === 'function') {
        root.showElementalesToast('✓ Aviso enviado a la App de Compra Semanal.', 'success');
      }
      return { success: true, id: docId };
    } catch (err) {
      console.warn('[Notif] Error publicando aviso:', err);
      if (typeof root.showElementalesToast === 'function') {
        root.showElementalesToast('No se pudo enviar el aviso: ' + (err.message || err), 'error');
      }
      return { success: false, error: err };
    }
  }

  // -------------------------------------------------------------------------
  // HOOK EN GESTIÓN: DETECTAR PEDIDOS NUEVOS EN TIEMPO REAL
  // -------------------------------------------------------------------------
  function onOrdersUpdated(ordersList) {
    if (cfg.mode !== 'gestion' || !Array.isArray(ordersList)) return;

    // Primera carga: cargar IDs ya vistos del almacenamiento local
    if (!state.baselineLoaded) {
      var savedSeen = loadJson(key('seen_orders'), null);
      if (savedSeen && typeof savedSeen === 'object' && Object.keys(savedSeen).length > 0) {
        state.seenOrderIds = savedSeen;
        // Cualquier pedido reciente (últimas 48h) que NO esté en seenOrderIds se muestra como pendiente sin leer
        var cutoff = Date.now() - 48 * 60 * 60 * 1000;
        var newlyFound = [];
        ordersList.forEach(function (o) {
          var oid = String((o && (o.id || o.number)) || '').trim();
          if (!oid) return;
          if (!state.seenOrderIds[oid]) {
            state.seenOrderIds[oid] = true;
            var ts = Number(o.timestamp || 0);
            if (!ts || ts >= cutoff) newlyFound.push(o);
          }
        });
        saveJson(key('seen_orders'), state.seenOrderIds);
        newlyFound.slice(0, 8).forEach(function (o) {
          var oid = String(o.id || o.number || '');
          var client = String(o.clientName || o.nombre || 'Vecin@');
          var total = Math.round(Number(o.total || 0)).toLocaleString('es-AR');
          var nodo = String(o.nodoNombre || o.circuloNombre || '');
          addNotification({
            id: 'ord-' + oid,
            icon: '🛒',
            title: 'Nuevo pedido #' + oid + ' · ' + client,
            body: '$' + total + (nodo ? ' · ' + nodo : ''),
            ts: Number(o.timestamp || Date.now()),
            kind: 'new_order',
            orderId: oid,
            url: '/gestionelemental/?panel=semanal'
          }, { silent: newlyFound.length > 3 });
        });
      } else {
        // Muy primera vez en este dispositivo: marcar actuales como base para alertar desde el próximo
        ordersList.forEach(function (o) {
          var oid = String((o && (o.id || o.number)) || '').trim();
          if (oid) state.seenOrderIds[oid] = true;
        });
        saveJson(key('seen_orders'), state.seenOrderIds);
      }
      state.baselineLoaded = true;
      return;
    }

    // Actualizaciones en tiempo real posteriores: alertar CADA pedido nuevo al instante
    var addedAny = false;
    ordersList.forEach(function (o) {
      var oid = String((o && (o.id || o.number)) || '').trim();
      if (!oid || state.seenOrderIds[oid]) return;
      state.seenOrderIds[oid] = true;
      addedAny = true;

      var client = String(o.clientName || o.nombre || 'Vecin@');
      var total = Math.round(Number(o.total || 0)).toLocaleString('es-AR');
      var nodo = String(o.nodoNombre || o.circuloNombre || '');
      var itemsCount = Array.isArray(o.items) ? o.items.length : Number(o.totalItems || 0);

      addNotification({
        id: 'ord-' + oid,
        icon: '🛒',
        title: 'Nuevo pedido #' + oid + ' · ' + client,
        body: (itemsCount ? (itemsCount + ' ítems · ') : '') + '$' + total + (nodo ? ' · ' + nodo : ''),
        ts: Number(o.timestamp || Date.now()),
        kind: 'new_order',
        orderId: oid,
        url: '/gestionelemental/?panel=semanal'
      }, { silent: false });
    });

    if (addedAny) {
      saveJson(key('seen_orders'), state.seenOrderIds);
    }
  }

  // -------------------------------------------------------------------------
  // HOOK EN APP DE PEDIDOS: ESCUCHAR AVISOS DE GESTIÓN + MIS PEDIDOS
  // -------------------------------------------------------------------------
  function registerMyOrder(order) {
    if (!order) return;
    var oid = String(order.id || order.number || '').trim();
    if (!oid) return;
    var myIds = loadJson('elementales_my_order_ids_v1', []);
    if (!Array.isArray(myIds)) myIds = [];
    if (myIds.indexOf(oid) === -1) {
      myIds.unshift(oid);
      if (myIds.length > 5) myIds = myIds.slice(0, 5);
      saveJson('elementales_my_order_ids_v1', myIds);
    }
    state.myOrderStatuses[oid] = String(order.status || 'Pendiente');
    saveJson(key('my_statuses'), state.myOrderStatuses);

    addNotification({
      id: 'my-created-' + oid,
      icon: '✅',
      title: 'Pedido #' + oid + ' registrado',
      body: 'Te avisaremos acá cuando cambie de estado o esté listo para retirar.',
      ts: Date.now(),
      kind: 'my_order',
      orderId: oid,
      url: '/comprasemanal/'
    }, { silent: false });

    attachMyOrderListeners();
  }

  function attachMyOrderListeners() {
    if (cfg.mode !== 'pedidos') return;
    if (typeof root.ElementalesFirebase === 'undefined' || !root.ElementalesFirebase.init || !root.ElementalesFirebase.init() || !root.ElementalesFirebase.db) return;

    state.unsubMyOrders.forEach(function (u) { try { u(); } catch (e) {} });
    state.unsubMyOrders = [];

    var myIds = loadJson('elementales_my_order_ids_v1', []);
    if (!Array.isArray(myIds) || myIds.length === 0) return;

    myIds.slice(0, 4).forEach(function (oid) {
      try {
        var unsub = root.ElementalesFirebase.db.collection('pedidos').doc(String(oid)).onSnapshot(function (doc) {
          if (!doc.exists) return;
          var d = doc.data() || {};
          var newStatus = String(d.status || 'Pendiente').trim();
          var prevStatus = state.myOrderStatuses[oid];
          if (prevStatus && prevStatus !== newStatus) {
            addNotification({
              id: 'status-' + oid + '-' + newStatus + '-' + Date.now(),
              icon: newStatus.toLowerCase().includes('listo') ? '🎉' : '📦',
              title: 'Actualización de tu pedido #' + oid,
              body: 'Estado actual: ' + newStatus + (d.nodoNombre ? ' · ' + d.nodoNombre : ''),
              ts: Date.now(),
              kind: 'order_status',
              orderId: oid,
              url: '/comprasemanal/'
            }, { silent: false });
          }
          state.myOrderStatuses[oid] = newStatus;
          saveJson(key('my_statuses'), state.myOrderStatuses);
        }, function () {});
        state.unsubMyOrders.push(unsub);
      } catch (e) {}
    });
  }

  function attachCommunityAnnouncementsListener() {
    if (cfg.mode !== 'pedidos') return;
    if (typeof root.ElementalesFirebase === 'undefined' || !root.ElementalesFirebase.init || !root.ElementalesFirebase.init() || !root.ElementalesFirebase.db) return;

    if (state.unsubAnnouncements) {
      try { state.unsubAnnouncements(); } catch (e) {}
    }

    var firstSnap = true;
    var lastSeenAlertTs = Number(loadJson(key('last_alert_ts'), 0) || 0);

    try {
      state.unsubAnnouncements = root.ElementalesFirebase.db
        .collection(ANNOUNCEMENTS_COL)
        .orderBy('createdAt', 'desc')
        .limit(8)
        .onSnapshot(function (snap) {
          var maxTs = lastSeenAlertTs;
          snap.forEach(function (doc) {
            var d = doc.data() || {};
            var id = 'ann-' + (d.id || doc.id);
            var ts = Number(d.createdAt || 0);
            if (ts > maxTs) maxTs = ts;
            var isOlderThanLastVisit = firstSnap && lastSeenAlertTs > 0 && ts <= lastSeenAlertTs;
            var isVeryOldOnFirstInstall = firstSnap && lastSeenAlertTs === 0 && (Date.now() - ts > 48 * 60 * 60 * 1000);
            addNotification({
              id: id,
              icon: d.icon || '📣',
              title: d.title || 'Aviso de Elementales',
              body: d.body || '',
              ts: ts || Date.now(),
              kind: 'community_alert',
              url: '/comprasemanal/'
            }, {
              alreadyRead: isOlderThanLastVisit || isVeryOldOnFirstInstall,
              silent: firstSnap && (isOlderThanLastVisit || isVeryOldOnFirstInstall)
            });
          });
          if (maxTs > lastSeenAlertTs) {
            lastSeenAlertTs = maxTs;
            saveJson(key('last_alert_ts'), lastSeenAlertTs);
          }
          firstSnap = false;
        }, function () {});
    } catch (e) {}
  }

  // -------------------------------------------------------------------------
  // UI DEL CENTRO DE NOTIFICACIONES (POPOVER DESPLEGABLE)
  // -------------------------------------------------------------------------
  function ensurePopoverElement() {
    var existing = document.getElementById('el-notif-popover');
    if (existing) return existing;

    var wrap = document.createElement('div');
    wrap.id = 'el-notif-popover';
    wrap.className = 'hidden fixed right-3 sm:right-6 top-16 z-50 w-[calc(100vw-24px)] max-w-sm bg-white border border-stone-200 rounded-3xl shadow-2xl overflow-hidden text-stone-900';
    wrap.style.maxHeight = '82vh';
    wrap.style.display = 'none';
    wrap.style.flexDirection = 'column';
    document.body.appendChild(wrap);
    return wrap;
  }

  function openPopover() {
    var pop = ensurePopoverElement();
    state.popoverOpen = true;
    renderPopover();
    pop.classList.remove('hidden');
    pop.style.display = 'flex';
  }

  function closePopover() {
    var pop = document.getElementById('el-notif-popover');
    state.popoverOpen = false;
    if (pop) {
      pop.classList.add('hidden');
      pop.style.display = 'none';
    }
  }

  function togglePopover() {
    if (state.popoverOpen) closePopover();
    else openPopover();
  }

  function sendTestNotification() {
    var perm = getPermissionState();
    if (perm !== 'granted') {
      requestNotificationPermission();
      return;
    }
    addNotification({
      id: 'test-' + Date.now(),
      icon: cfg.mode === 'gestion' ? '🛒' : '🌱',
      title: cfg.mode === 'gestion' ? 'Prueba · Pedido nuevo en Gestión' : 'Prueba · Aviso Compra Semanal',
      body: 'Las notificaciones en este dispositivo están funcionando correctamente.',
      ts: Date.now(),
      kind: 'test'
    }, { silent: false });
  }

  function fillQuickAlert(title, body, icon) {
    var tInp = document.getElementById('el-notif-alert-title');
    var bInp = document.getElementById('el-notif-alert-body');
    if (tInp) tInp.value = title;
    if (bInp) bInp.value = body;
    if (tInp) tInp.dataset.presetIcon = icon || '📣';
  }

  async function submitCommunityAlertForm() {
    var tInp = document.getElementById('el-notif-alert-title');
    var bInp = document.getElementById('el-notif-alert-body');
    var btn = document.getElementById('el-notif-alert-send-btn');
    if (!tInp) return;
    var title = tInp.value.trim();
    var body = bInp ? bInp.value.trim() : '';
    var icon = tInp.dataset.presetIcon || '📣';
    if (!title) { tInp.focus(); return; }
    if (btn) { btn.disabled = true; btn.textContent = 'Enviando...'; }
    var res = await publishCommunityAlert(title, body, icon);
    if (btn) { btn.disabled = false; btn.textContent = '📣 Enviar a la App de Pedidos'; }
    if (res && res.success) {
      tInp.value = '';
      if (bInp) bInp.value = '';
    }
  }

  function renderPopover() {
    var pop = document.getElementById('el-notif-popover');
    if (!pop) return;

    var unread = getUnreadCount();
    var perm = getPermissionState();
    var iosNeedsInstall = isIOSBrowserNotInstalled();

    var permBannerHtml = '';
    if (perm === 'granted') {
      permBannerHtml =
        '<div class="px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between gap-2 text-[11px]">' +
          '<span class="font-bold text-emerald-800">✅ Notificaciones del teléfono activas</span>' +
          '<button type="button" onclick="ElementalesNotifications.sendTest()" class="px-2 py-0.5 rounded-lg bg-white border border-emerald-300 text-emerald-800 font-bold cursor-pointer hover:bg-emerald-100">🧪 Probar</button>' +
        '</div>';
    } else if (iosNeedsInstall) {
      permBannerHtml =
        '<div class="px-4 py-2.5 bg-amber-50 border-b border-amber-200 space-y-1.5 text-[11px] text-amber-950">' +
          '<p class="font-bold">📱 En iPhone, primero instalá la app en tu inicio para recibir alertas push.</p>' +
          '<button type="button" data-pwa-install-trigger class="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold cursor-pointer">Ver cómo instalar en 2 pasos</button>' +
        '</div>';
    } else if (perm === 'denied') {
      permBannerHtml =
        '<div class="px-4 py-2 bg-rose-50 border-b border-rose-200 text-[11px] text-rose-800 font-semibold">' +
          '🔕 Notificaciones bloqueadas en el navegador. Habilitalas desde el candado 🔒 de la barra de dirección.' +
        '</div>';
    } else {
      permBannerHtml =
        '<div class="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-2">' +
          '<div class="text-[11px] text-amber-950 leading-snug">' +
            '<strong class="block">Activá alertas en tu teléfono</strong>' +
            '<span class="opacity-80">' + (cfg.mode === 'gestion' ? 'Enterate al instante cuando entra un pedido.' : 'Recibí avisos de apertura, cierre y retiro.') + '</span>' +
          '</div>' +
          '<button type="button" onclick="ElementalesNotifications.requestPermission()" class="px-3 py-1.5 rounded-xl text-white font-black text-[11px] cursor-pointer shrink-0 shadow-xs" style="background:' + cfg.accentBg + ';">🔔 Activar</button>' +
        '</div>';
    }

    var adminBroadcastHtml = '';
    if (cfg.mode === 'gestion') {
      adminBroadcastHtml =
        '<details class="border-b border-stone-200 bg-stone-50/80">' +
          '<summary class="px-4 py-2.5 text-xs font-black text-stone-800 cursor-pointer hover:bg-stone-100 flex items-center justify-between select-none">' +
            '<span>📣 Enviar aviso a la App de Pedidos</span>' +
            '<span class="text-[10px] text-stone-400">▼</span>' +
          '</summary>' +
          '<div class="px-4 pb-3 pt-1 space-y-2">' +
            '<div class="flex flex-wrap gap-1">' +
              '<button type="button" onclick="ElementalesNotifications.fillQuickAlert(\'¡Abrió la Compra Semanal!\', \'Ya podés hacer tu pedido agroecológico. Cierra el lunes 15:00 hs.\', \'🌱\')" class="px-2 py-0.5 rounded-lg bg-emerald-100 hover:bg-emerald-200 text-emerald-900 text-[10px] font-bold cursor-pointer">🌱 Abrió</button>' +
              '<button type="button" onclick="ElementalesNotifications.fillQuickAlert(\'Últimas horas para pedir\', \'La compra cierra hoy lunes a las 15:00 hs. ¡Sumate así bajamos la nafta!\', \'⏰\')" class="px-2 py-0.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-[10px] font-bold cursor-pointer">⏰ Cierre</button>' +
              '<button type="button" onclick="ElementalesNotifications.fillQuickAlert(\'¡Ya llegaron los alimentos!\', \'Tu pedido ya está listo para retirar en el Nodo.\', \'🚚\')" class="px-2 py-0.5 rounded-lg bg-blue-100 hover:bg-blue-200 text-blue-900 text-[10px] font-bold cursor-pointer">🚚 Retiro</button>' +
            '</div>' +
            '<input id="el-notif-alert-title" type="text" placeholder="Título del aviso (ej. ¡Abrió la compra!)" class="w-full px-3 py-1.5 rounded-xl bg-white border border-stone-300 text-xs font-bold outline-none focus:border-emerald-500" />' +
            '<textarea id="el-notif-alert-body" rows="2" placeholder="Mensaje breve para lxs vecinxs..." class="w-full px-3 py-1.5 rounded-xl bg-white border border-stone-300 text-xs outline-none focus:border-emerald-500 resize-none"></textarea>' +
            '<button id="el-notif-alert-send-btn" type="button" onclick="ElementalesNotifications.submitAlert()" class="w-full py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs cursor-pointer transition-all">📣 Enviar a la App de Pedidos</button>' +
          '</div>' +
        '</details>';
    }

    var listHtml = '';
    if (state.items.length === 0) {
      listHtml =
        '<div class="py-10 px-6 text-center text-stone-400 text-xs">' +
          '<span class="text-2xl block mb-1.5">🔔</span>' +
          '<p class="font-bold text-stone-500">Sin novedades por ahora</p>' +
          '<p class="text-[11px] mt-0.5">' + (cfg.mode === 'gestion' ? 'Apenas ingrese un pedido nuevo va a aparecer acá con contador.' : 'Acá vas a ver avisos de apertura, cierre y el estado de tu pedido.') + '</p>' +
        '</div>';
    } else {
      listHtml = state.items.map(function (it) {
        var unreadCls = it.read ? 'bg-white hover:bg-stone-50' : 'bg-emerald-50/60 hover:bg-emerald-50';
        var idJs = it.id.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        return (
          '<button type="button" onclick="ElementalesNotifications.markOneRead(\'' + idJs + '\')" class="w-full text-left px-4 py-3 border-b border-stone-100 last:border-b-0 flex items-start gap-2.5 transition-colors cursor-pointer ' + unreadCls + '">' +
            '<span class="text-lg shrink-0 mt-0.5">' + escHtml(it.icon) + '</span>' +
            '<div class="flex-1 min-w-0">' +
              '<div class="flex items-center justify-between gap-2">' +
                '<span class="font-black text-xs text-stone-900 truncate">' + escHtml(it.title) + '</span>' +
                (!it.read ? '<span class="w-2 h-2 rounded-full bg-rose-500 shrink-0"></span>' : '') +
              '</div>' +
              (it.body ? '<p class="text-[11px] text-stone-600 mt-0.5 leading-snug">' + escHtml(it.body) + '</p>' : '') +
              '<span class="block text-[10px] font-mono text-stone-400 mt-1">' + escHtml(formatRelTime(it.ts)) + '</span>' +
            '</div>' +
          '</button>'
        );
      }).join('');
    }

    pop.innerHTML =
      '<div class="px-4 py-3 text-white flex items-center justify-between gap-2 shrink-0" style="background:' + cfg.accentBg + ';">' +
        '<div class="flex items-center gap-2">' +
          '<span class="text-base">🔔</span>' +
          '<div>' +
            '<h4 class="font-black text-xs sm:text-sm leading-tight">' + escHtml(cfg.titleLabel) + '</h4>' +
            '<span class="text-[10px] opacity-80 font-mono">' + (unread > 0 ? (unread + ' sin leer') : 'Todo al día') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="flex items-center gap-1.5">' +
          '<button type="button" onclick="ElementalesNotifications.toggleSound()" class="px-2 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold cursor-pointer" title="Activar o silenciar sonido">' + (state.soundEnabled ? '🔊' : '🔇') + '</button>' +
          '<button type="button" onclick="ElementalesNotifications.close()" class="px-2 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-black cursor-pointer">✕</button>' +
        '</div>' +
      '</div>' +
      permBannerHtml +
      adminBroadcastHtml +
      '<div class="flex-1 overflow-y-auto" style="max-height:310px;">' + listHtml + '</div>' +
      '<div class="px-4 py-2.5 bg-stone-50 border-t border-stone-200 flex items-center justify-between text-[11px] shrink-0">' +
        '<button type="button" onclick="ElementalesNotifications.markAllRead()" class="font-bold text-emerald-700 hover:underline cursor-pointer">✓ Marcar todo leído</button>' +
        '<button type="button" onclick="ElementalesNotifications.clearRead()" class="font-semibold text-stone-500 hover:text-stone-800 cursor-pointer">Limpiar leídas</button>' +
      '</div>';
  }

  function init(options) {
    if (state.initialized) return;
    options = options || {};
    var isGestion = options.mode === 'gestion' || (window.location.pathname || '').toLowerCase().indexOf('gestionelemental') !== -1;

    cfg.mode = isGestion ? 'gestion' : 'pedidos';
    cfg.storagePrefix = isGestion ? 'el_notif_gestion_v1' : 'el_notif_pedidos_v1';
    cfg.icon = isGestion ? '/public/assets/icons/icon-gestion-192.png' : '/public/assets/icons/icon-192.png';
    cfg.targetUrl = isGestion ? '/gestionelemental/' : '/comprasemanal/';
    cfg.accentBg = isGestion ? '#1c3124' : '#586b35';
    cfg.titleLabel = isGestion ? 'Alertas · Gestión Elemental' : 'Avisos · Compra Semanal';

    state.items = loadJson(key('items'), []);
    if (!Array.isArray(state.items)) state.items = [];
    state.soundEnabled = loadJson(key('sound'), true) !== false;
    state.myOrderStatuses = loadJson(key('my_statuses'), {});
    state.initialized = true;

    // Cerrar popover si se hace clic afuera
    document.addEventListener('click', function (e) {
      if (!state.popoverOpen) return;
      var pop = document.getElementById('el-notif-popover');
      var bell = document.getElementById('el-notif-bell-btn');
      if (pop && pop.contains(e.target)) return;
      if (bell && bell.contains(e.target)) return;
      closePopover();
    });

    // Escuchar clics desde notificaciones del Service Worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function (ev) {
        if (ev.data && ev.data.type === 'ELEMENTALES_NOTIF_CLICKED') {
          if (cfg.mode === 'gestion' && typeof root.navigateToPanel === 'function') {
            root.navigateToPanel('semanal');
            if (typeof root.switchAdminTab === 'function') root.switchAdminTab('pedidos');
          }
        }
      });
    }

    syncBadgesAndCounters();

    if (cfg.mode === 'pedidos') {
      // Conectar listeners de anuncios comunitarios y pedidos propios apenas Firebase esté listo
      setTimeout(function () {
        attachCommunityAnnouncementsListener();
        attachMyOrderListeners();
      }, 1200);
    }
  }

  root.ElementalesNotifications = {
    init: init,
    toggle: togglePopover,
    open: openPopover,
    close: closePopover,
    requestPermission: requestNotificationPermission,
    sendTest: sendTestNotification,
    markAllRead: markAllRead,
    markOneRead: markOneRead,
    clearRead: clearReadNotifications,
    toggleSound: toggleSound,
    onOrdersUpdated: onOrdersUpdated,
    registerMyOrder: registerMyOrder,
    publishAlert: publishCommunityAlert,
    fillQuickAlert: fillQuickAlert,
    submitAlert: submitCommunityAlertForm,
    getUnreadCount: getUnreadCount
  };
})(typeof window !== 'undefined' ? window : globalThis);
