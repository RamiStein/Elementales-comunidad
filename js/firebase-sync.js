// =========================================================================
// ELEMENTALES COMUNIDAD - CLIENTE Y SINCRONIZADOR DE FIREBASE FIRESTORE
// =========================================================================
// Sincronización bidireccional y en tiempo real para compras comunitarias,
// pedidos de aceite de oliva, frutillas y compras lunares.

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ElementalesFirebase = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {

  const COLLECTION_NAME = 'pedidos';
  const SHEETS_CONFIG_COLLECTION = 'config';
  const SHEETS_CONFIG_DOC = 'google_sheets';
  const DEFAULT_SPREADSHEET_ID = '1DgNJUNT3HiWlExjDQiVtIMVhQgp4GdWIvFi3qZrTFi8';
  const DEFAULT_SHEETS_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbzDpQ5gMUa_n36gsTSxY9UUaNw63tUHxWCNsCHohakbeneQIaR8qRSUJgbf8wEJxvo/exec';

  const ElementalesFirebase = {
    isReady: false,
    isOnline: false,
    db: null,
    app: null,
    activeUnsubscribe: null,
    statusText: 'Iniciando conexión con Firebase...',
    sheetsWebhookUrl: DEFAULT_SHEETS_WEBHOOK_URL,
    spreadsheetId: DEFAULT_SPREADSHEET_ID,
    _sheetsConfigLoaded: false,
    _lastSheetSyncByOrderId: {},

    // -----------------------------------------------------------------------
    // 1. INICIALIZACIÓN DE FIREBASE & FIRESTORE
    // -----------------------------------------------------------------------
    init() {
      if (this.isReady && this.db) return true;

      const config = (typeof window !== 'undefined' && window.ELEMENTALES_FIREBASE_CONFIG)
        ? window.ELEMENTALES_FIREBASE_CONFIG
        : (typeof firebaseConfig !== 'undefined' ? firebaseConfig : null);

      if (!config) {
        console.warn('[Firebase] No se encontró la configuración ELEMENTALES_FIREBASE_CONFIG');
        this.statusText = 'Falta configuración de Firebase';
        return false;
      }

      if (typeof firebase === 'undefined') {
        console.warn('[Firebase] El SDK de Firebase no está cargado aún en el navegador.');
        this.statusText = 'Cargando SDK de Firebase...';
        return false;
      }

      try {
        if (!firebase.apps || firebase.apps.length === 0) {
          this.app = firebase.initializeApp(config);
        } else {
          this.app = firebase.app();
        }

        this.db = firebase.firestore();

        // Configuración de persistencia offline en caché local
        if (typeof this.db.enablePersistence === 'function') {
          this.db.enablePersistence({ synchronizeTabs: true }).catch(err => {
            if (err.code === 'failed-precondition') {
              console.warn('[Firebase] Persistencia offline habilitada solo en una pestaña activa.');
            } else if (err.code === 'unimplemented') {
              console.warn('[Firebase] El navegador actual no soporta persistencia offline.');
            }
          });
        }

        this.isReady = true;
        this.isOnline = true;
        this.statusText = 'Conectado a Firebase Firestore en tiempo real';
        console.log('[Firebase] Cloud Firestore conectado con éxito. Colección principal:', COLLECTION_NAME);

        // Cargar caché local y configuración global del Webhook de Google Sheets
        try {
          if (typeof localStorage !== 'undefined') {
            const cachedUrl = localStorage.getItem('elementales_sheets_webhook_url');
            if (cachedUrl) this.sheetsWebhookUrl = cachedUrl.trim();
          }
        } catch (eCache) {}
        this.loadSheetsWebhookConfig().catch(() => {});

        this.emitStatusChange('ready');
        return true;
      } catch (err) {
        console.error('[Firebase] Error inicializando Firebase:', err);
        this.statusText = 'Error conectando a Firebase: ' + (err.message || err);
        this.emitStatusChange('error', err);
        return false;
      }
    },

    // -----------------------------------------------------------------------
    // 2. LIMPIEZA DE DATOS (Elimina undefined para Firestore)
    // -----------------------------------------------------------------------
    cleanData(obj) {
      if (obj === null || obj === undefined) return null;
      if (typeof obj !== 'object') return obj;

      if (Array.isArray(obj)) {
        return obj.map(item => this.cleanData(item)).filter(item => item !== undefined);
      }

      const cleanObj = {};
      Object.keys(obj).forEach(key => {
        const val = obj[key];
        if (val !== undefined && typeof val !== 'function') {
          cleanObj[key] = this.cleanData(val);
        }
      });
      return cleanObj;
    },

    normalizeDocId(order) {
      let rawId = (order && (order.id || order.number)) || ('PED-' + Date.now());
      let cleanId = String(rawId).replace(/[\/\s#?]+/g, '-').trim();
      if (!cleanId) cleanId = 'ORD-' + Date.now();
      return cleanId;
    },

    // -----------------------------------------------------------------------
    // 3. GUARDAR O ACTUALIZAR PEDIDO EN FIRESTORE (+ GOOGLE SHEETS WEBHOOK)
    // -----------------------------------------------------------------------
    async saveOrder(order, options = {}) {
      if (!order) return { success: false, error: 'Pedido vacío' };

      if (!this.init()) {
        console.warn('[Firebase] No se pudo guardar en Firestore (servicio no listo). Se mantiene copia local.');
        return { success: false, error: 'Firebase no inicializado' };
      }

      try {
        const docId = this.normalizeDocId(order);
        const orderToSave = this.cleanData(order);

        // Enriquecer con metadata de sincronización
        orderToSave.id = orderToSave.id || docId;
        orderToSave.updatedAt = Date.now();
        orderToSave.syncSource = 'elementales-web';
        if (!orderToSave.timestamp) orderToSave.timestamp = Date.now();

        await this.db.collection(COLLECTION_NAME).doc(docId).set(orderToSave, { merge: true });
        console.log(`[Firebase] ✓ Pedido #${docId} guardado/actualizado con éxito en Firestore`);

        // Enviar automáticamente al Google Sheet (solapa PEDIDOS) si hay Webhook configurado
        if (!options.skipSheetsSync) {
          this.syncOrderToSheetsWebhook(orderToSave).catch(() => {});
        }

        this.emitOrderEvent('order_saved', orderToSave);
        return { success: true, id: docId, order: orderToSave };
      } catch (err) {
        console.error('[Firebase] Error guardando pedido en Firestore:', err);
        return { success: false, error: err.message || err };
      }
    },

    // -----------------------------------------------------------------------
    // 3.B SINCRONIZACIÓN GLOBAL CON GOOGLE SHEETS (SOLAPA PEDIDOS)
    // -----------------------------------------------------------------------
    async saveSheetsWebhookConfig(webhookUrl, spreadsheetId) {
      const cleanUrl = String(webhookUrl || '').trim();
      const cleanSheetId = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      this.sheetsWebhookUrl = cleanUrl;
      this.spreadsheetId = cleanSheetId;
      this._sheetsConfigLoaded = true;

      try {
        if (typeof localStorage !== 'undefined') {
          if (cleanUrl) localStorage.setItem('elementales_sheets_webhook_url', cleanUrl);
          else localStorage.removeItem('elementales_sheets_webhook_url');
        }
      } catch (e) {}

      if (!this.init()) return { success: false, error: 'Firebase no inicializado' };
      try {
        await this.db.collection(SHEETS_CONFIG_COLLECTION).doc(SHEETS_CONFIG_DOC).set({
          webhookUrl: cleanUrl,
          spreadsheetId: cleanSheetId,
          updatedAt: Date.now()
        }, { merge: true });
        console.log('[Firebase] ✓ Configuración de Google Sheets guardada en la nube');
        return { success: true, webhookUrl: cleanUrl, spreadsheetId: cleanSheetId };
      } catch (err) {
        console.warn('[Firebase] Error guardando configuración de Google Sheets:', err);
        return { success: false, error: err.message || err };
      }
    },

    async loadSheetsWebhookConfig() {
      if (!this.init()) return { webhookUrl: this.sheetsWebhookUrl || '', spreadsheetId: this.spreadsheetId };
      try {
        const doc = await this.db.collection(SHEETS_CONFIG_COLLECTION).doc(SHEETS_CONFIG_DOC).get();
        if (doc.exists) {
          const data = doc.data() || {};
          const url = String(data.webhookUrl || DEFAULT_SHEETS_WEBHOOK_URL).trim();
          this.sheetsWebhookUrl = url;
          if (data.spreadsheetId) this.spreadsheetId = String(data.spreadsheetId).trim();
          this._sheetsConfigLoaded = true;
          try {
            if (typeof localStorage !== 'undefined') {
              if (url) localStorage.setItem('elementales_sheets_webhook_url', url);
              else localStorage.removeItem('elementales_sheets_webhook_url');
            }
          } catch (e) {}
          if (typeof window !== 'undefined' && window.dispatchEvent) {
            window.dispatchEvent(new CustomEvent('elementales:sheetsConfigLoaded', {
              detail: { webhookUrl: url, spreadsheetId: this.spreadsheetId }
            }));
          }
          return { webhookUrl: url, spreadsheetId: this.spreadsheetId };
        }
      } catch (err) {
        console.warn('[Firebase] Error cargando configuración de Google Sheets:', err);
      }
      this._sheetsConfigLoaded = true;
      return { webhookUrl: this.sheetsWebhookUrl || '', spreadsheetId: this.spreadsheetId };
    },

    async syncOrderToSheetsWebhook(order) {
      if (!order) return false;
      let webhookUrl = this.sheetsWebhookUrl;
      if (!webhookUrl && typeof localStorage !== 'undefined') {
        try { webhookUrl = (localStorage.getItem('elementales_sheets_webhook_url') || '').trim(); } catch (e) {}
      }
      if (!webhookUrl && !this._sheetsConfigLoaded) {
        const cfg = await this.loadSheetsWebhookConfig();
        webhookUrl = cfg.webhookUrl;
      }
      if (!webhookUrl || !webhookUrl.startsWith('http')) return false;

      // Evitar envíos duplicados si ElementalesDB y ElementalesFirebase se llaman juntos
      const orderKey = String(order.id || order.number || '');
      const now = Date.now();
      if (orderKey && this._lastSheetSyncByOrderId[orderKey] && (now - this._lastSheetSyncByOrderId[orderKey]) < 3000) {
        return true;
      }
      if (orderKey) this._lastSheetSyncByOrderId[orderKey] = now;

      try {
        await fetch(webhookUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(order)
        });
        console.log(`[GoogleSheets] ✓ Pedido #${orderKey || 'nuevo'} enviado a solapa PEDIDOS`);
        return true;
      } catch (err) {
        console.warn('[GoogleSheets] Error enviando pedido al Webhook:', err);
        return false;
      }
    },

    async syncAllOrdersToSheetsWebhook(orders) {
      if (!Array.isArray(orders) || orders.length === 0) return { success: false, count: 0, error: 'No hay pedidos para enviar.' };
      let webhookUrl = this.sheetsWebhookUrl;
      if (!webhookUrl && typeof localStorage !== 'undefined') {
        try { webhookUrl = (localStorage.getItem('elementales_sheets_webhook_url') || '').trim(); } catch (e) {}
      }
      if (!webhookUrl) {
        const cfg = await this.loadSheetsWebhookConfig();
        webhookUrl = cfg.webhookUrl;
      }
      if (!webhookUrl || !webhookUrl.startsWith('http')) {
        return { success: false, count: 0, error: 'Primero guarda la URL del Webhook de Apps Script.' };
      }
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'sync_all', orders: orders.map(o => this.cleanData(o)) })
        });
        console.log(`[GoogleSheets] ✓ Volcado masivo de ${orders.length} pedidos enviado a solapa PEDIDOS`);
        return { success: true, count: orders.length };
      } catch (err) {
        console.warn('[GoogleSheets] Error en envío masivo:', err);
        return { success: false, count: 0, error: err.message || String(err) };
      }
    },

    // -----------------------------------------------------------------------
    // 4. ELIMINAR PEDIDO DE FIRESTORE
    // -----------------------------------------------------------------------
    async deleteOrder(orderId) {
      if (!orderId) return { success: false, error: 'ID de pedido inválido' };

      if (!this.init()) {
        return { success: false, error: 'Firebase no inicializado' };
      }

      try {
        const docId = this.normalizeDocId({ id: orderId });
        await this.db.collection(COLLECTION_NAME).doc(docId).delete();
        console.log(`[Firebase] ✓ Pedido #${docId} eliminado de Firestore`);

        // Si existe variante con o sin prefijo ORD-
        if (docId.startsWith('ORD-')) {
          const alternateId = docId.replace('ORD-', '');
          this.db.collection(COLLECTION_NAME).doc(alternateId).delete().catch(() => {});
        } else {
          const alternateId = 'ORD-' + docId;
          this.db.collection(COLLECTION_NAME).doc(alternateId).delete().catch(() => {});
        }

        this.emitOrderEvent('order_deleted', { id: docId });
        return { success: true, id: docId };
      } catch (err) {
        console.error('[Firebase] Error eliminando pedido en Firestore:', err);
        return { success: false, error: err.message || err };
      }
    },

    // -----------------------------------------------------------------------
    // 5. OBTENER TODOS LOS PEDIDOS (Lectura única)
    // -----------------------------------------------------------------------
    async getAllOrders() {
      if (!this.init()) return [];

      try {
        const snapshot = await this.db.collection(COLLECTION_NAME).get();
        const orders = [];
        snapshot.forEach(doc => {
          orders.push({ id: doc.id, ...doc.data() });
        });

        // Ordenar del más reciente al más antiguo
        orders.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
        return orders;
      } catch (err) {
        console.error('[Firebase] Error obteniendo pedidos de Firestore:', err);
        return [];
      }
    },

    // -----------------------------------------------------------------------
    // 6. ESCUCHAR PEDIDOS EN TIEMPO REAL (onSnapshot)
    // -----------------------------------------------------------------------
    listenToOrders(onUpdateCallback, onErrorCallback) {
      if (!this.init()) {
        // Reintentar cuando el DOM esté listo o se carguen los scripts
        setTimeout(() => this.listenToOrders(onUpdateCallback, onErrorCallback), 800);
        return null;
      }

      if (this.activeUnsubscribe) {
        try { this.activeUnsubscribe(); } catch (e) {}
      }

      console.log('[Firebase] 🎧 Activando escucha en tiempo real de pedidos...');

      try {
        this.activeUnsubscribe = this.db.collection(COLLECTION_NAME)
          .onSnapshot(
            snapshot => {
              const orders = [];
              snapshot.forEach(doc => {
                orders.push({ id: doc.id, ...doc.data() });
              });

              orders.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
              this.isOnline = true;
              this.statusText = `Conectado · ${orders.length} pedidos en la nube`;

              if (typeof onUpdateCallback === 'function') {
                onUpdateCallback(orders);
              }
              this.emitStatusChange('snapshot', { count: orders.length });
            },
            err => {
              console.error('[Firebase] Error en escucha en tiempo real:', err);
              this.isOnline = false;
              this.statusText = 'Error de conexión: ' + (err.message || err);
              if (typeof onErrorCallback === 'function') {
                onErrorCallback(err);
              }
              this.emitStatusChange('error', err);
            }
          );

        return this.activeUnsubscribe;
      } catch (err) {
        console.error('[Firebase] Excepción al suscribir onSnapshot:', err);
        return null;
      }
    },

    // -----------------------------------------------------------------------
    // 7. SUBIR PEDIDOS LOCALES A FIREBASE (Migración inicial transparente)
    // -----------------------------------------------------------------------
    async syncLocalOrdersToFirebase(localOrders) {
      if (!Array.isArray(localOrders) || localOrders.length === 0) return { uploaded: 0 };
      if (!this.init()) return { uploaded: 0, error: 'Firebase no listo' };

      let uploaded = 0;
      for (const order of localOrders) {
        if (!order || (!order.clientName && !order.items)) continue;
        const res = await this.saveOrder(order, { skipSheetsSync: true });
        if (res && res.success) uploaded++;
      }
      console.log(`[Firebase] Sincronización completada: ${uploaded} pedidos respaldados en la nube.`);
      return { uploaded };
    },

    // -----------------------------------------------------------------------
    // 8. GESTIÓN DEL CATÁLOGO UNIFICADO DE PRODUCTOS (FIRESTORE)
    // -----------------------------------------------------------------------
    async saveProduct(product) {
      if (!product || !product.id) return { success: false, error: 'Producto inválido' };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };

      const docId = String(product.id).trim();
      const payload = this.cleanData({
        ...product,
        updatedAt: Date.now()
      });

      try {
        await this.db.collection('productos').doc(docId).set(payload, { merge: true });
        console.log(`[Firebase] Producto ${docId} guardado con éxito en la nube.`);
        return { success: true, id: docId };
      } catch (err) {
        console.error(`[Firebase] Error guardando producto ${docId}:`, err);
        return { success: false, error: err.message || err };
      }
    },

    async saveEntireCatalog(products) {
      if (!Array.isArray(products) || products.length === 0) return { success: false };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };

      try {
        // Firestore permite máximo 500 escrituras por batch: dividir en lotes de 400
        const CHUNK_SIZE = 400;
        let savedCount = 0;
        for (let i = 0; i < products.length; i += CHUNK_SIZE) {
          const chunk = products.slice(i, i + CHUNK_SIZE);
          const batch = this.db.batch();
          chunk.forEach(p => {
            if (!p || !p.id) return;
            const docRef = this.db.collection('productos').doc(String(p.id).trim());
            const payload = this.cleanData({
              ...p,
              updatedAt: Date.now()
            });
            batch.set(docRef, payload, { merge: true });
            savedCount++;
          });
          await batch.commit();
        }
        console.log(`[Firebase] Catálogo unificado respaldado en Firestore (${savedCount} productos).`);
        return { success: true, count: savedCount };
      } catch (err) {
        console.error('[Firebase] Error guardando catálogo unificado en Firestore:', err);
        return { success: false, error: err.message || err };
      }
    },

    async deleteProduct(productId) {
      if (!productId) return false;
      if (!this.init()) return false;
      try {
        await this.db.collection('productos').doc(String(productId).trim()).delete();
        console.log(`[Firebase] Producto ${productId} eliminado de Firestore.`);
        return true;
      } catch (err) {
        console.error(`[Firebase] Error eliminando producto ${productId}:`, err);
        return false;
      }
    },

    sanitizeProductImage(p) {
      if (!p) return false;
      const FIXED_BY_ID = {
        'lunar-miel-delta-1k': 'public/assets/products/catalog/lunar-miel-delta-panal.webp',
        'vrde-prod-miel-1k': 'public/assets/products/catalog/lunar-miel-delta-panal.webp',
        'lunar-polen-seco-250g': 'public/assets/products/catalog/lunar-polen-seco-natural.webp',
        'prod-huevos-30': 'public/assets/products/catalog/stock-local-huevos-de-campo-ecologicos-maple.webp',
        'lunar-porotos-negros-1k': 'public/assets/products/catalog/stock-local-poroto-negro-agroecologico-x-kg.webp'
      };
      const imgStr = String(p.img || p.image || '');
      const isBroken = imgStr.includes('photo-1587049352846') || imgStr.includes('photo-1516467508483') || imgStr.includes('photo-1551462147');
      if (FIXED_BY_ID[p.id] && (isBroken || imgStr.includes('unsplash.com') || !imgStr)) {
        p.img = FIXED_BY_ID[p.id];
        return true;
      }
      if (isBroken) {
        const lowName = String(p.name || p.cleanName || p.id || '').toLowerCase();
        if (lowName.includes('polen')) p.img = 'public/assets/products/catalog/lunar-polen-seco-natural.webp';
        else if (lowName.includes('miel')) p.img = 'public/assets/products/catalog/lunar-miel-delta-panal.webp';
        else if (lowName.includes('huevo')) p.img = 'public/assets/products/catalog/stock-local-huevos-de-campo-ecologicos-maple.webp';
        else if (lowName.includes('poroto')) p.img = 'public/assets/products/catalog/stock-local-poroto-negro-agroecologico-x-kg.webp';
        else p.img = 'public/assets/brand/comunidad_emblem_clean.png';
        return true;
      }
      return false;
    },

    sanitizeProductTaxonomy(p) {
      if (!p) return false;
      if (typeof VrdeSync !== 'undefined' && typeof VrdeSync.normalizeProductTaxonomy === 'function') {
        return VrdeSync.normalizeProductTaxonomy(p);
      }
      return false;
    },

    async getAllProducts() {
      if (!this.init()) return [];
      try {
        const snap = await this.db.collection('productos').get();
        const prods = [];
        snap.forEach(doc => {
          const prod = { id: doc.id, ...doc.data() };
          const imgFixed = this.sanitizeProductImage(prod);
          const taxFixed = this.sanitizeProductTaxonomy(prod);
          if (imgFixed || taxFixed) {
            this.saveProduct(prod).catch(() => {});
          }
          prods.push(prod);
        });
        return prods;
      } catch (err) {
        console.error('[Firebase] Error obteniendo productos:', err);
        return [];
      }
    },

    listenToProducts(onUpdateCallback, onErrorCallback) {
      if (!this.init()) {
        setTimeout(() => this.listenToProducts(onUpdateCallback, onErrorCallback), 800);
        return null;
      }
      try {
        return this.db.collection('productos').onSnapshot(snap => {
          const prods = [];
          snap.forEach(doc => {
            const prod = { id: doc.id, ...doc.data() };
            const imgFixed = this.sanitizeProductImage(prod);
            const taxFixed = this.sanitizeProductTaxonomy(prod);
            if (imgFixed || taxFixed) {
              this.saveProduct(prod).catch(() => {});
            }
            prods.push(prod);
          });
          if (typeof onUpdateCallback === 'function') {
            onUpdateCallback(prods);
          }
        }, err => {
          console.warn('[Firebase] Error escuchando productos:', err);
          if (typeof onErrorCallback === 'function') onErrorCallback(err);
        });
      } catch (err) {
        console.error('[Firebase] Excepción al suscribir catálogo:', err);
        return null;
      }
    },

    async syncLocalCatalogToFirebase(localProducts) {
      if (!Array.isArray(localProducts) || localProducts.length === 0) return { uploaded: 0 };
      const res = await this.saveEntireCatalog(localProducts);
      return { uploaded: res.success ? localProducts.length : 0 };
    },

    // -----------------------------------------------------------------------
    // 8B. CONFIGURACIÓN DE LOS 5 ELEMENTOS DEL NODO (SÓLIDOS PLATÓNICOS)
    // -----------------------------------------------------------------------
    async saveNodeElementsConfig(nodeId, elementsData) {
      if (!nodeId || !elementsData) return { success: false };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };
      const docId = String(nodeId).trim() || 'nodo-lomaverde';
      try {
        const payload = this.cleanData({ nodeId: docId, elements: elementsData, updatedAt: Date.now() });
        await this.db.collection('elementos_nodo').doc(docId).set(payload, { merge: true });
        return { success: true, id: docId };
      } catch (err) {
        console.error('[Firebase] Error guardando elementos_nodo:', err);
        return { success: false, error: err.message || err };
      }
    },

    async loadNodeElementsConfig(nodeId) {
      if (!this.init()) return null;
      const docId = String(nodeId || 'nodo-lomaverde').trim();
      try {
        const doc = await this.db.collection('elementos_nodo').doc(docId).get();
        if (doc.exists && doc.data() && doc.data().elements) return doc.data().elements;
        return null;
      } catch (err) {
        console.warn('[Firebase] Error leyendo elementos_nodo:', err);
        return null;
      }
    },

        // -----------------------------------------------------------------------
    // 8C. GESTIÓN DE USUARIOS / MIEMBROS ELEMENTALES (CÓDIGOS ÚNICOS EN NUBE)
    // -----------------------------------------------------------------------
    normalizeUserCode(code) {
      return String(code || '').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9._-]/g, '');
    },

    async saveUser(user) {
      if (!user || !user.code) return { success: false, error: 'Código inválido' };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };
      const cleanCode = this.normalizeUserCode(user.code);
      if (!cleanCode) return { success: false, error: 'Código vacío' };
      try {
        const payload = this.cleanData({
          ...user,
          code: cleanCode,
          updatedAt: Date.now()
        });
        await this.db.collection('usuarios').doc(cleanCode).set(payload, { merge: true });
        console.log(`[Firebase] Usuario @${cleanCode} guardado en Firestore.`);
        return { success: true, code: cleanCode };
      } catch (err) {
        console.error(`[Firebase] Error guardando usuario @${cleanCode}:`, err);
        return { success: false, error: err.message || err };
      }
    },

    async getUserByCode(code) {
      const cleanCode = this.normalizeUserCode(code);
      if (!cleanCode) return null;
      if (!this.init()) return null;
      try {
        const doc = await this.db.collection('usuarios').doc(cleanCode).get();
        if (doc.exists) return { code: doc.id, ...doc.data() };
        return null;
      } catch (err) {
        console.warn(`[Firebase] Error consultando usuario @${cleanCode}:`, err);
        return null;
      }
    },

    async getAllUsers() {
      if (!this.init()) return [];
      try {
        const snap = await this.db.collection('usuarios').get();
        const list = [];
        snap.forEach(doc => list.push({ code: doc.id, ...doc.data() }));
        list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        return list;
      } catch (err) {
        console.warn('[Firebase] Error obteniendo usuarios:', err);
        return [];
      }
    },

    listenToUsers(onUpdateCallback, onErrorCallback) {
      if (!this.init()) {
        setTimeout(() => this.listenToUsers(onUpdateCallback, onErrorCallback), 800);
        return null;
      }
      try {
        return this.db.collection('usuarios').onSnapshot(snap => {
          const list = [];
          snap.forEach(doc => list.push({ code: doc.id, ...doc.data() }));
          list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
          if (typeof onUpdateCallback === 'function') onUpdateCallback(list);
        }, err => {
          console.warn('[Firebase] Error escuchando usuarios:', err);
          if (typeof onErrorCallback === 'function') onErrorCallback(err);
        });
      } catch (err) {
        console.error('[Firebase] Excepción al suscribir usuarios:', err);
        return null;
      }
    },

    async deleteUser(code) {
      const cleanCode = this.normalizeUserCode(code);
      if (!cleanCode || !this.init()) return false;
      try {
        await this.db.collection('usuarios').doc(cleanCode).delete();
        return true;
      } catch (err) {
        console.error(`[Firebase] Error eliminando usuario @${cleanCode}:`, err);
        return false;
      }
    },

        // -----------------------------------------------------------------------
    // 8D. GESTIÓN DE ADMINISTRADORES Y ACCESOS DEL PANEL (FIRESTORE)
    // -----------------------------------------------------------------------
    normalizeAdminUsername(username) {
      return String(username || '').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9._-]/g, '');
    },

    async saveAdminAccount(account) {
      if (!account || !account.username) return { success: false, error: 'Usuario inválido' };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };
      const cleanUser = this.normalizeAdminUsername(account.username);
      if (!cleanUser) return { success: false, error: 'Usuario vacío' };
      try {
        const payload = this.cleanData({
          ...account,
          username: cleanUser,
          updatedAt: Date.now()
        });
        await this.db.collection('administradores').doc(cleanUser).set(payload, { merge: true });
        console.log(`[Firebase] Administrador @${cleanUser} guardado en Firestore.`);
        return { success: true, username: cleanUser };
      } catch (err) {
        console.error(`[Firebase] Error guardando administrador @${cleanUser}:`, err);
        return { success: false, error: err.message || err };
      }
    },

    async getAdminAccount(username) {
      const cleanUser = this.normalizeAdminUsername(username);
      if (!cleanUser || !this.init()) return null;
      try {
        const doc = await this.db.collection('administradores').doc(cleanUser).get();
        if (doc.exists) return { username: doc.id, ...doc.data() };
        return null;
      } catch (err) {
        console.warn(`[Firebase] Error leyendo administrador @${cleanUser}:`, err);
        return null;
      }
    },

    async getAllAdminAccounts() {
      if (!this.init()) return [];
      try {
        const snap = await this.db.collection('administradores').get();
        const list = [];
        snap.forEach(doc => list.push({ username: doc.id, ...doc.data() }));
        list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        return list;
      } catch (err) {
        console.warn('[Firebase] Error listando administradores:', err);
        return [];
      }
    },

    listenToAdminAccounts(onUpdateCallback, onErrorCallback) {
      if (!this.init()) {
        setTimeout(() => this.listenToAdminAccounts(onUpdateCallback, onErrorCallback), 800);
        return null;
      }
      try {
        return this.db.collection('administradores').onSnapshot(snap => {
          const list = [];
          snap.forEach(doc => list.push({ username: doc.id, ...doc.data() }));
          list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
          if (typeof onUpdateCallback === 'function') onUpdateCallback(list);
        }, err => {
          console.warn('[Firebase] Error escuchando administradores:', err);
          if (typeof onErrorCallback === 'function') onErrorCallback(err);
        });
      } catch (err) {
        console.error('[Firebase] Excepción al suscribir administradores:', err);
        return null;
      }
    },

    async deleteAdminAccount(username) {
      const cleanUser = this.normalizeAdminUsername(username);
      if (!cleanUser || !this.init()) return false;
      try {
        await this.db.collection('administradores').doc(cleanUser).delete();
        return true;
      } catch (err) {
        console.error(`[Firebase] Error eliminando administrador @${cleanUser}:`, err);
        return false;
      }
    },

        // -----------------------------------------------------------------------
    // 9. EVENTOS INTERNOS DEL NAVEGADOR
    // -----------------------------------------------------------------------
    emitStatusChange(type, detail) {
      if (typeof window === 'undefined' || !window.dispatchEvent) return;
      try {
        window.dispatchEvent(new CustomEvent('elementales:firebaseStatus', {
          detail: { type, isReady: this.isReady, isOnline: this.isOnline, text: this.statusText, data: detail }
        }));
      } catch (e) {}
    },

    emitOrderEvent(type, order) {
      if (typeof window === 'undefined' || !window.dispatchEvent) return;
      try {
        window.dispatchEvent(new CustomEvent('elementales:firebaseOrder', {
          detail: { type, order }
        }));
      } catch (e) {}
    }
  };

  // Auto-inicializar si las librerías de Firebase ya están presentes
  if (typeof window !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => ElementalesFirebase.init());
    } else {
      setTimeout(() => ElementalesFirebase.init(), 100);
    }
  }

  return ElementalesFirebase;
}));
