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
  const LEGACY_SHEETS_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbzDpQ5gMUa_n36gsTSxY9UUaNw63tUHxWCNsCHohakbeneQIaR8qRSUJgbf8wEJxvo/exec';
  const DEFAULT_SHEETS_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbyZeTxQ2gWFUF5nKn2cOB_J_a_CX1PgJeJnXJCqxLVOY5IB6T4aedkBbo2C03xR9j4/exec';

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
            const cachedUrl = (localStorage.getItem('elementales_sheets_webhook_url') || '').trim();
            if (cachedUrl && cachedUrl !== LEGACY_SHEETS_WEBHOOK_URL) {
              this.sheetsWebhookUrl = cachedUrl;
            } else {
              this.sheetsWebhookUrl = DEFAULT_SHEETS_WEBHOOK_URL;
              localStorage.setItem('elementales_sheets_webhook_url', DEFAULT_SHEETS_WEBHOOK_URL);
            }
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

      const docId = this.normalizeDocId(order);
      const orderToSave = this.cleanData(order);
      orderToSave.id = orderToSave.id || docId;
      orderToSave.updatedAt = Date.now();
      orderToSave.syncSource = orderToSave.syncSource || 'elementales-web';
      if (!orderToSave.timestamp) orderToSave.timestamp = Date.now();

      // 1. Disparar envío inmediato a Google Sheets (PEDIDOS + Email automático) en paralelo,
      //    sin quedar bloqueado si Firebase demora o alcanza cuota diaria (HTTP 429).
      let sheetsPromise = Promise.resolve(false);
      if (!options.skipSheetsSync) {
        sheetsPromise = this.syncOrderToSheetsWebhook(orderToSave).catch(() => false);
      }

      if (!this.init()) {
        console.warn('[Firebase] No se pudo guardar en Firestore (servicio no listo). Enviado a Google Sheets y copia local.');
        await Promise.race([sheetsPromise, new Promise(r => setTimeout(r, 2500))]);
        return { success: false, error: 'Firebase no inicializado', id: docId, order: orderToSave };
      }

      try {
        // 2. Guardar en Firestore con timeout de seguridad de 3.5s para nunca colgar el botón de checkout
        const firestoreWrite = this.db.collection(COLLECTION_NAME).doc(docId).set(orderToSave, { merge: true });
        const writeOutcome = await Promise.race([
          firestoreWrite.then(() => 'ok').catch(err => ({ err })),
          new Promise(resolve => setTimeout(() => resolve('timeout'), 3500))
        ]);

        // Dar hasta 1.5s para que termine el POST al Webhook (no-cors)
        await Promise.race([sheetsPromise, new Promise(resolve => setTimeout(resolve, 1500))]);

        if (writeOutcome && writeOutcome.err) {
          console.warn('[Firebase] Error guardando pedido en Firestore (respaldado en Google Sheets):', writeOutcome.err);
          this.emitOrderEvent('order_saved', orderToSave);
          return { success: false, error: writeOutcome.err.message || writeOutcome.err, id: docId, order: orderToSave };
        }
        if (writeOutcome === 'timeout') {
          console.warn(`[Firebase] Firestore demoró >3.5s para #${docId}; continúa en segundo plano y ya se envió a Google Sheets.`);
        } else {
          console.log(`[Firebase] ✓ Pedido #${docId} guardado/actualizado con éxito en Firestore`);
        }

        this.emitOrderEvent('order_saved', orderToSave);
        return { success: true, id: docId, order: orderToSave, timedOut: writeOutcome === 'timeout' };
      } catch (err) {
        console.error('[Firebase] Error guardando pedido en Firestore:', err);
        return { success: false, error: err.message || err, id: docId, order: orderToSave };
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
          const rawUrl = String(data.webhookUrl || '').trim();
          const url = (rawUrl && rawUrl !== LEGACY_SHEETS_WEBHOOK_URL) ? rawUrl : DEFAULT_SHEETS_WEBHOOK_URL;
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

    async checkSheetsWebhookHealth(overrideUrl) {
      const url = String(overrideUrl || this.sheetsWebhookUrl || DEFAULT_SHEETS_WEBHOOK_URL).trim();
      if (!url || !url.startsWith('http')) {
        return { ok: false, reason: 'No hay URL de Webhook configurada.' };
      }
      try {
        const resp = await fetch(url, { method: 'GET', redirect: 'follow' });
        const text = await resp.text();
        let data = null;
        try { data = JSON.parse(text); } catch (e) { data = null; }
        if (resp.ok && data && data.status === 'ok') {
          const sheetsList = Array.isArray(data.sheets) ? data.sheets : [];
          const hasSupplierUpdater = sheetsList.some(s => String(s).toLowerCase().includes('update_supplier_prices') || String(s).toLowerCase().includes('proveedores'));
          return { ok: true, sheets: sheetsList, hasSupplierUpdater, emailEnabled: Boolean(data.emailEnabled) };
        }
        if (/No se encontr[oó] la funci[oó]n|Script function not found/i.test(text)) {
          return {
            ok: false,
            reason: 'El Google Apps Script publicado no tiene las funciones doGet/doPost activas. Copiá el código completo de abajo, pegalo en Extensiones → Apps Script y publicá una Nueva versión.'
          };
        }
        return {
          ok: false,
          reason: 'El Webhook respondió pero no devolvió JSON válido (revisá que esté implementado como Aplicación web con acceso "Cualquier persona").'
        };
      } catch (err) {
        return { ok: false, reason: 'No se pudo verificar el Webhook (' + (err.message || err) + ').' };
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
        const resp = await fetch(webhookUrl, {
          method: 'POST',
          redirect: 'follow',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'sync_all', orders: orders.map(o => this.cleanData(o)) })
        });
        const raw = await resp.text();
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
        if (!resp.ok || !parsed || parsed.result !== 'success') {
          const isMissingDoPost = /No se encontr[oó] la funci[oó]n.*doPost|Script function not found.*doPost/i.test(raw);
          return {
            success: false,
            count: 0,
            error: isMissingDoPost
              ? 'Tu Google Apps Script publicado NO tiene la función doPost activa. Pegá el código completo en Extensiones → Apps Script y tocá Implementar → Administrar implementaciones → ✏️ → Nueva versión → Implementar.'
              : 'Google Apps Script no confirmó la escritura en PEDIDOS. Revisá el código publicado en Apps Script.'
          };
        }
        console.log(`[GoogleSheets] ✓ Volcado masivo confirmado de ${parsed.count || orders.length} pedidos en solapa PEDIDOS`);
        return { success: true, count: parsed.count || orders.length };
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
        'fruta': 'Frutas',
        'frutas': 'Frutas',
        'frutas agro': 'Frutas',
        'fruta organica': 'Frutas',
        'frutas agroecologicas': 'Frutas',
        'verdura': 'Verduras',
        'verduras': 'Verduras',
        'verduras agro': 'Verduras',
        'verduleria': 'Verduras',
        'hongos': 'Hongos',
        'hongo': 'Hongos',
        'lacteos': 'Lácteos',
        'lacteo': 'Lácteos',
        'artesanias': 'Artesanías',
        'libreria': 'Librería',
        'salud': 'Salud',
        'bebidas': 'Bebidas',
        'plantas': 'Plantas',
        'inciensos': 'Inciensos',
        'juguetes': 'Juguetes'
      };
      const key = c.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (map[key]) return map[key];
      if (key.includes('fruta')) return 'Frutas';
      if (key.includes('verdur')) return 'Verduras';
      return c || 'Almacén';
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
      if (key.includes('hongo') || key.includes('girgol')) return '🍄';
      if (key.includes('fruta')) return '🍎';
      if (key.includes('verdul') || key.includes('verdur')) return '🥬';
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

    fetchGvizTable(spreadsheetId, sheetName, selectClause) {
      const sheetId = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      return new Promise((resolve, reject) => {
        if (typeof document === 'undefined') {
          return reject(new Error('Solo disponible en el navegador.'));
        }
        const cbName = '__elGvizCb_' + Date.now() + '_' + Math.floor(Math.random() * 100000);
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
          reject(new Error(`Tiempo de espera agotado al leer "${sheetName}" desde Google Sheets.`));
        }, 18000);

        window[cbName] = (response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          if (!response || response.status === 'error' || !response.table || !Array.isArray(response.table.rows)) {
            const errMsg = (response && response.errors && response.errors[0] && response.errors[0].detailed_message) || `No se pudo leer la solapa "${sheetName}"`;
            return reject(new Error(errMsg));
          }
          resolve(response.table.rows);
        };

        const query = encodeURIComponent(selectClause);
        const tqx = encodeURIComponent(`responseHandler:${cbName}`);
        const sheetEnc = encodeURIComponent(sheetName);
        script.src = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?sheet=${sheetEnc}&tq=${query}&tqx=${tqx}&_ts=${Date.now()}`;
        script.onerror = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          reject(new Error(`Error de red al leer "${sheetName}" desde Google Sheets.`));
        };
        document.head.appendChild(script);
      });
    },

    isSheetStatePaused(rawState) {
      const s = String(rawState || 'Activo').trim().toLowerCase();
      return s.includes('paus') || s.includes('inact') || s === 'no' || s.includes('ocult') || s.includes('baja');
    },

    async fetchStockLocalFromGoogleSheet(spreadsheetId) {
      const rows = await this.fetchGvizTable(spreadsheetId, 'STOCK LOCAL', 'select A,B,C,D,E,F,G,H,I,J,K,L,N,O');
      const parsed = [];
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const name = String(val(5) || '').trim();
        if (!name || name.toLowerCase() === 'producto') return;

        const category = this.normalizeSheetCategory(val(0));
        const subcat = String(val(1) || '').trim();
        const producer = String(val(2) || '').trim() || 'Productor Local';
        const provider = String(val(3) || '').trim() || producer;
        const certificacion = this.normalizeCertificationLabel(val(4));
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
        const isPaused = this.isSheetStatePaused(val(12));
        const ultimaActualizacion = String(val(13) || '').trim();

        parsed.push({
          id: this.slugifySheetProductId(name),
          sheetTab: 'STOCK LOCAL',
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
      return parsed;
    },

    async fetchCompraSemanalFromGoogleSheet(spreadsheetId) {
      const rows = await this.fetchGvizTable(spreadsheetId, 'COMPRA SEMANAL', 'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P');
      const parsed = [];
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const name = String(val(4) || '').trim();
        if (!name || name.toLowerCase() === 'producto') return;

        const rawId = String(val(0) || '').trim();
        const providerId = String(val(1) || 'PROV-LOCALES').trim();
        const rawSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const id = rawId || (`${providerId}-${rawSlug || ('item-' + idx)}`);
        const category = this.normalizeSheetCategory(val(2) || 'Verdulería');
        const subcat = String(val(3) || '').trim() || 'Frutas y Verduras';
        const producer = String(val(5) || '').trim() || 'Productor Agroecológico';
        const provider = String(val(6) || '').trim() || producer;
        const certificacion = this.normalizeCertificationLabel(val(7)) || 'Agroecológico';
        const unit = String(val(8) || '').trim() || 'Kg / Atado';
        const costBase = this.parseSheetNumber(val(9));
        const precioFinal = this.parseSheetNumber(val(10)) || costBase;
        const precioCajon = this.parseSheetNumber(val(11)) || precioFinal;
        const isPaused = this.isSheetStatePaused(val(12));
        const imgUrl = String(val(13) || '').trim();
        const descripcionFicha = String(val(14) || '').trim();

        parsed.push({
          id,
          providerId,
          sheetTab: 'COMPRA SEMANAL',
          sheetRow: idx + 2,
          name,
          cleanName: name,
          category,
          categoryName: category,
          subcat,
          producer,
          provider,
          certificacion,
          unit,
          costVRDE: Math.round(costBase),
          price: Math.round(precioFinal),
          priceRetail: Math.round(precioFinal),
          priceSocio: Math.round(precioCajon),
          img: imgUrl,
          descripcionFicha,
          esCajon: false,
          estadoSheet: isPaused ? 'Pausado' : 'Activo',
          enabled: !isPaused
        });
      });
      return parsed;
    },

    async fetchCompraLunarFromGoogleSheet(spreadsheetId) {
      const rows = await this.fetchGvizTable(spreadsheetId, 'COMPRA LUNAR', 'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P');
      const parsed = [];
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const name = String(val(4) || '').trim();
        if (!name || name.toLowerCase() === 'producto') return;

        const rawId = String(val(0) || '').trim();
        const providerId = String(val(1) || 'PROV-VRDE').trim();
        const rawSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const id = rawId || (`${providerId}-${rawSlug || ('item-' + idx)}`);
        const category = this.normalizeSheetCategory(val(2) || 'Almacén');
        const subcat = String(val(3) || '').trim() || category;
        const producer = String(val(5) || '').trim() || 'Productor Cooperativo';
        const provider = String(val(6) || '').trim() || 'VRDE Club';
        const certificacion = this.normalizeCertificationLabel(val(7)) || 'Agroecológico';
        const unit = String(val(8) || '').trim() || 'Unidad';
        const costBase = this.parseSheetNumber(val(9));
        const pMin = this.parseSheetNumber(val(10)) || costBase;
        const pMay = this.parseSheetNumber(val(11)) || pMin;
        const pDist = this.parseSheetNumber(val(12)) || costBase;
        const isPaused = this.isSheetStatePaused(val(13));
        const imgUrl = String(val(14) || '').trim();
        const descripcionFicha = String(val(15) || '').trim();

        parsed.push({
          id,
          providerId,
          sheetTab: 'COMPRA LUNAR',
          sheetRow: idx + 2,
          name,
          cleanName: name,
          category,
          categoryName: category,
          subcat,
          producer,
          provider,
          certificacion,
          unit,
          costVRDE: Math.round(costBase),
          price: Math.round(pMin),
          priceRetail: Math.round(pMin),
          priceSocio: Math.round(pMay || pMin),
          priceDist: Math.round(pDist || costBase),
          img: imgUrl,
          descripcionFicha,
          estadoSheet: isPaused ? 'Pausado' : 'Activo',
          enabled: !isPaused
        });
      });
      return parsed;
    },

    async fetchProvidersFromGoogleSheet(spreadsheetId) {
      const sheetId = spreadsheetId || DEFAULT_SPREADSHEET_ID;
      const rows = await this.fetchGvizTable(sheetId, 'PROVEEDORES', 'select A,B,C,D,E,F,G');
      const parsed = [];
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? String(cells[i].v).trim() : '';
        const id = val(0);
        const name = val(1);
        if (!id || !name || id.toLowerCase() === 'id_proveedor') return;
        parsed.push({
          id,
          name,
          solapaOrigen: val(2),
          canalHabitual: val(3),
          contacto: val(4),
          estado: val(5) || 'Activo',
          notas: val(6),
          sheetRow: idx + 2
        });
      });
      return parsed;
    },

    mergeAllSheetTabsIntoCatalog(tabsData, existingCatalog) {
      const baseList = Array.isArray(existingCatalog) ? JSON.parse(JSON.stringify(existingCatalog)) : [];
      const fallbackStockList = (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS)) ? STOCK_LOCAL_PRODUCTS : [];
      const fallbackLunarList = (typeof DEFAULT_MASTER_CATALOG !== 'undefined' && Array.isArray(DEFAULT_MASTER_CATALOG)) ? DEFAULT_MASTER_CATALOG : [];

      const byId = new Map();
      const normName = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const staticImgByName = new Map();
      const staticById = new Map();

      fallbackStockList.forEach(p => {
        if (!p) return;
        if (p.id) staticById.set(String(p.id).trim(), p);
        if (p.name && p.img) staticImgByName.set(normName(p.name), p);
      });
      fallbackLunarList.forEach(p => {
        if (!p) return;
        if (p.id) staticById.set(String(p.id).trim(), p);
        if (p.name && p.img) staticImgByName.set(normName(p.name), p);
      });
      baseList.forEach(p => {
        if (!p || !p.id) return;
        byId.set(String(p.id).trim(), p);
        if (p.name && p.img && !p.img.includes('unsplash') && !staticImgByName.has(normName(p.name))) {
          staticImgByName.set(normName(p.name), p);
        }
      });

      let addedCount = 0;
      let updatedCount = 0;
      let priceChangedCount = 0;
      let pausedCount = 0;
      const seenByTab = {
        'STOCK LOCAL': new Set(),
        'COMPRA SEMANAL': new Set(),
        'COMPRA LUNAR': new Set()
      };

      const upsertTabProduct = (sp, storeKey) => {
        const catId = sp.category.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const match = byId.get(sp.id);
        const refMeta = staticById.get(sp.id) || staticImgByName.get(normName(sp.name));

        const stores = [storeKey];
        const inSemanal = storeKey === 'semanal';
        const inMensual = storeKey === 'mensual';
        const inNodo = storeKey === 'nodo';
        const mostrarEn = inSemanal ? 'Semanal' : (inMensual ? 'Mensual' : 'Local');
        const tipoCompra = inSemanal ? 'Semanal' : (inMensual ? 'Mensual' : 'Local');

        const pricesObj = inMensual
          ? {
              minorista: sp.priceRetail || sp.price || 0,
              mayorista: sp.priceSocio || sp.price || 0,
              distribuidor: sp.priceDist || sp.costVRDE || 0
            }
          : {
              minorista: sp.priceRetail || sp.price || 0,
              mayorista: sp.priceSocio || sp.price || 0,
              distribuidor: sp.costVRDE || Math.round((sp.price || 0) * 0.8)
            };

        if (match) {
          seenByTab[sp.sheetTab].add(String(match.id));
          const oldPrice = Number((match.prices && match.prices.minorista) || match.priceRetail || match.price || 0);
          if (oldPrice !== pricesObj.minorista) priceChangedCount++;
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
          if (sp.unit) {
            match.unit = sp.unit;
            match.unitLabel = sp.unit;
          }
          if (inNodo) {
            match.stock = sp.stock;
            match.stockNodo = sp.stock;
          }
          match.costVRDE = sp.costVRDE;
          if (sp.laborPct !== undefined) match.laborPct = sp.laborPct;
          match.prices = pricesObj;
          match.price = pricesObj.minorista;
          match.priceRetail = pricesObj.minorista;
          match.priceSocio = pricesObj.mayorista;
          match.memberPrice = pricesObj.mayorista;
          match.precioLocal = pricesObj.minorista;
          match.precioSemanal = pricesObj.minorista;
          match.stores = stores;
          match.inSemanal = inSemanal;
          match.inMensual = inMensual;
          match.inNodo = inNodo;
          match.mostrarEn = mostrarEn;
          match.tipoCompra = tipoCompra;
          if (inSemanal) match.esCajon = !!sp.esCajon;
          if (inMensual) match.lunarSyncedV1 = true;
          match.estadoSheet = sp.estadoSheet;
          match.enabled = sp.enabled;
          match.sheetTab = sp.sheetTab;
          match.sheetRow = sp.sheetRow;
          match.syncSource = 'google_sheet_' + storeKey;
          match.updatedAt = Date.now();
          if ((!match.img || match.img.includes('unsplash')) && refMeta && refMeta.img) {
            match.img = refMeta.img;
          }
          updatedCount++;
        } else {
          const newItem = {
            id: sp.id,
            name: sp.name,
            cleanName: sp.cleanName,
            subtitle: (refMeta && refMeta.subtitle) || ((sp.producer ? sp.producer + ' · ' : '') + (sp.subcat || sp.category)),
            categoryId: catId,
            categoryName: sp.category,
            category: sp.category,
            subcat: sp.subcat || '',
            provider: sp.provider,
            producer: sp.producer,
            certificacion: sp.certificacion || '',
            location: (refMeta && refMeta.location) || (sp.sheetTab + ' · Google Sheets'),
            practice: (refMeta && refMeta.practice) || sp.certificacion || 'Agroecológico / Natural',
            story: (refMeta && refMeta.story) || `Producto sincronizado en vivo desde la solapa ${sp.sheetTab}.`,
            unit: sp.unit || (refMeta && refMeta.unit) || 'Unidad',
            unitLabel: sp.unit || (refMeta && refMeta.unitLabel) || 'Unidad',
            emoji: (refMeta && refMeta.emoji) || this.getCategoryDefaultEmoji(sp.category),
            img: (refMeta && refMeta.img) || 'public/assets/brand/comunidad_emblem_clean.png',
            prices: pricesObj,
            price: pricesObj.minorista,
            priceRetail: pricesObj.minorista,
            priceSocio: pricesObj.mayorista,
            memberPrice: pricesObj.mayorista,
            precioLocal: pricesObj.minorista,
            precioSemanal: pricesObj.minorista,
            costVRDE: sp.costVRDE,
            laborPct: sp.laborPct || 0,
            stock: inNodo ? (sp.stock || 0) : 99,
            stockNodo: inNodo ? (sp.stock || 0) : 0,
            stores,
            inSemanal,
            inMensual,
            inNodo,
            mostrarEn,
            tipoCompra,
            esCajon: inSemanal ? !!sp.esCajon : false,
            lunarSyncedV1: inMensual ? true : undefined,
            estadoSheet: sp.estadoSheet,
            enabled: sp.enabled,
            sheetTab: sp.sheetTab,
            sheetRow: sp.sheetRow,
            syncSource: 'google_sheet_' + storeKey,
            updatedAt: Date.now()
          };
          baseList.push(newItem);
          byId.set(String(newItem.id), newItem);
          seenByTab[sp.sheetTab].add(String(newItem.id));
          if (!sp.enabled) pausedCount++;
          addedCount++;
        }
      };

      const stockLocalList = Array.isArray(tabsData.stockLocal) ? tabsData.stockLocal : [];
      const semanalList = Array.isArray(tabsData.semanal) ? tabsData.semanal : [];
      const lunarList = Array.isArray(tabsData.lunar) ? tabsData.lunar : [];

      stockLocalList.forEach(sp => upsertTabProduct(sp, 'nodo'));
      semanalList.forEach(sp => upsertTabProduct(sp, 'semanal'));
      lunarList.forEach(sp => upsertTabProduct(sp, 'mensual'));

      // Si un producto dejó de existir en su solapa correspondiente del Google Sheet, pausarlo sin borrar historial
      baseList.forEach(p => {
        if (!p || !p.id) return;
        const idStr = String(p.id);
        if (stockLocalList.length > 0 && (p.sheetTab === 'STOCK LOCAL' || idStr.startsWith('stock-local-'))) {
          if (!seenByTab['STOCK LOCAL'].has(idStr) && p.enabled !== false) {
            p.enabled = false;
            p.estadoSheet = 'Pausado';
            p.updatedAt = Date.now();
            pausedCount++;
          }
        }
        if (semanalList.length > 0 && (p.sheetTab === 'COMPRA SEMANAL' || idStr.startsWith('semanal-'))) {
          if (!seenByTab['COMPRA SEMANAL'].has(idStr) && p.enabled !== false) {
            p.enabled = false;
            p.estadoSheet = 'Pausado';
            p.updatedAt = Date.now();
            pausedCount++;
          }
        }
        if (lunarList.length > 0 && (p.sheetTab === 'COMPRA LUNAR' || p.inMensual === true)) {
          if (!seenByTab['COMPRA LUNAR'].has(idStr) && p.enabled !== false) {
            p.enabled = false;
            p.estadoSheet = 'Pausado';
            p.updatedAt = Date.now();
            pausedCount++;
          }
        }
      });

      return {
        catalog: baseList,
        stockLocalCount: stockLocalList.length,
        semanalCount: semanalList.length,
        lunarCount: lunarList.length,
        totalSheet: stockLocalList.length + semanalList.length + lunarList.length,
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

    parseUnifiedStores(rawTienda, solapaOrigen) {
      const t = String(rawTienda || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const s = [];
      if (t.includes('todas')) return ['semanal', 'mensual', 'nodo'];
      if (t.includes('semanal')) s.push('semanal');
      if (t.includes('mensual') || t.includes('lunar')) s.push('mensual');
      if (t.includes('local') || t.includes('nodo')) s.push('nodo');
      if (s.length > 0) return s;
      const orig = String(solapaOrigen || '').toUpperCase();
      if (orig.includes('RUMBO') || orig.includes('SEMANAL')) return ['semanal'];
      if (orig.includes('LUNAR')) return ['mensual'];
      if (orig.includes('CENTRAL') || orig.includes('COOPERATIVA')) return ['semanal', 'mensual'];
      return ['nodo'];
    },

    isSheetFlagYes(v) {
      const s = String(v || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return s === 'si' || s === 'yes' || s === 'true' || s === '1' || s === 'x';
    },

    normalizeCertificationLabel(raw) {
      const s = String(raw || '').trim();
      if (!s || s === '-' || s === '—') return '';
      const low = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
      if (low === 'agro' || low === 'agroecologico' || low === 'agroecologica') return 'Agroecológico';
      if (low === 'org' || low === 'organico' || low === 'organica') return 'Orgánico';
      if (low === 'org cert' || low === 'organico certificado' || low === 'organica certificada') return 'Orgánico Certificado';
      if (low === 'biodinamico' || low === 'biodinamica') return 'Biodinámico';
      if (low === 'en red') return 'Red Agroecológica';
      return s;
    },

    async fetchUnifiedCatalogFromGoogleSheet(spreadsheetId) {
      const rows = await this.fetchGvizTable(
        spreadsheetId,
        'BASE DE DATOS UNIFICADA',
        'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P,Q,R,S,T,U,V,W'
      );
      const parsed = [];
      const seenIds = new Set();
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const name = String(val(8) || '').trim();
        if (!name || name.toLowerCase() === 'producto') return;

        const rawId = String(val(0) || '').trim();
        const providerId = String(val(1) || 'PROV-LOCALES').trim();
        const solapaOrigen = String(val(2) || 'BASE DE DATOS UNIFICADA').trim();
        const enTienda = this.isSheetFlagYes(val(3));
        const enSemanal = this.isSheetFlagYes(val(4));
        const enLunar = this.isSheetFlagYes(val(5));

        const stores = [];
        if (enTienda) stores.push('nodo');
        if (enSemanal) stores.push('semanal');
        if (enLunar) stores.push('mensual');
        const tiendaDestino = [enTienda ? 'Local' : '', enSemanal ? 'Semanal' : '', enLunar ? 'Mensual' : ''].filter(Boolean).join(' / ') || 'Pausado';

        const category = this.normalizeSheetCategory(val(6) || 'Almacén');
        const subcat = String(val(7) || '').trim();
        const producer = String(val(9) || '').trim() || 'Productor Local';
        const provider = String(val(10) || '').trim() || producer;
        const certificacion = this.normalizeCertificationLabel(val(11));
        const unit = String(val(12) || '').trim() || 'Unidad';
        const stock = this.parseSheetNumber(val(13));
        const costBase = this.parseSheetNumber(val(14));
        const precioFinal = this.parseSheetNumber(val(15)) || costBase;
        const precioMayorista = this.parseSheetNumber(val(16)) || precioFinal;
        const precioDist = this.parseSheetNumber(val(17)) || costBase || Math.round(precioFinal * 0.8);
        const isPaused = this.isSheetStatePaused(val(18));
        const imgUrl = String(val(19) || '').trim();
        const descripcionFicha = String(val(20) || '').trim();
        const notas = String(val(21) || '').trim();
        const fracciones = String(val(22) || '').trim();

        const id = rawId || `${providerId}-${name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
        if (seenIds.has(id)) return;
        seenIds.add(id);

        parsed.push({
          id,
          providerId,
          sheetTab: solapaOrigen,
          sheetRow: idx + 2,
          tiendaDestino,
          stores,
          name,
          cleanName: name,
          category,
          categoryName: category,
          subcat,
          producer,
          provider,
          certificacion,
          unit,
          stock,
          costVRDE: Math.round(costBase),
          price: Math.round(precioFinal),
          priceRetail: Math.round(precioFinal),
          priceSocio: Math.round(precioMayorista),
          priceDist: Math.round(precioDist),
          estadoSheet: isPaused ? 'Pausado' : 'Activo',
          enabled: !isPaused && stores.length > 0,
          img: imgUrl,
          descripcionFicha,
          notas,
          fracciones
        });
      });
      return parsed;
    },

    mergeUnifiedSheetIntoCatalog(unifiedRows, existingCatalog) {
      const baseList = Array.isArray(existingCatalog) ? existingCatalog.map(p => ({ ...p })) : [];
      const byId = new Map();
      const staticImgByName = new Map();
      const staticById = new Map();
      const normName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

      const fallbackStockList = (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS)) ? STOCK_LOCAL_PRODUCTS : [];
      const fallbackLunarList = (typeof PRODUCTS_DATA !== 'undefined' && Array.isArray(PRODUCTS_DATA)) ? PRODUCTS_DATA : [];
      [...fallbackStockList, ...fallbackLunarList].forEach(p => {
        if (!p) return;
        if (p.id) staticById.set(String(p.id).trim(), p);
        if (p.name && p.img) staticImgByName.set(normName(p.name), p);
      });
      baseList.forEach(p => {
        if (!p || !p.id) return;
        byId.set(String(p.id).trim(), p);
        if (p.name && p.img && !p.img.includes('unsplash') && !staticImgByName.has(normName(p.name))) {
          staticImgByName.set(normName(p.name), p);
        }
      });

      let addedCount = 0;
      let updatedCount = 0;
      let priceChangedCount = 0;
      let pausedCount = 0;
      const seenIds = new Set();
      const countsByOrigin = {};

      (unifiedRows || []).forEach(sp => {
        countsByOrigin[sp.sheetTab] = (countsByOrigin[sp.sheetTab] || 0) + 1;
        seenIds.add(sp.id);

        const catId = sp.category.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const match = byId.get(sp.id);
        const refMeta = staticById.get(sp.id) || staticImgByName.get(normName(sp.name));

        const stores = Array.isArray(sp.stores) && sp.stores.length > 0 ? sp.stores : ['nodo'];
        const inSemanal = stores.includes('semanal');
        const inMensual = stores.includes('mensual');
        const inNodo = stores.includes('nodo');
        const mostrarEn = sp.tiendaDestino || (inSemanal && inNodo ? 'Semanal / Local' : (inSemanal ? 'Semanal' : (inMensual ? 'Mensual' : 'Local')));
        const tipoCompra = inSemanal ? 'Semanal' : (inMensual ? 'Mensual' : 'Local');

        const pricesObj = {
          minorista: sp.priceRetail || sp.price || 0,
          mayorista: sp.priceSocio || sp.price || 0,
          distribuidor: sp.priceDist || sp.costVRDE || Math.round((sp.price || 0) * 0.8)
        };

        if (match) {
          const oldPrice = Number((match.prices && match.prices.minorista) || match.priceRetail || match.price || 0);
          if (oldPrice !== pricesObj.minorista) priceChangedCount++;
          if (!sp.enabled) pausedCount++;

          match.name = sp.name;
          match.cleanName = sp.cleanName;
          match.category = sp.category;
          match.categoryName = sp.category;
          match.categoryId = catId;
          match.subcat = sp.subcat || match.subcat || '';
          match.providerId = sp.providerId || match.providerId || 'PROV-LOCALES';
          match.producer = sp.producer;
          match.provider = sp.provider;
          match.certificacion = sp.certificacion || match.certificacion || '';
          match.fracciones = sp.fracciones !== undefined ? sp.fracciones : (match.fracciones || '');
          match.descripcionFicha = sp.descripcionFicha || match.descripcionFicha || '';
          if (sp.descripcionFicha) match.story = sp.descripcionFicha;
          match.subtitle = (sp.producer ? sp.producer + ' · ' : '') + (sp.subcat || sp.category) + (sp.notas ? ' · ' + sp.notas : '');
          if (sp.unit) {
            match.unit = sp.unit;
            match.unitLabel = sp.unit;
          }
          if (inNodo && sp.stock > 0) {
            match.stock = sp.stock;
            match.stockNodo = sp.stock;
          }
          match.costVRDE = sp.costVRDE;
          match.prices = pricesObj;
          match.price = pricesObj.minorista;
          match.priceRetail = pricesObj.minorista;
          match.priceSocio = pricesObj.mayorista;
          match.memberPrice = pricesObj.mayorista;
          match.precioSemanal = pricesObj.minorista;
          match.precioLocal = pricesObj.minorista;
          match.stores = stores;
          match.inSemanal = inSemanal;
          match.inMensual = inMensual;
          match.inNodo = inNodo;
          match.mostrarEn = mostrarEn;
          match.tipoCompra = tipoCompra;
          match.enabled = sp.enabled;
          match.estadoSheet = sp.estadoSheet;
          match.sheetTab = sp.sheetTab;
          match.sheetRow = sp.sheetRow;
          match.syncSource = 'google_sheet_unified';
          if (sp.img) {
            match.img = sp.img;
          } else if ((!match.img || match.img.includes('unsplash')) && refMeta && refMeta.img) {
            match.img = refMeta.img;
          }
          updatedCount++;
        } else {
          if (!sp.enabled) pausedCount++;
          const newItem = {
            id: sp.id,
            providerId: sp.providerId || 'PROV-LOCALES',
            name: sp.name,
            cleanName: sp.cleanName,
            subtitle: (sp.producer ? sp.producer + ' · ' : '') + (sp.subcat || sp.category) + (sp.notas ? ' · ' + sp.notas : ''),
            categoryId: catId,
            categoryName: sp.category,
            category: sp.category,
            subcat: sp.subcat || '',
            provider: sp.provider,
            producer: sp.producer,
            certificacion: sp.certificacion,
            fracciones: sp.fracciones || '',
            descripcionFicha: sp.descripcionFicha || '',
            location: `${sp.sheetTab} · Google Sheets`,
            practice: sp.certificacion || 'Agroecológico / Natural',
            story: sp.descripcionFicha || `Producto sincronizado desde ${sp.sheetTab} vía BASE DE DATOS UNIFICADA.`,
            unit: sp.unit || 'Unidad',
            unitLabel: sp.unit || 'Unidad',
            emoji: (refMeta && refMeta.emoji) || this.getCategoryDefaultEmoji(sp.category),
            img: sp.img || (refMeta && refMeta.img) || 'public/assets/brand/comunidad_emblem_clean.png',
            prices: pricesObj,
            price: pricesObj.minorista,
            priceRetail: pricesObj.minorista,
            priceSocio: pricesObj.mayorista,
            memberPrice: pricesObj.mayorista,
            precioSemanal: pricesObj.minorista,
            precioLocal: pricesObj.minorista,
            costVRDE: sp.costVRDE,
            stock: sp.stock || 0,
            stockNodo: sp.stock || 0,
            stores,
            inSemanal,
            inMensual,
            inNodo,
            mostrarEn,
            tipoCompra,
            enabled: sp.enabled,
            estadoSheet: sp.estadoSheet,
            sheetTab: sp.sheetTab,
            sheetRow: sp.sheetRow,
            syncSource: 'google_sheet_unified',
            updatedAt: Date.now()
          };
          baseList.push(newItem);
          byId.set(newItem.id, newItem);
          addedCount++;
        }
      });

      // Eliminar del catálogo cualquier producto viejo que ya NO exista en BASE DE DATOS UNIFICADA (ej. achicoria / filas borradas)
      const cleanedList = baseList.filter(p => p && p.id && seenIds.has(String(p.id).trim()));
      const removedCount = Math.max(0, baseList.length - cleanedList.length);

      let stockLocalCount = 0;
      let semanalCount = 0;
      let lunarCount = 0;
      cleanedList.forEach(p => {
        const st = Array.isArray(p.stores) ? p.stores : [];
        if (st.includes('nodo')) stockLocalCount++;
        if (st.includes('semanal')) semanalCount++;
        if (st.includes('mensual')) lunarCount++;
      });

      return {
        catalog: cleanedList,
        sourceMode: 'BASE DE DATOS UNIFICADA',
        countsByOrigin,
        stockLocalCount,
        semanalCount,
        lunarCount,
        totalSheet: (unifiedRows || []).length,
        addedCount,
        updatedCount,
        priceChangedCount,
        pausedCount,
        removedCount
      };
    },

    async pruneRemovedProductsFromFirebase(validIdsSet) {
      if (!this.init() || !validIdsSet || validIdsSet.size === 0) return 0;
      try {
        const snap = await this.db.collection('productos').get();
        const toDelete = [];
        snap.forEach(doc => {
          if (!validIdsSet.has(String(doc.id).trim())) {
            toDelete.push(doc.ref);
          }
        });
        if (toDelete.length === 0) return 0;
        const CHUNK = 400;
        for (let i = 0; i < toDelete.length; i += CHUNK) {
          const batch = this.db.batch();
          toDelete.slice(i, i + CHUNK).forEach(ref => batch.delete(ref));
          await batch.commit();
        }
        console.log(`[Firebase] ✓ ${toDelete.length} productos borrados del Excel purgados de Firestore`);
        return toDelete.length;
      } catch (err) {
        console.warn('[Firebase] Error purgando productos eliminados de Firestore:', err);
        return 0;
      }
    },

    async fetchLiveWeeklyFromGoogleSheet(spreadsheetId) {
      const sid = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      const rows = await this.fetchGvizTable(
        sid,
        'COMPRA SEMANAL',
        'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P,Q'
      );
      const parsed = [];
      const seen = new Set();
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const name = String(val(4) || '').trim();
        if (!name || name.toLowerCase() === 'producto' || name.toLowerCase().includes('sin productos habilitados')) return;
        const isPaused = this.isSheetStatePaused(val(12));
        if (isPaused) return;

        const id = String(val(0) || '').trim() || ('semanal-' + this.slugifySheetProductId(name));
        if (seen.has(id)) return;
        seen.add(id);

        const category = this.normalizeSheetCategory(val(2) || 'Verdulería');
        const subcat = String(val(3) || '').trim();
        const producer = String(val(5) || '').trim() || 'Productor Agroecológico';
        const provider = String(val(6) || '').trim() || producer;
        const certificacion = this.normalizeCertificationLabel(val(7)) || 'Agroecológico';
        const unit = String(val(8) || '').trim() || 'Unidad';
        const costBase = this.parseSheetNumber(val(9));
        const precioSemanal = Math.round(this.parseSheetNumber(val(10)) || costBase || 0);
        const precioCajon = Math.round(this.parseSheetNumber(val(11)) || 0);
        const img = String(val(13) || '').trim();
        const desc = String(val(14) || '').trim();
        const fracciones = String(val(16) || '').trim();

        parsed.push({
          id,
          providerId: String(val(1) || '').trim(),
          name,
          cleanName: name,
          category,
          categoryName: category,
          subcat,
          producer,
          provider,
          certificacion,
          certification: certificacion,
          unit,
          unitLabel: unit,
          price: precioSemanal,
          priceRetail: precioSemanal,
          priceSocio: precioSemanal,
          precioSemanal,
          precioCajon,
          costVRDE: Math.round(costBase),
          prices: { minorista: precioSemanal, mayorista: precioCajon || precioSemanal, distribuidor: Math.round(costBase || precioSemanal) },
          emoji: this.getCategoryDefaultEmoji(category),
          img: img || 'public/assets/brand/comunidad_emblem_clean.png',
          subtitle: desc || ((producer ? producer + ' · ' : '') + (subcat || category)),
          stores: ['semanal'],
          inSemanal: true,
          enabled: true,
          sheetTab: String(val(15) || 'COMPRA SEMANAL').trim(),
          fracciones,
          sheetRow: idx + 2
        });
      });
      return parsed;
    },

    parseConfigDateMs(cell) {
      if (!cell) return 0;
      const AR_OFFSET_MS = -3 * 60 * 60 * 1000;
      const rawV = cell.v !== undefined && cell.v !== null ? String(cell.v).trim() : '';
      const rawF = cell.f !== undefined && cell.f !== null ? String(cell.f).trim() : '';
      let year = 0, month = 0, day = 0, hour = 0, minute = 0;

      const mGviz = rawV.match(/^Date\((\d+),(\d+),(\d+)(?:,(\d+),(\d+))?/);
      if (mGviz) {
        year = Number(mGviz[1]);
        month = Number(mGviz[2]); // 0-indexed en gviz
        day = Number(mGviz[3]);
        hour = mGviz[4] !== undefined ? Number(mGviz[4]) : 0;
        minute = mGviz[5] !== undefined ? Number(mGviz[5]) : 0;
      } else {
        const txt = (rawF || rawV).trim();
        const mDMY = txt.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/);
        const mYMD = !mDMY ? txt.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))?/) : null;
        if (mDMY) {
          day = Number(mDMY[1]);
          month = Number(mDMY[2]) - 1;
          year = Number(mDMY[3]);
          if (year < 100) year += 2000;
          hour = mDMY[4] !== undefined ? Number(mDMY[4]) : 0;
          minute = mDMY[5] !== undefined ? Number(mDMY[5]) : 0;
        } else if (mYMD) {
          year = Number(mYMD[1]);
          month = Number(mYMD[2]) - 1;
          day = Number(mYMD[3]);
          hour = mYMD[4] !== undefined ? Number(mYMD[4]) : 0;
          minute = mYMD[5] !== undefined ? Number(mYMD[5]) : 0;
        }
      }
      if (!year) return 0;
      const utcMs = Date.UTC(year, month, day, hour, minute, 0, 0) - AR_OFFSET_MS;
      return isFinite(utcMs) ? utcMs : 0;
    },

    async fetchWeeklyConfigFromGoogleSheet(spreadsheetId) {
      const sid = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      const rows = await this.fetchGvizTable(sid, 'ASIGNACION', 'select N,O');
      const cfg = {};
      (rows || []).forEach(row => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const label = (cells[0] && cells[0].v !== undefined && cells[0].v !== null)
          ? String(cells[0].v).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          : '';
        const rawVal = (cells[1] && cells[1].v !== undefined && cells[1].v !== null) ? cells[1].v : '';
        if (!label || rawVal === '') return;

        if (label.includes('pin') || label.includes('mostrador')) {
          const pinClean = String(rawVal).replace(/\D+/g, '');
          if (pinClean.length >= 4) cfg.mostradorPin = pinClean.slice(0, 6);
          return;
        }

        if (label.includes('apertura') || label.includes('inicio') || label.includes('fecha')) {
          const parsedMs = this.parseConfigDateMs(cells[1]);
          if (parsedMs > 0) {
            cfg.purchaseOpeningMs = parsedMs;
            cfg.purchaseOpeningLabel = (cells[1].f ? String(cells[1].f) : String(rawVal)).trim();
          }
          return;
        }

        const num = this.parseSheetNumber(rawVal);
        if (!isFinite(num)) return;
        if (label.includes('umbral')) cfg.fractionMinPrice = Math.max(0, Math.round(num));
        else if (label.includes('1/2')) cfg.surchargeHalf = num > 1 ? num / 100 : num;
        else if (label.includes('1/3')) cfg.surchargeThird = num > 1 ? num / 100 : num;
        else if (label.includes('1/4')) cfg.surchargeQuarter = num > 1 ? num / 100 : num;
        else if (label.includes('gestion')) cfg.managementFeePct = num > 0 && num < 1 ? Math.round(num * 100) : num;
        else if (label.includes('tarjeta')) cfg.cardTaxPct = num > 0 && num < 1 ? Math.round(num * 100) : num;
        else if (label.includes('nafta')) cfg.fuelTotal = Math.max(0, Math.round(num));
      });
      return cfg;
    },

    async fetchPriceComparisonFromGoogleSheets(spreadsheetId) {
      const sid = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      const [rumboRaw, centralRaw] = await Promise.all([
        this.fetchGvizTable(sid, 'RUMBO ORGANICO', 'select A,B,C,D,E,F,G,H,I,J,K,L'),
        this.fetchGvizTable(sid, 'CENTRAL COOPERATIVA', 'select A,B,C,D,E,F,G,H,I,J,K,L')
      ]);

      const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const normUnit = (u) => {
        const up = norm(u).toUpperCase();
        if (up === 'KG' || up === 'KGS' || up === 'KILO') return 'KG';
        if (up === 'ATADO' || up === 'ATADOS') return 'ATADO';
        if (up === 'MAPLE') return 'MAPLE';
        if (up === 'GR' || up === 'G' || up === 'GRS') return 'GR';
        if (up === 'UNI' || up === 'UN' || up === 'UNIDAD' || up === 'PLANTA') return 'UNI';
        return up || 'KG';
      };
      const niceCat = (rawCat) => {
        const c = norm(rawCat);
        if (c.includes('fruta')) return 'Frutas';
        if (c.includes('pesad')) return 'Pesados';
        if (c.includes('huevo') || c.includes('otro')) return 'Huevos y Otros';
        if (c.includes('verdur') || c.includes('huerta')) return 'Verduras';
        return String(rawCat || '').trim() || 'Otros';
      };
      const canonicalBase = (name, unit) => {
        let n = norm(name);
        if (n.includes('bolson')) return { base: 'bolson de verdura', pretty: 'Bolsón de verdura', forcedCat: 'Verduras' };
        if (n.includes('maple') && n.includes('huevo')) return { base: 'maple huevos', pretty: 'Maple de huevos', forcedCat: 'Huevos y Otros' };
        const hasConHoja = n.includes('con hoja');
        n = n.replace(/\([^)]*\)/g, ' ');
        n = n.replace(/\b(cajon de|cajon|jaula de|jaula|bolsa de|bolsa|agranel|aprox|apr0x|x|por|de|el|la|los|las|kg|1kg|1k|k|gr|grs|g|atado|atados|unidad|unidades|uni|planta|plantas|mediana|mediano|chico|chica|chicos|chicas|grande|grandes|ristra|donato|bulto|sin hojas|sin hoja|con hojas|con hoja|n1)\b/g, ' ');
        n = n.replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|k|g|gr|grs|cc|ml|l)?\b/g, ' ');
        n = n.replace(/\b(agroecologic[oa]s?|agroecoogic[oa]s?|agroec|organico|organica|organicos|organicas|certificado|certificada|agro|org)\b/g, ' ');
        const repls = [
          [/\bbananas\b/g, 'banana'], [/\bprata\b/g, ''],
          [/\bfrutillas\b/g, 'frutilla'], [/\bberenjenas\b/g, 'berenjena'],
          [/\bzuchini\b/g, 'zucchini'], [/\bdelicius\b/g, ''], [/\bdelicious\b/g, ''],
          [/\bmanzanas\b/g, 'manzana'], [/\bperas\b/g, 'pera'],
          [/\bnaranjas\b/g, 'naranja'], [/\bsalustiana\b/g, ''], [/\bombligo\b/g, ''], [/\bvalencia\b/g, ''],
          [/\blimones\b/g, 'limon'], [/\bgenova\b/g, ''],
          [/\bpomelos\b/g, 'pomelo'], [/\bmangos\b/g, 'mango'], [/\boro\b/g, ''],
          [/\bduraznos\b/g, 'durazno'], [/\bmaycorest\b/g, ''],
          [/\bkiwis\b/g, 'kiwi'], [/\bhayward\b/g, ''],
          [/\bpaltas\b/g, 'palta'], [/\btomates\b/g, 'tomate'],
          [/\bzanahorias\b/g, 'zanahoria'], [/\bcebollas\b/g, 'cebolla'],
          [/\bpapas\b/g, 'papa'], [/\bbatatas\b/g, 'batata'], [/\bboniatos\b/g, 'boniato'],
          [/\bchauchas\b/g, 'chaucha'], [/\bzapallitos\b/g, 'zapallito'],
          [/\bpepinos\b/g, 'pepino'], [/\bmorrones\b/g, 'morron'], [/\bpimientos?\b/g, 'morron'],
          [/\bvalenciana\b/g, 'cobriza'], [/\bdorada\b/g, 'cobriza'], [/\bredondo\b/g, ''],
          [/\bkale verde\b/g, 'kale'], [/\bpomelo rojo\b/g, 'pomelo'],
          [/\bcripps\s+pink\b/g, 'pink'], [/\bgranny\s+smith\b/g, 'verde'],
          [/\bmanzana red\b/g, 'manzana roja']
        ];
        repls.forEach(([pat, rep]) => { n = n.replace(pat, rep); });
        n = n.replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
        const words = [];
        n.split(' ').forEach(w => { if (w && (!words.length || words[words.length - 1] !== w)) words.push(w); });
        let base = words.join(' ');
        if (base === 'zanahoria' && (hasConHoja || unit === 'ATADO')) base = 'zanahoria con hoja';
        const pretty = base ? (base.charAt(0).toUpperCase() + base.slice(1)) : String(name || '').trim();
        return { base, pretty, forcedCat: '' };
      };

      const parseProviderRows = (rows, providerName) => {
        const list = [];
        (rows || []).forEach(row => {
          const cells = (row && Array.isArray(row.c)) ? row.c : [];
          const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
          const rawCat = String(val(0) || '').trim();
          const name = String(val(2) || '').trim();
          if (!rawCat || rawCat.toUpperCase() === 'CONDICIONES' || !name || name.toLowerCase() === 'producto') return;
          if (this.isSheetStatePaused(val(11))) return;
          const price = Math.round(this.parseSheetNumber(val(7)));
          if (price <= 0) return;
          const unit = normUnit(val(4));
          const cert = norm(val(6)).includes('org') ? 'ORG' : 'AGRO';
          const info = canonicalBase(name, unit);
          const cat = info.forcedCat || niceCat(rawCat);
          if (providerName === 'Central' && !['Frutas', 'Verduras', 'Pesados', 'Huevos y Otros'].includes(cat)) return;
          if ((info.base === 'curcuma' || info.base === 'jengibre') && unit === 'GR') return;
          list.push({
            provider: providerName,
            cat,
            note: String(val(1) || '').trim(),
            name,
            origin: String(val(3) || '').trim(),
            unit,
            qty: this.parseSheetNumber(val(5)) || 1,
            cert,
            price,
            crate: Math.round(this.parseSheetNumber(val(8))),
            vigencia: String(val(10) || '').trim(),
            base: info.base,
            pretty: info.pretty,
            key: `${info.base}||${cert}`
          });
        });
        return list;
      };

      const rumboItems = parseProviderRows(rumboRaw, 'Rumbo');
      const centralItems = parseProviderRows(centralRaw, 'Central');

      const rMap = new Map();
      rumboItems.forEach(p => {
        const prev = rMap.get(p.key);
        if (!prev || p.price < prev.price) rMap.set(p.key, p);
      });

      const cGroup = new Map();
      centralItems.forEach(p => {
        if (!cGroup.has(p.key)) cGroup.set(p.key, []);
        cGroup.get(p.key).push(p);
      });

      const cMap = new Map();
      cGroup.forEach((items, key) => {
        const rMatch = rMap.get(key);
        let pool = items;
        if (rMatch) {
          const sameUnit = items.filter(x => x.unit === rMatch.unit);
          if (sameUnit.length > 0) pool = sameUnit;
        }
        pool.sort((a, b) => a.price - b.price);
        cMap.set(key, { best: pool[0], all: pool });
      });

      const allKeys = Array.from(new Set([...rMap.keys(), ...cMap.keys()]));
      const rows = [];
      let comparable = 0, winsRumbo = 0, winsCentral = 0, ties = 0, onlyRumbo = 0, onlyCentral = 0, unitMismatch = 0;
      let pctSum = 0;

      allKeys.forEach(key => {
        const r = rMap.get(key) || null;
        const cObj = cMap.get(key) || null;
        const c = cObj ? cObj.best : null;
        const extraCentral = cObj ? cObj.all.slice(1) : [];
        const ref = r || c;
        let status = 'only_rumbo';
        let winner = 'Solo Rumbo';
        let diff = null;
        let savingsPct = 0;
        let unitDiff = false;

        if (r && c) {
          if (r.unit !== c.unit) {
            status = 'unit_mismatch';
            winner = 'Revisar unidad';
            unitDiff = true;
            unitMismatch++;
          } else {
            comparable++;
            diff = c.price - r.price;
            savingsPct = Math.max(r.price, c.price) > 0 ? (Math.abs(diff) / Math.max(r.price, c.price)) * 100 : 0;
            pctSum += savingsPct;
            if (r.price < c.price) { status = 'win_rumbo'; winner = 'Rumbo Orgánico'; winsRumbo++; }
            else if (c.price < r.price) { status = 'win_central'; winner = 'Central Cooperativa'; winsCentral++; }
            else { status = 'tie'; winner = 'Empate'; ties++; }
          }
        } else if (r) {
          status = 'only_rumbo'; winner = 'Solo Rumbo'; onlyRumbo++;
        } else {
          status = 'only_central'; winner = 'Solo Central'; onlyCentral++;
        }

        rows.push({
          key,
          cat: ref.cat,
          pretty: ref.pretty,
          cert: ref.cert,
          unit: unitDiff ? `${r.unit} vs ${c.unit}` : ref.unit,
          unitDiff,
          rumbo: r,
          central: c,
          extraCentral,
          diff,
          savingsPct,
          status,
          winner
        });
      });

      return {
        rows,
        stats: {
          comparable,
          winsRumbo,
          winsCentral,
          ties,
          unitMismatch,
          onlyRumbo,
          onlyCentral,
          avgSavingsPct: comparable > 0 ? (pctSum / comparable) : 0,
          totalRumbo: rumboItems.length,
          totalCentral: centralItems.length
        },
        updatedAt: Date.now()
      };
    },

    async fetchLiveLunarFromGoogleSheet(spreadsheetId) {
      const sid = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      const rows = await this.fetchGvizTable(
        sid,
        'COMPRA LUNAR',
        'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P'
      );
      const parsed = [];
      const seen = new Set();
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const name = String(val(4) || '').trim();
        if (!name || name.toLowerCase() === 'producto' || name.toLowerCase().includes('sin productos habilitados')) return;
        const isPaused = this.isSheetStatePaused(val(13));
        if (isPaused) return;

        const id = String(val(0) || '').trim() || ('lunar-' + this.slugifySheetProductId(name));
        if (seen.has(id)) return;
        seen.add(id);

        const category = this.normalizeSheetCategory(val(2) || 'Almacén');
        const subcat = String(val(3) || '').trim() || category;
        const producer = String(val(5) || '').trim() || 'Productor Cooperativo';
        const provider = String(val(6) || '').trim() || 'VRDE Club';
        const certificacion = this.normalizeCertificationLabel(val(7)) || 'Agroecológico';
        const unit = String(val(8) || '').trim() || 'Unidad';
        const costBase = Math.round(this.parseSheetNumber(val(9)));
        const pMin = Math.round(this.parseSheetNumber(val(10)) || costBase || 0);
        const pMay = Math.round(this.parseSheetNumber(val(11)) || pMin || 0);
        const pDist = Math.round(this.parseSheetNumber(val(12)) || costBase || pMay || 0);
        const img = String(val(14) || '').trim();
        const desc = String(val(15) || '').trim();

        parsed.push({
          id,
          providerId: String(val(1) || '').trim(),
          name,
          cleanName: name,
          category,
          categoryName: category,
          categoryId: category.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
          subcat,
          producer,
          provider,
          certificacion,
          certification: certificacion,
          practice: certificacion,
          location: producer,
          story: desc || 'Producto de Compra Lunar comunitaria.',
          subtitle: desc || ((producer ? producer + ' · ' : '') + subcat),
          unit,
          unitLabel: unit,
          price: pMin,
          priceRetail: pMin,
          priceSocio: pMay,
          costVRDE: costBase,
          prices: { minorista: pMin, mayorista: pMay, distribuidor: pDist },
          emoji: this.getCategoryDefaultEmoji(category),
          img: img || 'public/assets/brand/comunidad_emblem_clean.png',
          stores: ['mensual'],
          inMensual: true,
          lunarSyncedV1: true,
          enabled: true,
          sheetTab: 'COMPRA LUNAR',
          sheetRow: idx + 2
        });
      });
      return parsed;
    },

    async syncCatalogFromGoogleSheet(existingCatalog, options = {}) {
      try {
        const sid = options.spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID;

        // 1. Fuente principal: solapa BASE DE DATOS UNIFICADA (que consolida automáticamente
        //    STOCK LOCAL + RUMBO ORGANICO + CENTRAL COOPERATIVA + COMPRA LUNAR + Bendita Manteca)
        let merged = null;
        try {
          const unifiedRows = await this.fetchUnifiedCatalogFromGoogleSheet(sid);
          if (Array.isArray(unifiedRows) && unifiedRows.length > 0) {
            merged = this.mergeUnifiedSheetIntoCatalog(unifiedRows, existingCatalog);
          }
        } catch (errUnified) {
          console.warn('[GoogleSheets] No se pudo leer BASE DE DATOS UNIFICADA, usando fallback de 3 solapas:', errUnified);
        }

        // 2. Fallback si BASE DE DATOS UNIFICADA no estuviera disponible
        if (!merged) {
          const [rLocal, rSemanal, rLunar] = await Promise.allSettled([
            this.fetchStockLocalFromGoogleSheet(sid),
            this.fetchCompraSemanalFromGoogleSheet(sid),
            this.fetchCompraLunarFromGoogleSheet(sid)
          ]);

          const stockLocal = rLocal.status === 'fulfilled' ? rLocal.value : [];
          const semanal = rSemanal.status === 'fulfilled' ? rSemanal.value : [];
          const lunar = rLunar.status === 'fulfilled' ? rLunar.value : [];

          if (stockLocal.length === 0 && semanal.length === 0 && lunar.length === 0) {
            const firstErr = (rLocal.reason || rSemanal.reason || rLunar.reason);
            throw firstErr || new Error('No se encontraron productos en las solapas del Google Sheet.');
          }

          merged = this.mergeAllSheetTabsIntoCatalog({ stockLocal, semanal, lunar }, existingCatalog);
        }

        // Purgar productos borrados del Google Sheet y respaldar catálogo exacto en Firebase Firestore
        let cloudSaved = false;
        let prunedCount = 0;
        if (options.saveToFirebase !== false && this.init()) {
          if (merged.sourceMode === 'BASE DE DATOS UNIFICADA' && Array.isArray(merged.catalog) && merged.catalog.length > 0) {
            const validIds = new Set(merged.catalog.map(p => String(p.id).trim()));
            prunedCount = await this.pruneRemovedProductsFromFirebase(validIds);
          }
          const saveRes = await this.saveEntireCatalog(merged.catalog);
          cloudSaved = !!(saveRes && saveRes.success);
        }

        // Actualizar memoria local y localStorage
        this.applyCloudProductsToStockLocal(merged.catalog);
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('elementales_sheets_catalog_last_sync', JSON.stringify({
              timestamp: Date.now(),
              sourceMode: merged.sourceMode || '3_tabs',
              countsByOrigin: merged.countsByOrigin || null,
              stockLocalCount: merged.stockLocalCount,
              semanalCount: merged.semanalCount,
              lunarCount: merged.lunarCount,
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
        console.error('[GoogleSheets] Error sincronizando catálogo unificado:', err);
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

    async deleteOrdersBatch(orderIds) {
      if (!Array.isArray(orderIds) || orderIds.length === 0) {
        return { success: true, count: 0 };
      }
      if (!this.init()) {
        return { success: false, count: 0, error: 'Firebase no inicializado' };
      }
      const docIds = new Set();
      orderIds.forEach(rawId => {
        if (!rawId) return;
        const cleanRaw = String(rawId).trim();
        const docId = this.normalizeDocId({ id: cleanRaw });
        if (cleanRaw) docIds.add(cleanRaw);
        if (docId) {
          docIds.add(docId);
          if (docId.startsWith('ORD-')) docIds.add(docId.replace('ORD-', ''));
          else docIds.add('ORD-' + docId);
        }
      });
      const allIds = Array.from(docIds).filter(Boolean);
      if (allIds.length === 0) return { success: true, count: 0 };

      try {
        const CHUNK_SIZE = 400;
        for (let i = 0; i < allIds.length; i += CHUNK_SIZE) {
          const chunk = allIds.slice(i, i + CHUNK_SIZE);
          const batch = this.db.batch();
          chunk.forEach(id => batch.delete(this.db.collection(COLLECTION_NAME).doc(id)));
          await batch.commit();
        }
        console.log(`[Firebase] ✓ ${orderIds.length} pedidos eliminados en lote de Firestore.`);
        this.emitOrderEvent('orders_deleted_batch', { ids: orderIds });
        return { success: true, count: orderIds.length };
      } catch (err) {
        console.error('[Firebase] Error eliminando pedidos en lote en Firestore:', err);
        return { success: false, count: 0, error: err.message || err };
      }
    },

    // -----------------------------------------------------------------------
    // 5.B LEER PEDIDOS EN VIVO DESDE GOOGLE SHEETS (SOLAPA PEDIDOS - ZERO FIREBASE QUOTA)
    // -----------------------------------------------------------------------
    parsePedidosSheetTimestamp(dateCell, timeStr) {
      const AR_OFFSET_MS = -3 * 60 * 60 * 1000;
      let year = 0, month = 0, day = 0;

      const rawV = dateCell && dateCell.v !== undefined && dateCell.v !== null ? String(dateCell.v) : '';
      const rawF = dateCell && dateCell.f !== undefined && dateCell.f !== null ? String(dateCell.f) : '';
      const mGviz = rawV.match(/^Date\((\d+),(\d+),(\d+)/);
      if (mGviz) {
        year = Number(mGviz[1]);
        month = Number(mGviz[2]); // 0-indexed en gviz
        day = Number(mGviz[3]);
      } else {
        const dStr = (rawF || rawV).trim();
        const mDMY = dStr.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
        if (mDMY) {
          day = Number(mDMY[1]);
          month = Number(mDMY[2]) - 1;
          year = Number(mDMY[3]);
          if (year < 100) year += 2000;
        }
      }

      if (!year) return 0;

      let hour = 12, minute = 0;
      const tClean = String(timeStr || '').trim().toLowerCase();
      const mTime = tClean.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?/);
      if (mTime) {
        hour = Number(mTime[1]);
        minute = Number(mTime[2]);
        const ampm = (mTime[4] || '').replace(/\s+/g, '');
        if (ampm.startsWith('p') && hour < 12) hour += 12;
        if (ampm.startsWith('a') && hour === 12) hour = 0;
      }

      const utcMs = Date.UTC(year, month, day, hour, minute, 0, 0) - AR_OFFSET_MS;
      return isFinite(utcMs) ? utcMs : 0;
    },

    async fetchOrdersFromGoogleSheet(spreadsheetId) {
      const sheetId = String(spreadsheetId || this.spreadsheetId || DEFAULT_SPREADSHEET_ID).trim();
      if (!sheetId) return [];
      try {
        const rows = await this.fetchGvizTable(sheetId, 'PEDIDOS', 'select A,B,C,D,E,F,G,H,I,J,K,L,M,N');
        const parsed = [];
        rows.forEach((row) => {
          const cells = (row && Array.isArray(row.c)) ? row.c : [];
          const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
          const fmt = (i) => (cells[i] && cells[i].f !== undefined && cells[i].f !== null) ? String(cells[i].f) : String(val(i) || '');

          const id = String(val(0) || '').trim();
          const clientName = String(val(3) || '').trim();
          if (!id || id.toLowerCase() === 'id pedido' || !clientName) return;

          const dateStr = fmt(1).trim();
          const timeStr = fmt(2).trim();
          const timestamp = this.parsePedidosSheetTimestamp(cells[1], timeStr) || Date.now();
          const clientPhone = fmt(4).replace(/\.0$/, '').trim();
          const rawChannel = String(val(5) || '').trim().toLowerCase();
          const rawItemsStr = String(val(6) || '').trim();
          const totalItemsNum = this.parseSheetNumber(val(7));
          const totalNum = Math.round(this.parseSheetNumber(val(8)));
          const paymentMethod = String(val(9) || 'Efectivo / Transferencia').trim();
          const status = String(val(10) || 'Pendiente').trim();
          const nodoNombre = String(val(11) || 'Nodo Loma Verde (Escobar)').trim();
          const notes = String(val(12) || '').trim();
          const clientEmail = String(val(13) || '').trim();

          // Normalizar canal / tienda
          let storeType = 'semanal';
          if (rawChannel.includes('mensual') || rawChannel.includes('lunar') || id.toUpperCase().startsWith('LUN-') || id.toUpperCase().startsWith('OLIV-')) {
            storeType = 'mensual';
          } else if (rawChannel.includes('nodo') || rawChannel.includes('mostrador') || id.toUpperCase().startsWith('LOC-')) {
            storeType = 'nodo';
          }

          // Normalizar nodoId
          const nodoLow = nodoNombre.toLowerCase();
          let nodoId = 'nodo-lomaverde';
          if (nodoLow.includes('lucila')) nodoId = 'nodo-lucila';
          else if (nodoLow.includes('zarate') || nodoLow.includes('zárate') || nodoLow.includes('semillero')) nodoId = 'nodo-zarate';

          // Parsear items desde "1x Boniato | 0,65x Tomate | 2x Bolsón..."
          const items = [];
          let countedQty = 0;
          if (rawItemsStr) {
            rawItemsStr.split('|').map(s => s.trim()).filter(Boolean).forEach(seg => {
              const m = seg.match(/^(\d+(?:[.,]\d+)?)\s*x\s*(.+)$/i);
              const parsedQty = m ? parseFloat(m[1].replace(',', '.')) : 1;
              const qty = (isFinite(parsedQty) && parsedQty >= 0) ? (Math.round(parsedQty * 1000) / 1000) : 1;
              const name = m ? m[2].trim() : seg;
              countedQty += qty;
              items.push({
                name,
                qty,
                originalQty: qty,
                price: 0,
                total: 0,
                unit: 'Unidad',
                emoji: storeType === 'semanal' ? '🥦' : '🌾'
              });
            });
          }

          const isSemanal = storeType === 'semanal';
          const subtotal = isSemanal ? Math.round(totalNum / 1.21) : totalNum;
          const managementFee = isSemanal ? Math.max(0, totalNum - subtotal) : 0;

          parsed.push({
            id,
            number: id,
            timestamp,
            updatedAt: timestamp,
            dateStr,
            timeStr,
            clientName,
            clientPhone,
            clientEmail,
            email: clientEmail,
            nodoId,
            nodoNombre,
            paymentMethod,
            status,
            items,
            totalItems: totalItemsNum || countedQty || items.length,
            subtotal,
            managementFeePct: isSemanal ? 21 : 0,
            managementFee,
            communityContribution: managementFee,
            subtotalWithManagement: totalNum,
            total: totalNum,
            notes,
            storeType,
            type: storeType,
            channel: rawChannel || (isSemanal ? 'comprasemanal' : storeType),
            fromGoogleSheet: true,
            syncSource: 'google-sheets-pedidos'
          });
        });

        parsed.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
        console.log(`[GoogleSheets] ✓ ${parsed.length} pedidos leídos en vivo desde solapa PEDIDOS`);
        return parsed;
      } catch (err) {
        console.warn('[GoogleSheets] No se pudo leer solapa PEDIDOS en vivo:', err);
        return [];
      }
    },

    mergeOrdersWithSheetOrders(cloudOrders, sheetOrders, deletedIdsSet) {
      const deleted = deletedIdsSet instanceof Set ? deletedIdsSet : new Set();
      const mergedMap = new Map();

      (Array.isArray(cloudOrders) ? cloudOrders : []).forEach(o => {
        if (!o) return;
        const key = String(o.id || o.number || '').trim();
        if (!key || deleted.has(key)) return;
        mergedMap.set(key, o);
      });

      (Array.isArray(sheetOrders) ? sheetOrders : []).forEach(so => {
        if (!so) return;
        const key = String(so.id || so.number || '').trim();
        if (!key || deleted.has(key)) return;
        if (!mergedMap.has(key) && !mergedMap.has('ORD-' + key) && !mergedMap.has(key.replace(/^ORD-/, ''))) {
          mergedMap.set(key, so);
        }
      });

      const result = Array.from(mergedMap.values());
      result.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
      return result;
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
    _latestCatalogCache: null,

    async saveCatalogSnapshot(products) {
      if (!Array.isArray(products) || products.length === 0) return { success: false };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };
      try {
        const cleaned = products.filter(p => p && p.id).map(p => this.cleanData(p));
        this._latestCatalogCache = cleaned;
        const jsonStr = JSON.stringify(cleaned);
        // Si pesa <= 850 KB entra en 1 solo documento (1 escritura / 1 lectura por visita!)
        const MAX_CHARS = 850000;
        if (jsonStr.length <= MAX_CHARS) {
          await this.db.collection('catalog_snapshots').doc('all').set({
            version: 2,
            chunked: false,
            count: cleaned.length,
            payload: jsonStr,
            updatedAt: Date.now()
          });
        } else {
          const mid = Math.ceil(cleaned.length / 2);
          const p1 = JSON.stringify(cleaned.slice(0, mid));
          const p2 = JSON.stringify(cleaned.slice(mid));
          await this.db.collection('catalog_snapshots').doc('part2').set({
            payload: p2,
            updatedAt: Date.now()
          });
          await this.db.collection('catalog_snapshots').doc('all').set({
            version: 2,
            chunked: true,
            count: cleaned.length,
            payload: p1,
            updatedAt: Date.now()
          });
        }
        console.log(`[Firebase] Snapshot compacto del catálogo guardado (${cleaned.length} productos en 1 doc).`);
        return { success: true, count: cleaned.length };
      } catch (err) {
        console.warn('[Firebase] Error guardando snapshot compacto del catálogo:', err);
        return { success: false, error: err.message || err };
      }
    },

    async saveProduct(product) {
      if (!product || !product.id) return { success: false, error: 'Producto inválido' };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };
      const docId = String(product.id).trim();
      try {
        const payload = this.cleanData({ ...product, id: docId, updatedAt: Date.now() });
        // Actualizar también el snapshot compacto para que las tiendas lean 1 solo doc
        let baseList = Array.isArray(this._latestCatalogCache) ? [...this._latestCatalogCache] : null;
        if (!baseList && typeof localStorage !== 'undefined') {
          try {
            const raw = localStorage.getItem('elementales_master_catalog_v2');
            if (raw) baseList = JSON.parse(raw);
          } catch (e) {}
        }
        if (Array.isArray(baseList) && baseList.length > 0) {
          const idx = baseList.findIndex(p => p && String(p.id) === docId);
          if (idx >= 0) baseList[idx] = payload;
          else baseList.unshift(payload);
          await this.saveCatalogSnapshot(baseList);
        } else {
          await this.db.collection('productos').doc(docId).set(payload, { merge: true });
        }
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
      // Guardar todo el catálogo en 1 solo documento snapshot (ahorra 99.8% de cuota Firestore)
      return await this.saveCatalogSnapshot(products);
    },

    async deleteProduct(productId) {
      if (!productId) return false;
      if (!this.init()) return false;
      const docId = String(productId).trim();
      try {
        if (Array.isArray(this._latestCatalogCache)) {
          const next = this._latestCatalogCache.filter(p => p && String(p.id) !== docId);
          await this.saveCatalogSnapshot(next);
        }
        this.db.collection('productos').doc(docId).delete().catch(() => {});
        console.log(`[Firebase] Producto ${docId} eliminado de Firestore.`);
        return true;
      } catch (err) {
        console.error(`[Firebase] Error eliminando producto ${docId}:`, err);
        return false;
      }
    },

    async deleteProductsBatch(productIds) {
      if (!Array.isArray(productIds) || productIds.length === 0) {
        return { success: true, count: 0 };
      }
      if (!this.init()) {
        return { success: false, count: 0, error: 'Firebase no inicializado' };
      }
      const uniqueIds = Array.from(new Set(productIds.map(id => String(id || '').trim()).filter(Boolean)));
      if (uniqueIds.length === 0) return { success: true, count: 0 };
      try {
        const CHUNK_SIZE = 400;
        let deletedCount = 0;
        for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
          const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
          const batch = this.db.batch();
          chunk.forEach(docId => {
            batch.delete(this.db.collection('productos').doc(docId));
            deletedCount++;
          });
          await batch.commit();
        }
        console.log(`[Firebase] ${deletedCount} productos eliminados en lote de Firestore.`);
        return { success: true, count: deletedCount };
      } catch (err) {
        console.error('[Firebase] Error eliminando productos en lote:', err);
        return { success: false, count: 0, error: err.message || err };
      }
    },

    async saveProductsBatch(productsList) {
      if (!Array.isArray(productsList) || productsList.length === 0) {
        return { success: true, count: 0 };
      }
      if (!this.init()) {
        return { success: false, count: 0, error: 'Firebase no inicializado' };
      }
      try {
        const CHUNK_SIZE = 350;
        let savedCount = 0;
        for (let i = 0; i < productsList.length; i += CHUNK_SIZE) {
          const chunk = productsList.slice(i, i + CHUNK_SIZE);
          const batch = this.db.batch();
          chunk.forEach(p => {
            if (!p || !p.id) return;
            const docRef = this.db.collection('productos').doc(String(p.id).trim());
            const payload = this.cleanData({ ...p, updatedAt: Date.now() });
            batch.set(docRef, payload, { merge: true });
            savedCount++;
          });
          await batch.commit();
        }
        console.log(`[Firebase] ${savedCount} productos actualizados en lote en Firestore.`);
        return { success: true, count: savedCount };
      } catch (err) {
        console.error('[Firebase] Error guardando productos en lote:', err);
        return { success: false, count: 0, error: err.message || err };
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
        // 1. Leer primero el snapshot compacto (1 sola lectura en lugar de 700!)
        const snapDoc = await this.db.collection('catalog_snapshots').doc('all').get();
        if (snapDoc.exists) {
          const data = snapDoc.data() || {};
          let prods = data.payload ? JSON.parse(data.payload) : [];
          if (data.chunked) {
            const p2Doc = await this.db.collection('catalog_snapshots').doc('part2').get();
            if (p2Doc.exists && p2Doc.data().payload) {
              prods = prods.concat(JSON.parse(p2Doc.data().payload));
            }
          }
          prods.forEach(prod => {
            this.sanitizeProductImage(prod);
            this.sanitizeProductTaxonomy(prod);
          });
          this._latestCatalogCache = prods;
          return prods;
        }
        // 2. Migración única si todavía no existe el snapshot compacto
        const snap = await this.db.collection('productos').get();
        const prods = [];
        snap.forEach(doc => {
          const prod = { id: doc.id, ...doc.data() };
          this.sanitizeProductImage(prod);
          this.sanitizeProductTaxonomy(prod);
          prods.push(prod);
        });
        if (prods.length > 0) {
          this._latestCatalogCache = prods;
          this.saveCatalogSnapshot(prods).catch(() => {});
        }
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
        // Escuchar 1 SOLO documento (catalog_snapshots/all) en vez de 700 documentos sueltos.
        // Reduce el consumo de cuota gratuita de Firebase en un 99.8% (de 700 lecturas a 1 lectura por visita).
        return this.db.collection('catalog_snapshots').doc('all').onSnapshot(async (snapDoc) => {
          try {
            if (snapDoc.exists) {
              const data = snapDoc.data() || {};
              let prods = data.payload ? JSON.parse(data.payload) : [];
              if (data.chunked) {
                const p2Doc = await this.db.collection('catalog_snapshots').doc('part2').get();
                if (p2Doc.exists && p2Doc.data().payload) {
                  prods = prods.concat(JSON.parse(p2Doc.data().payload));
                }
              }
              prods.forEach(prod => {
                this.sanitizeProductImage(prod);
                this.sanitizeProductTaxonomy(prod);
              });
              this._latestCatalogCache = prods;
              if (typeof onUpdateCallback === 'function') onUpdateCallback(prods);
              return;
            }
            // Primera vez antes de migrar: leer colección productos 1 sola vez y crear snapshot compacto
            const prods = await this.getAllProducts();
            if (typeof onUpdateCallback === 'function') onUpdateCallback(prods);
          } catch (innerErr) {
            console.warn('[Firebase] Error procesando snapshot del catálogo:', innerErr);
          }
        }, err => {
          console.warn('[Firebase] Error escuchando snapshot del catálogo:', err);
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
    // 8.D SINCRONIZACIÓN DE NODOS (SOLAPA "NODOS" GOOGLE SHEETS <-> FIRESTORE)
    // -----------------------------------------------------------------------
    async fetchNodesFromGoogleSheet(spreadsheetId) {
      const sheetId = spreadsheetId || '1DgNJUNT3HiWlExjDQiVtIMVhQgp4GdWIvFi3qZrTFi8';
      const rows = await this.fetchGvizTable(sheetId, 'NODOS', 'select A,B,C,D,E,F,G,H,I,J');
      const parsed = [];
      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? String(cells[i].v).trim() : '';
        const id = val(0);
        const name = val(2);
        if (!id || !name || id.toLowerCase() === 'id nodo' || name.toLowerCase() === 'nombre') return;
        const slug = val(1) || id.replace(/^nodo-/, '');
        const zone = val(3) || name;
        const address = val(4) || '';
        const time = val(5) || '';
        const phone = val(6) || '5491127452476';
        const guardian = val(7) || 'Equipo Elementales';
        const modsRaw = val(8);
        const stateRaw = val(9) || 'Activo';
        const isPaused = this.isSheetStatePaused(stateRaw);
        const isLucila = id.includes('lucila') || slug.includes('lucila');
        const isZarate = id.includes('zarate') || slug.includes('zarate') || name.toLowerCase().includes('zarate') || name.toLowerCase().includes('semillero');
        parsed.push({
          id,
          slug,
          name,
          shortName: name.replace(/^Nodo\s+/i, '').trim(),
          zone,
          location: address ? `${address} (${zone})` : zone,
          address,
          time,
          deliveryDate: time,
          phone,
          guardian,
          modalidades: modsRaw ? modsRaw.split(',').map(s => s.trim()).filter(Boolean) : ['Tienda Local', 'Compra Semanal', 'Compra Lunar'],
          badge: isPaused ? 'Pausado' : '● Sede Activa',
          badgeColor: isPaused ? 'stone' : 'emerald',
          icon: isLucila ? '🏡' : (isZarate ? '✨' : '🌿'),
          desc: isLucila
            ? 'Espacio Comunitario Elementales La Lucila · Vicente López.'
            : (isZarate
              ? 'Nodo Comunitario Semillero Galáctico Zárate · Compras colectivas agroecológicas y entregas comunitarias.'
              : 'Red Comunitaria Loma Verde · Tienda local, compra semanal y compras comunitarias.'),
          enabled: !isPaused,
          estadoSheet: isPaused ? 'Pausado' : 'Activo',
          sheetRow: idx + 2,
          syncSource: 'google_sheet_nodos'
        });
      });
      return parsed;
    },

    async saveAllNodes(nodes) {
      if (!Array.isArray(nodes) || nodes.length === 0) return { success: false };
      if (!this.init()) return { success: false, error: 'Firebase no listo' };
      try {
        const batch = this.db.batch();
        const activeIds = new Set();
        nodes.forEach(n => {
          if (!n || !n.id) return;
          const docId = String(n.id).trim();
          activeIds.add(docId);
          batch.set(this.db.collection('nodos').doc(docId), this.cleanData({ ...n, updatedAt: Date.now() }), { merge: true });
        });
        // Limpiar nodos viejos que ya no estén activos (ej. nodo-cooperativa, nodo-central, nodo-maschwitz)
        const existingSnap = await this.db.collection('nodos').get();
        existingSnap.forEach(doc => {
          if (!activeIds.has(doc.id)) {
            batch.delete(doc.ref);
          }
        });
        await batch.commit();
        return { success: true, count: activeIds.size };
      } catch (err) {
        console.error('[Firebase] Error guardando nodos en Firestore:', err);
        return { success: false, error: err.message || err };
      }
    },

    listenToNodes(onUpdateCallback, onErrorCallback) {
      if (!this.init()) {
        setTimeout(() => this.listenToNodes(onUpdateCallback, onErrorCallback), 800);
        return null;
      }
      try {
        return this.db.collection('nodos').onSnapshot(snap => {
          const list = [];
          snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
          if (typeof onUpdateCallback === 'function') onUpdateCallback(list);
        }, err => {
          console.warn('[Firebase] Error escuchando nodos:', err);
          if (typeof onErrorCallback === 'function') onErrorCallback(err);
        });
      } catch (err) {
        console.error('[Firebase] Excepción al suscribir nodos:', err);
        return null;
      }
    },

    async syncNodesFromGoogleSheet(spreadsheetId) {
      try {
        const sheetNodes = await this.fetchNodesFromGoogleSheet(spreadsheetId);
        if (!Array.isArray(sheetNodes) || sheetNodes.length === 0) {
          return { success: false, count: 0 };
        }
        if (this.init()) {
          await this.saveAllNodes(sheetNodes);
        }
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('elementales_lunar_nodos_v1', JSON.stringify(sheetNodes));
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('elementales_nodes_updated', { detail: sheetNodes }));
          }
        } catch (e) {}
        return { success: true, count: sheetNodes.length, nodes: sheetNodes };
      } catch (err) {
        console.warn('[Firebase] Error sincronizando nodos desde Google Sheets:', err);
        return { success: false, error: err.message || err };
      }
    },

    // -----------------------------------------------------------------------
    // 8.D CONTABILIDAD Y GESTIÓN ECONÓMICA (FIRESTORE + GOOGLE SHEETS CONTABILIDAD)
    // -----------------------------------------------------------------------
    async saveAccountingMovement(movement) {
      if (!movement) return { success: false, error: 'Movimiento vacío' };
      const movId = String(movement.id || ('MOV-' + Date.now().toString(36).toUpperCase())).trim();
      const payload = this.cleanData({
        ...movement,
        id: movId,
        updatedAt: Date.now(),
        createdAt: Number(movement.createdAt || Date.now())
      });

      // 1. Enviar al Webhook de Google Sheets (CONTABILIDAD) en paralelo
      const webhookUrl = this.sheetsWebhookUrl || DEFAULT_SHEETS_WEBHOOK_URL;
      const sheetPromise = (webhookUrl && webhookUrl.startsWith('http'))
        ? fetch(webhookUrl, {
            method: 'POST',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'upsert_accounting_movement', movement: payload })
          }).then(async r => {
            try { return JSON.parse(await r.text()); } catch (e) { return null; }
          }).catch(() => null)
        : Promise.resolve(null);

      // 2. Guardar en Firestore colección 'contabilidad'
      let cloudSaved = false;
      if (this.init() && this.db) {
        try {
          await this.db.collection('contabilidad').doc(movId).set(payload, { merge: true });
          cloudSaved = true;
        } catch (err) {
          console.warn('[Contabilidad] Error guardando movimiento en Firestore:', err);
        }
      }
      const sheetRes = await Promise.race([sheetPromise, new Promise(r => setTimeout(() => r(null), 3500))]);
      return {
        success: cloudSaved || Boolean(sheetRes && sheetRes.result === 'success'),
        id: movId,
        cloudSaved,
        sheetSynced: Boolean(sheetRes && sheetRes.result === 'success'),
        movement: payload
      };
    },

    async deleteAccountingMovement(movementId, existingMovement) {
      const movId = String(movementId || '').trim();
      if (!movId) return { success: false };
      if (this.init() && this.db) {
        try {
          await this.db.collection('contabilidad').doc(movId).delete();
        } catch (err) {
          console.warn('[Contabilidad] Error eliminando en Firestore:', err);
        }
      }
      if (existingMovement) {
        const webhookUrl = this.sheetsWebhookUrl || DEFAULT_SHEETS_WEBHOOK_URL;
        if (webhookUrl && webhookUrl.startsWith('http')) {
          fetch(webhookUrl, {
            method: 'POST',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'upsert_accounting_movement',
              movement: { ...existingMovement, id: movId, estado: 'Anulado' }
            })
          }).catch(() => {});
        }
      }
      return { success: true };
    },

    listenToAccountingMovements(onUpdateCallback, onErrorCallback) {
      if (!this.init() || !this.db) return null;
      try {
        return this.db.collection('contabilidad').onSnapshot(snap => {
          const list = [];
          snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
          list.sort((a, b) => String(b.isoDate || '').localeCompare(String(a.isoDate || '')) || (Number(b.createdAt || 0) - Number(a.createdAt || 0)));
          if (typeof onUpdateCallback === 'function') onUpdateCallback(list);
        }, err => {
          console.warn('[Contabilidad] Error escuchando movimientos:', err);
          if (typeof onErrorCallback === 'function') onErrorCallback(err);
        });
      } catch (err) {
        console.warn('[Contabilidad] Excepción suscribiendo movimientos:', err);
        return null;
      }
    },

    async syncAllAccountingToSheetsWebhook(movements) {
      if (!Array.isArray(movements) || movements.length === 0) {
        return { success: false, error: 'No hay movimientos contables para sincronizar.' };
      }
      const webhookUrl = this.sheetsWebhookUrl || DEFAULT_SHEETS_WEBHOOK_URL;
      if (!webhookUrl || !webhookUrl.startsWith('http')) {
        return { success: false, error: 'No hay URL de Webhook configurada.' };
      }
      try {
        const resp = await fetch(webhookUrl, {
          method: 'POST',
          redirect: 'follow',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'sync_all_accounting', movements: movements.map(m => this.cleanData(m)) })
        });
        const raw = await resp.text();
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
        if (!resp.ok || !parsed || parsed.result !== 'success' || !parsed.data || parsed.data.sheet !== 'CONTABILIDAD') {
          return {
            success: false,
            error: 'Actualizá el Código Apps Script (Extensiones → Apps Script → pegar código nuevo → Implementar → Nueva versión) para habilitar la escritura automática en CONTABILIDAD.'
          };
        }
        return { success: true, data: parsed.data };
      } catch (err) {
        return { success: false, error: err.message || String(err) };
      }
    },

    async fetchAccountingFromGoogleSheet(spreadsheetId) {
      const rows = await this.fetchGvizTable(spreadsheetId, 'CONTABILIDAD', 'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P');
      const list = [];
      rows.forEach((row) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const id = String(val(0) || '').trim();
        const isoDate = String(val(1) || '').trim();
        if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return;
        list.push({
          id,
          isoDate,
          dateAr: String(val(2) || '').trim(),
          timeStr: String(val(3) || '').trim(),
          tipo: String(val(4) || 'Ingreso').trim(),
          canal: String(val(5) || '').trim(),
          categoria: String(val(6) || '').trim(),
          contraparte: String(val(7) || '').trim(),
          concepto: String(val(8) || '').trim(),
          medioPago: String(val(9) || '').trim(),
          ingreso: this.parseSheetNumber(val(10)),
          egreso: this.parseSheetNumber(val(11)),
          gestion: this.parseSheetNumber(val(12)),
          nodo: String(val(13) || '').trim(),
          estado: String(val(14) || '').trim(),
          notas: String(val(15) || '').trim(),
          _fromSheet: true
        });
      });
      return list;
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
