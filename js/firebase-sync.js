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
    // 3.C SINCRONIZACIÓN DE CATÁLOGO DESDE GOOGLE SHEETS (STOCK LOCAL -> WEB)
    // -----------------------------------------------------------------------
    normalizeSheetCategory(rawCat) {
      const c = String(rawCat || '').trim();
      const map = {
        'almacen': 'Almacén',
        'verduleria': 'Verdulería',
        'lacteos': 'Lácteos',
        'artesanias': 'Artesanías',
        'libreria': 'Librería',
        'salud': 'Salud',
        'bebidas': 'Bebidas',
        'plantas': 'Plantas',
        'inciensos': 'Inciensos',
        'juguetes': 'Juguetes'
      };
      const key = c.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return map[key] || c || 'Almacén';
    },

    slugifySheetProductId(name) {
      const slug = String(name || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      return 'stock-local-' + (slug || ('item-' + Date.now().toString(36)));
    },

    getCategoryDefaultEmoji(catName) {
      const key = String(catName || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (key.includes('verdul')) return '🥬';
      if (key.includes('lact')) return '🧀';
      if (key.includes('bebid')) return '🧃';
      if (key.includes('salud')) return '🌿';
      if (key.includes('artes')) return '🏺';
      if (key.includes('plant')) return '🪴';
      if (key.includes('incien')) return '🕯️';
      if (key.includes('juguet')) return '🧸';
      if (key.includes('librer')) return '📚';
      return '🌾';
    },

    parseSheetNumber(val) {
      if (val === null || val === undefined || val === '') return 0;
      if (typeof val === 'number') return isNaN(val) ? 0 : val;
      const cleaned = String(val).replace(/\$/g, '').replace(/\s/g, '').replace(/\./g, '').replace(/,/g, '.').replace(/%/g, '');
      const n = parseFloat(cleaned);
      return isNaN(n) ? 0 : n;
    },

    fetchStockLocalFromGoogleSheet(spreadsheetId) {
      const sheetId = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      return new Promise((resolve, reject) => {
        if (typeof document === 'undefined') {
          return reject(new Error('Solo disponible en el navegador.'));
        }
        const cbName = '__elGvizStockCb_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
        const script = document.createElement('script');
        let settled = false;

        const cleanup = () => {
          try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
          if (script.parentNode) script.parentNode.removeChild(script);
        };

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Tiempo de espera agotado al leer STOCK LOCAL desde Google Sheets.'));
        }, 18000);

        window[cbName] = (response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          try {
            if (!response || response.status === 'error' || !response.table || !Array.isArray(response.table.rows)) {
              const errMsg = (response && response.errors && response.errors[0] && response.errors[0].detailed_message) || 'Respuesta inválida de Google Sheets';
              return reject(new Error(errMsg));
            }
            const parsed = [];
            response.table.rows.forEach((row, idx) => {
              const cells = (row && Array.isArray(row.c)) ? row.c : [];
              const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
              const name = String(val(5) || '').trim();
              if (!name || name.toLowerCase() === 'producto') return;

              const category = this.normalizeSheetCategory(val(0));
              const subcat = String(val(1) || '').trim();
              const producer = String(val(2) || '').trim() || 'Productor Local';
              const provider = String(val(3) || '').trim() || producer;
              const certificacion = String(val(4) || '').trim();
              const stock = this.parseSheetNumber(val(6));
              const costBase = this.parseSheetNumber(val(7));
              const laborRaw = this.parseSheetNumber(val(8));
              const laborPct = laborRaw > 5 ? (laborRaw / 100) : laborRaw;
              const precioCompraCom = this.parseSheetNumber(val(9));
              const costoLabor = this.parseSheetNumber(val(10));
              let precioFinal = this.parseSheetNumber(val(11));
              if (!precioFinal && costBase > 0) {
                precioFinal = Math.round(costBase * (1 + (laborPct || 0.6)));
              }
              const estadoRaw = String(val(12) || 'Activo').trim();
              const estadoLower = estadoRaw.toLowerCase();
              const isPaused = estadoLower.includes('paus') || estadoLower.includes('inact') || estadoLower === 'no' || estadoLower.includes('ocult') || estadoLower.includes('baja');
              const ultimaActualizacion = String(val(13) || '').trim();

              parsed.push({
                id: this.slugifySheetProductId(name),
                sheetRow: idx + 2,
                name,
                cleanName: name,
                category,
                categoryName: category,
                subcat,
                producer,
                provider,
                certificacion,
                stock,
                costVRDE: Math.round(costBase),
                laborPct,
                precioCompraCom: Math.round(precioCompraCom),
                costoLabor: Math.round(costoLabor),
                price: Math.round(precioFinal),
                priceRetail: Math.round(precioFinal),
                priceSocio: Math.round(precioFinal),
                estadoSheet: isPaused ? 'Pausado' : 'Activo',
                enabled: !isPaused,
                ultimaActualizacion
              });
            });
            resolve(parsed);
          } catch (parseErr) {
            reject(parseErr);
          }
        };

        const query = encodeURIComponent('select A,B,C,D,E,F,G,H,I,J,K,L,N,O');
        const tqx = encodeURIComponent(`responseHandler:${cbName}`);
        script.src = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?sheet=STOCK%20LOCAL&tq=${query}&tqx=${tqx}&_ts=${Date.now()}`;
        script.onerror = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          reject(new Error('No se pudo conectar con Google Sheets. Verificá que la hoja esté compartida con lectura por enlace.'));
        };
        document.head.appendChild(script);
      });
    },

    mergeSheetProductsIntoCatalog(sheetProducts, existingCatalog) {
      const baseList = Array.isArray(existingCatalog) ? JSON.parse(JSON.stringify(existingCatalog)) : [];
      const fallbackStockList = (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS)) ? STOCK_LOCAL_PRODUCTS : [];

      const byId = new Map();
      const byName = new Map();
      const normName = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

      baseList.forEach(p => {
        if (!p) return;
        if (p.id) byId.set(String(p.id).trim(), p);
        if (p.name) byName.set(normName(p.name), p);
      });

      const staticById = new Map();
      const staticByName = new Map();
      fallbackStockList.forEach(p => {
        if (!p) return;
        if (p.id) staticById.set(String(p.id).trim(), p);
        if (p.name) staticByName.set(normName(p.name), p);
      });

      const seenSheetIds = new Set();
      let addedCount = 0;
      let updatedCount = 0;
      let priceChangedCount = 0;
      let pausedCount = 0;

      sheetProducts.forEach(sp => {
        const match = byId.get(sp.id) || byName.get(normName(sp.name));
        const staticMatch = staticById.get(sp.id) || staticByName.get(normName(sp.name));
        const catId = sp.category.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const isVerduleria = catId.includes('verdul');

        if (match) {
          seenSheetIds.add(String(match.id));
          const oldPrice = Number((match.prices && match.prices.minorista) || match.priceRetail || match.price || 0);
          if (oldPrice !== sp.price) priceChangedCount++;
          if (!sp.enabled) pausedCount++;

          match.name = sp.name;
          match.cleanName = sp.cleanName;
          match.category = sp.category;
          match.categoryName = sp.category;
          match.categoryId = catId;
          match.subcat = sp.subcat || match.subcat || '';
          match.producer = sp.producer;
          match.provider = sp.provider;
          match.certificacion = sp.certificacion || match.certificacion || '';
          match.subtitle = (sp.producer ? sp.producer + ' · ' : '') + (sp.subcat || sp.category);
          match.stock = sp.stock;
          match.stockNodo = sp.stock;
          match.costVRDE = sp.costVRDE;
          match.laborPct = sp.laborPct;
          match.price = sp.price;
          match.priceRetail = sp.price;
          match.priceSocio = sp.price;
          match.memberPrice = sp.price;
          match.precioLocal = sp.price;
          match.precioSemanal = sp.price;
          match.prices = {
            minorista: sp.price,
            mayorista: sp.price,
            distribuidor: sp.costVRDE || Math.round(sp.price * 0.8)
          };
          match.estadoSheet = sp.estadoSheet;
          match.enabled = sp.enabled;
          match.sheetRow = sp.sheetRow;
          match.syncSource = 'google_sheet_stock_local';
          match.updatedAt = Date.now();
          if ((!match.img || match.img.includes('unsplash')) && staticMatch && staticMatch.img) {
            match.img = staticMatch.img;
          }
          updatedCount++;
        } else {
          const defaultStores = (staticMatch && Array.isArray(staticMatch.stores) && staticMatch.stores.length > 0)
            ? [...staticMatch.stores]
            : (isVerduleria ? ['semanal', 'nodo'] : ['nodo']);
          const newItem = {
            id: (staticMatch && staticMatch.id) ? staticMatch.id : sp.id,
            name: sp.name,
            cleanName: sp.cleanName,
            subtitle: (sp.producer ? sp.producer + ' · ' : '') + (sp.subcat || sp.category),
            categoryId: catId,
            categoryName: sp.category,
            category: sp.category,
            subcat: sp.subcat || '',
            provider: sp.provider,
            producer: sp.producer,
            certificacion: sp.certificacion || '',
            location: 'Stock Local · Google Sheets',
            practice: sp.certificacion || 'Agroecológico / Natural',
            story: 'Producto sincronizado en vivo desde Google Sheets (STOCK LOCAL).',
            unit: (staticMatch && staticMatch.unit) || 'Unidad',
            unitLabel: (staticMatch && staticMatch.unit) || 'Unidad',
            emoji: (staticMatch && staticMatch.emoji) || this.getCategoryDefaultEmoji(sp.category),
            img: (staticMatch && staticMatch.img) || 'public/assets/brand/comunidad_emblem_clean.png',
            prices: {
              minorista: sp.price,
              mayorista: sp.price,
              distribuidor: sp.costVRDE || Math.round(sp.price * 0.8)
            },
            price: sp.price,
            priceRetail: sp.price,
            priceSocio: sp.price,
            memberPrice: sp.price,
            precioLocal: sp.price,
            precioSemanal: sp.price,
            costVRDE: sp.costVRDE,
            laborPct: sp.laborPct,
            stock: sp.stock,
            stockNodo: sp.stock,
            stores: defaultStores,
            inSemanal: defaultStores.includes('semanal'),
            inMensual: defaultStores.includes('mensual'),
            inNodo: defaultStores.includes('nodo'),
            mostrarEn: defaultStores.includes('semanal') ? 'Semanal / Local' : 'Local',
            tipoCompra: defaultStores.includes('semanal') ? 'Semanal' : 'Local',
            esCajon: false,
            estadoSheet: sp.estadoSheet,
            enabled: sp.enabled,
            sheetRow: sp.sheetRow,
            syncSource: 'google_sheet_stock_local',
            updatedAt: Date.now()
          };
          baseList.push(newItem);
          byId.set(String(newItem.id), newItem);
          byName.set(normName(newItem.name), newItem);
          seenSheetIds.add(String(newItem.id));
          if (!sp.enabled) pausedCount++;
          addedCount++;
        }
      });

      // Si un producto originario de stock-local fue quitado del Google Sheet, pausarlo sin borrar historial
      baseList.forEach(p => {
        if (!p || !p.id) return;
        const idStr = String(p.id);
        if ((idStr.startsWith('stock-local-') || p.syncSource === 'google_sheet_stock_local') && !seenSheetIds.has(idStr)) {
          if (p.enabled !== false) {
            p.enabled = false;
            p.estadoSheet = 'Pausado';
            p.updatedAt = Date.now();
            pausedCount++;
          }
        }
      });

      return {
        catalog: baseList,
        totalSheet: sheetProducts.length,
        addedCount,
        updatedCount,
        priceChangedCount,
        pausedCount
      };
    },

    applyCloudProductsToStockLocal(cloudProducts) {
      if (!Array.isArray(cloudProducts) || cloudProducts.length === 0) return false;
      try {
        if (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS)) {
          const normalized = cloudProducts.map(p => {
            const minPrice = Number((p.prices && p.prices.minorista) || p.priceRetail || p.price || 0);
            const mayPrice = Number((p.prices && p.prices.mayorista) || p.priceSocio || minPrice);
            return {
              ...p,
              category: p.categoryName || p.category || 'Almacén',
              price: minPrice,
              priceRetail: minPrice,
              priceSocio: mayPrice,
              precioLocal: minPrice,
              precioSemanal: mayPrice,
              stock: p.stockNodo !== undefined ? p.stockNodo : (p.stock !== undefined ? p.stock : 0)
            };
          });
          STOCK_LOCAL_PRODUCTS.splice(0, STOCK_LOCAL_PRODUCTS.length, ...normalized);
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('elementales_master_catalog_v2', JSON.stringify(cloudProducts));
          localStorage.setItem('elementales_products_v1', JSON.stringify(cloudProducts));
        }
        if (typeof window !== 'undefined' && window.dispatchEvent) {
          window.dispatchEvent(new CustomEvent('elementales:catalogSynced', { detail: { count: cloudProducts.length } }));
        }
        return true;
      } catch (e) {
        console.warn('[Firebase] Error aplicando catálogo en vivo a STOCK_LOCAL_PRODUCTS:', e);
        return false;
      }
    },

    async syncCatalogFromGoogleSheet(existingCatalog, options = {}) {
      try {
        const sheetProducts = await this.fetchStockLocalFromGoogleSheet(options.spreadsheetId);
        const merged = this.mergeSheetProductsIntoCatalog(sheetProducts, existingCatalog);

        // Respaldar todo el catálogo actualizado en Firebase Firestore (impacta todas las tiendas en vivo)
        let cloudSaved = false;
        if (options.saveToFirebase !== false && this.init()) {
          const saveRes = await this.saveEntireCatalog(merged.catalog);
          cloudSaved = !!(saveRes && saveRes.success);
        }

        // Actualizar memoria local y localStorage
        this.applyCloudProductsToStockLocal(merged.catalog);
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('elementales_sheets_catalog_last_sync', JSON.stringify({
              timestamp: Date.now(),
              totalSheet: merged.totalSheet,
              addedCount: merged.addedCount,
              updatedCount: merged.updatedCount,
              priceChangedCount: merged.priceChangedCount,
              pausedCount: merged.pausedCount
            }));
          }
        } catch (e) {}

        return {
          success: true,
          cloudSaved,
          ...merged
        };
      } catch (err) {
        console.error('[GoogleSheets] Error sincronizando catálogo STOCK LOCAL:', err);
        return { success: false, error: err.message || String(err) };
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

    async syncAdminUserToSheetsWebhook(account) {
      if (!account || !account.username) return false;
      let webhookUrl = this.sheetsWebhookUrl;
      if (!webhookUrl && typeof localStorage !== 'undefined') {
        try { webhookUrl = (localStorage.getItem('elementales_sheets_webhook_url') || '').trim(); } catch (e) {}
      }
      if (!webhookUrl && !this._sheetsConfigLoaded) {
        const cfg = await this.loadSheetsWebhookConfig();
        webhookUrl = cfg.webhookUrl;
      }
      if (!webhookUrl || !webhookUrl.startsWith('http')) return false;

      try {
        const safeUser = this.cleanData({
          username: account.username,
          displayName: account.displayName || account.username,
          phone: account.phone || '',
          email: account.email || '',
          role: account.role || 'admin',
          panels: Array.isArray(account.panels) ? account.panels : ['semanal', 'mensual', 'nodo'],
          active: account.active !== false,
          createdAt: account.createdAt || new Date().toISOString(),
          createdBy: account.createdBy || account.username,
          source: account.source || 'Panel de Gestión',
          notes: account.notes || ''
        });
        await fetch(webhookUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'upsert_admin_user', user: safeUser })
        });
        console.log(`[GoogleSheets] ✓ Usuario de gestión @${safeUser.username} enviado a solapa USUARIOS GESTION`);
        return true;
      } catch (err) {
        console.warn('[GoogleSheets] Error enviando usuario de gestión al Webhook:', err);
        return false;
      }
    },

    async syncAllAdminUsersToSheetsWebhook(accounts) {
      if (!Array.isArray(accounts) || accounts.length === 0) {
        return { success: false, count: 0, error: 'No hay usuarios de gestión para enviar.' };
      }
      let webhookUrl = this.sheetsWebhookUrl;
      if (!webhookUrl && typeof localStorage !== 'undefined') {
        try { webhookUrl = (localStorage.getItem('elementales_sheets_webhook_url') || '').trim(); } catch (e) {}
      }
      if (!webhookUrl) {
        const cfg = await this.loadSheetsWebhookConfig();
        webhookUrl = cfg.webhookUrl;
      }
      if (!webhookUrl || !webhookUrl.startsWith('http')) {
        return { success: false, count: 0, error: 'Primero guardá la URL del Webhook de Apps Script.' };
      }
      try {
        const cleanUsers = accounts.map(a => this.cleanData({
          username: a.username,
          displayName: a.displayName || a.username,
          phone: a.phone || '',
          email: a.email || '',
          role: a.role || 'admin',
          panels: Array.isArray(a.panels) ? a.panels : ['semanal', 'mensual', 'nodo'],
          active: a.active !== false,
          createdAt: a.createdAt || new Date().toISOString(),
          createdBy: a.createdBy || a.username,
          source: a.source || 'Panel de Gestión',
          notes: a.notes || ''
        }));
        await fetch(webhookUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'sync_all_admins', users: cleanUsers })
        });
        console.log(`[GoogleSheets] ✓ Volcado masivo de ${cleanUsers.length} usuarios enviado a solapa USUARIOS GESTION`);
        return { success: true, count: cleanUsers.length };
      } catch (err) {
        console.warn('[GoogleSheets] Error enviando usuarios de gestión:', err);
        return { success: false, count: 0, error: err.message || String(err) };
      }
    },

    async saveAdminAccount(account, options = {}) {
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
        if (!options.skipSheetsSync) {
          this.syncAdminUserToSheetsWebhook(payload);
        }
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
