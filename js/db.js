// =========================================================================
// ELEMENTALES COMUNIDAD - BASE DE DATOS Y GESTIÓN DE SESIONES UNIFICADA
// =========================================================================
// Arquitectura de persistencia para Pedidos, Círculos, Cajones y Sesiones:
// 1. Sesión de Visitante (Vecino invitado que pide por link de WhatsApp)
// 2. Sesión de Miembro / Socio (Integrante de la red con código y perfil)
// 3. Sesión de Administrador / Gestor (Control y visualización de toda la red)
//
// Soporte dual:
// - Servidor local / producción REST API (/api/...)
// - Almacenamiento local indexado para funcionamiento offline / GitHub Pages

const ElementalesDB = {
  KEYS: {
    SESSION: 'elementales_session_v1',
    USERS: 'elementales_users_v1',
    ORDERS: 'elementales_orders_db_v1',
    CIRCULOS: 'elementales_circulos',
    SHARES: 'elementales_cajones_compartidos',
    DB_INITIALIZED: 'elementales_db_init_v1'
  },

  apiBase: '', // Rutas relativas /api/...

  // -----------------------------------------------------------------------
  // 1. GESTIÓN DE SESIONES DE USUARIOS (Visitante, Socio, Admin)
  // -----------------------------------------------------------------------
  getSession() {
    try {
      const raw = localStorage.getItem(this.KEYS.SESSION);
      if (raw) {
        const sess = JSON.parse(raw);
        if (sess && sess.sessionId) return sess;
      }
    } catch (e) {
      console.warn('Error leyendo sesión:', e);
    }

    // Si no existe, inicializar sesión de Visitante por defecto
    const newSession = {
      sessionId: 'vis-' + Date.now().toString(36) + '-' + Math.random().toString(36).substr(2, 4),
      role: 'visitante', // 'visitante' | 'socio' | 'admin'
      userName: (typeof localStorage !== 'undefined' ? (localStorage.getItem('elementales_user_name') || '') : ''),
      userPhone: (typeof localStorage !== 'undefined' ? (localStorage.getItem('elementales_user_phone') || '') : ''),
      userEmail: '',
      userCode: '',
      plan: 'libre',
      createdAt: new Date().toISOString(),
      lastActive: new Date().toISOString(),
      pedidos: []
    };

    this.saveSession(newSession);
    return newSession;
  },

  saveSession(session) {
    if (!session) return;
    session.lastActive = new Date().toISOString();
    try {
      localStorage.setItem(this.KEYS.SESSION, JSON.stringify(session));
      // Sincronizar en variables clave de AppState si está disponible
      if (typeof AppState !== 'undefined') {
        if (session.userName) AppState.userName = session.userName;
        if (session.userPhone) AppState.userPhone = session.userPhone;
        if (session.role) AppState.userRole = session.role;
      }
      this.syncToServer('sessions', session);
    } catch (e) {
      console.error('Error guardando sesión:', e);
    }
  },

  setUserName(name) {
    if (!name) return;
    const clean = name.trim();
    const sess = this.getSession();
    sess.userName = clean;
    localStorage.setItem('elementales_user_name', clean);
    this.saveSession(sess);
  },

  setUserPhone(phone) {
    if (!phone) return;
    const clean = phone.trim();
    const sess = this.getSession();
    sess.userPhone = clean;
    localStorage.setItem('elementales_user_phone', clean);
    this.saveSession(sess);
  },

  setUserNode(nodeId, userCode) {
    if (!nodeId) return;
    const clean = nodeId.trim();
    const sess = this.getSession();
    sess.preferredNode = clean;
    localStorage.setItem('elementales_active_node', clean);
    localStorage.setItem('elementales_preferred_node', clean);
    this.saveSession(sess);

    // Persistir el nodo también en el registro permanente del usuario en la base de datos
    const targetCode = userCode || sess.userCode || localStorage.getItem('elementales_access_code') || sessionStorage.getItem('elementales_access_word');
    if (targetCode) {
      const cleanTarget = String(targetCode).trim().toLowerCase().replace(/^@/, '');
      const users = this.getAllUsers();
      const u = users.find(x => {
        const c = String(x.code || x.userCode || '').trim().toLowerCase().replace(/^@/, '');
        return c === cleanTarget;
      });
      if (u) {
        u.node = clean;
        try {
          localStorage.setItem(this.KEYS.USERS, JSON.stringify(users));
        } catch (e) {}
        this.syncToServer('users', u);
        try {
          if (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.saveUser) {
            ElementalesFirebase.saveUser(u);
          }
        } catch (eFb) {}
      }
    }
  },

  updateUserNode(code, nodeId) {
    return this.setUserNode(nodeId, code);
  },

  loginAsSocio(socioData) {
    const sess = this.getSession();
    sess.role = 'socio';
    sess.userCode = socioData.codigo || 'SOC-' + Date.now().toString(36).toUpperCase();
    sess.userName = socioData.nombre || sess.userName;
    sess.userEmail = socioData.email || '';
    sess.userPhone = socioData.telefono || sess.userPhone;
    sess.userAddress = socioData.direccion || '';
    sess.plan = socioData.plan || 'plan-raices';
    sess.labor = socioData.labor || '';
    sess.lastActive = new Date().toISOString();
    this.saveSession(sess);
    return sess;
  },

  loginAsAdmin(pin) {
    // Verificación de credencial de Gestor / Admin (PIN barrial o PIN maestro)
    if (pin === '1234' || pin === '2026') {
      const sess = this.getSession();
      sess.role = 'admin';
      sess.isAdmin = true;
      sess.userName = sess.userName || 'Administrador Loma Verde';
      this.saveSession(sess);
      sessionStorage.setItem('elementales_gestor_auth', 'true');
      return { success: true, session: sess };
    }
    return { success: false, error: 'PIN incorrecto' };
  },

  logoutSession() {
    localStorage.removeItem(this.KEYS.SESSION);
    sessionStorage.removeItem('elementales_gestor_auth');
    return this.getSession();
  },

  // -----------------------------------------------------------------------
  // 2. GESTIÓN CENTRALIZADA DE PEDIDOS (Orders Store)
  // -----------------------------------------------------------------------
  getAllOrders() {
    try {
      const raw = localStorage.getItem(this.KEYS.ORDERS) || localStorage.getItem('elementales_orders');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error('Error cargando pedidos:', e);
    }
    return [];
  },

  saveOrder(order) {
    if (!order) return;
    const orders = this.getAllOrders();
    const sess = this.getSession();

    // Enriquecer el pedido con los datos de sesión y usuario real
    order.sessionId = sess.sessionId;
    order.userRole = sess.role;
    if (!order.clientName || order.clientName === 'Vecin@' || order.clientName === 'Cliente de Feria') {
      if (sess.userName) order.clientName = sess.userName;
    }
    if (!order.clientPhone && sess.userPhone) {
      order.clientPhone = sess.userPhone;
    }

    // Registrar en lista general de pedidos
    const existingIdx = orders.findIndex(o => o.id === order.id);
    if (existingIdx >= 0) {
      orders[existingIdx] = order;
    } else {
      orders.unshift(order);
    }

    try {
      localStorage.setItem(this.KEYS.ORDERS, JSON.stringify(orders));
      localStorage.setItem('elementales_orders', JSON.stringify(orders));
    } catch (e) {}

    // Asociar a la sesión actual
    if (!sess.pedidos) sess.pedidos = [];
    if (!sess.pedidos.includes(order.id)) {
      sess.pedidos.unshift(order.id);
      this.saveSession(sess);
    }

    // Sincronizar en servidor local si hay API disponible (guarda en elementales_db.json y Excel)
    this.syncToServer('orders', order);

    // Sincronizar en tiempo real con Google Sheets Webhook (Apps Script) si está configurado
    try {
      this.syncOrderToGoogleSheets(order);
    } catch (eSheets) {
      console.warn('Error sincronizando con Google Sheets:', eSheets);
    }

    // Sincronizar en tiempo real con Firebase Firestore
    try {
      if (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.saveOrder) {
        ElementalesFirebase.saveOrder(order);
      }
    } catch (eFirebase) {
      console.warn('Error sincronizando con Firebase:', eFirebase);
    }

    return order;
  },

  deleteOrder(orderId) {
    if (!orderId) return;
    const cleanId = String(orderId);
    let orders = this.getAllOrders();
    orders = orders.filter(o => String(o.id) !== cleanId && String(o.number) !== cleanId);
    try {
      localStorage.setItem(this.KEYS.ORDERS, JSON.stringify(orders));
      localStorage.setItem('elementales_orders', JSON.stringify(orders));
    } catch (e) {}

    // Sincronizar borrado en servidor local y Excel
    this.syncToServer('delete-order', { id: cleanId });

    try {
      if (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.deleteOrder) {
        ElementalesFirebase.deleteOrder(cleanId);
      }
    } catch (eFirebase) {}
  },

  getOrdersForUser(sessionIdOrName) {
    const orders = this.getAllOrders();
    const q = String(sessionIdOrName || '').toLowerCase().trim();
    return orders.filter(o => 
      (o.sessionId && o.sessionId === sessionIdOrName) ||
      (o.clientName && o.clientName.toLowerCase().includes(q))
    );
  },

  getOrdersForCircle(circleId) {
    const orders = this.getAllOrders();
    return orders.filter(o => o.circuloId === circleId);
  },

  // -----------------------------------------------------------------------
  // 2.B REGISTRO DE USUARIOS Y CÓDIGOS ÚNICOS IRREPETIBLES
  // -----------------------------------------------------------------------
  getAllUsers() {
    try {
      const raw = localStorage.getItem(this.KEYS.USERS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error('Error cargando usuarios:', e);
    }
    return [];
  },

  findUserByCode(code) {
    if (!code) return null;
    const clean = String(code).trim().toLowerCase();
    const users = this.getAllUsers();
    return users.find(u => {
      const uCode = String(u.code || u.userCode || '').trim().toLowerCase();
      return uCode === clean;
    }) || null;
  },

  isCodeAvailable(code) {
    if (!code) return false;
    const clean = String(code).trim().toLowerCase();
    const reserved = ['admin', 'gestor', 'visitante', 'root', 'elementales', 'nodo', 'lomaverde', 'api'];
    if (reserved.includes(clean)) return false;
    return !this.findUserByCode(clean);
  },

  registerUser(userData) {
    if (!userData || !userData.code) return { success: false, error: 'Por favor ingresá un código único.' };
    const cleanCode = String(userData.code).trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (cleanCode.length < 3) {
      return { success: false, error: 'El código debe tener al menos 3 caracteres.' };
    }
    if (!this.isCodeAvailable(cleanCode)) {
      return { success: false, error: 'Este código ya está registrado. Por favor elegí otro código único.' };
    }

    const users = this.getAllUsers();
    const newUser = {
      code: cleanCode,
      name: (userData.name || '').trim() || cleanCode,
      phone: (userData.phone || '').trim(),
      node: (userData.node || '').trim() || 'nodo-lomaverde',
      role: 'socio',
      createdAt: new Date().toISOString()
    };

    users.unshift(newUser);
    try {
      localStorage.setItem(this.KEYS.USERS, JSON.stringify(users));
    } catch (e) {}

    // Actualizar sesión activa
    const sess = this.getSession();
    sess.role = 'socio';
    sess.userCode = newUser.code;
    sess.userName = newUser.name;
    sess.userPhone = newUser.phone;
    if (newUser.node) {
      sess.preferredNode = newUser.node;
      localStorage.setItem('elementales_active_node', newUser.node);
      localStorage.setItem('elementales_preferred_node', newUser.node);
    }
    this.saveSession(sess);

    localStorage.setItem('elementales_user_name', sess.userName);
    localStorage.setItem('elementales_access_code', newUser.code);

    this.syncToServer('users', newUser);
    try {
      if (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.saveUser) {
        ElementalesFirebase.saveUser(newUser);
      }
    } catch (eFb) {
      console.warn('Error guardando usuario en Firebase:', eFb);
    }
    return { success: true, user: newUser };
  },

  getUserName() {
    const sess = this.getSession();
    return sess.userName || localStorage.getItem('elementales_user_name') || '';
  },

  getUserCode() {
    const sess = this.getSession();
    return sess.userCode || localStorage.getItem('elementales_access_code') || '';
  },

  // -----------------------------------------------------------------------
  // 3. PERSISTENCIA DE CAJONES COMPARTIDOS Y CÍRCULOS
  // -----------------------------------------------------------------------
  saveShare(share) {
    if (!share) return;
    this.syncToServer('shares', share);
  },

  saveCircle(circle) {
    if (!circle) return;
    this.syncToServer('circulos', circle);
  },

  // -----------------------------------------------------------------------
  // 4. SINCRONIZACIÓN CON BACKEND REST API (/api/...)
  // -----------------------------------------------------------------------
  async syncToServer(endpoint, data) {
    try {
      if (typeof window === 'undefined' || !window.fetch) return;
      const res = await fetch(`${this.apiBase}/api/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      // Servidor no disponible (ej. GitHub Pages estático o sin conexión), se mantiene local
    }
  },

  async fetchFromServer() {
    try {
      if (typeof window === 'undefined' || !window.fetch) return false;
      const res = await fetch(`${this.apiBase}/api/db`);
      if (res.ok) {
        const data = await res.json();
        if (data.orders && Array.isArray(data.orders)) {
          localStorage.setItem(this.KEYS.ORDERS, JSON.stringify(data.orders));
          localStorage.setItem('elementales_orders', JSON.stringify(data.orders));
        }
        if (data.circulos && Array.isArray(data.circulos)) {
          localStorage.setItem(this.KEYS.CIRCULOS, JSON.stringify(data.circulos));
        }
        if (data.shares && Array.isArray(data.shares)) {
          localStorage.setItem(this.KEYS.SHARES, JSON.stringify(data.shares));
        }
        if (data.catalogo_stock_local && Array.isArray(data.catalogo_stock_local)) {
          localStorage.setItem('elementales_stock_local_db', JSON.stringify(data.catalogo_stock_local));
        }
        return true;
      }
    } catch (e) {
      return false;
    }
  },

  // -----------------------------------------------------------------------
  // 5. CATÁLOGO STOCK LOCAL & GESTIÓN DE MODALIDAD (Semanal, Mensual, Local)
  // -----------------------------------------------------------------------
  getStockLocalCatalog() {
    try {
      const raw = localStorage.getItem('elementales_master_catalog_v2') || localStorage.getItem('elementales_stock_local_db');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    if (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS)) {
      return STOCK_LOCAL_PRODUCTS;
    }
    return [];
  },

  setProductStoreMode(productId, mode) {
    // mode: 'semanal' | 'mensual' | 'local' | 'todas'
    let catalog = this.getStockLocalCatalog();
    const prod = catalog.find(p => p.id === productId);
    if (prod) {
      prod.mostrarEn = mode;
      prod.tipoCompra = mode;
      if (mode === 'todas') {
        prod.stores = ['semanal', 'mensual', 'nodo'];
      } else {
        prod.stores = [mode === 'local' ? 'nodo' : mode];
      }
      prod.inSemanal = prod.stores.includes('semanal');
      prod.inMensual = prod.stores.includes('mensual');
      prod.inNodo = prod.stores.includes('nodo');
      localStorage.setItem('elementales_master_catalog_v2', JSON.stringify(catalog));
      localStorage.setItem('elementales_stock_local_db', JSON.stringify(catalog));
      window.dispatchEvent(new CustomEvent('elementales_catalog_updated', { detail: catalog }));
    }
  },

  // -----------------------------------------------------------------------
  // 6. SINCRONIZACIÓN CON EXCEL LOCAL Y GOOGLE SHEETS EN LA NUBE
  // -----------------------------------------------------------------------
  DEFAULT_SHEETS_WEBHOOK_URL: 'https://script.google.com/macros/s/AKfycbzDpQ5gMUa_n36gsTSxY9UUaNw63tUHxWCNsCHohakbeneQIaR8qRSUJgbf8wEJxvo/exec',

  getSheetsWebhookUrl() {
    return (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.sheetsWebhookUrl) ||
           localStorage.getItem('elementales_sheets_webhook_url') || 
           (window.ELEMENTALES_CONFIG && window.ELEMENTALES_CONFIG.sheetsWebhookUrl) || 
           this.DEFAULT_SHEETS_WEBHOOK_URL;
  },

  setSheetsWebhookUrl(url) {
    const clean = (url || '').trim();
    if (!clean) {
      localStorage.removeItem('elementales_sheets_webhook_url');
    } else {
      localStorage.setItem('elementales_sheets_webhook_url', clean);
    }
    if (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.saveSheetsWebhookConfig) {
      ElementalesFirebase.saveSheetsWebhookConfig(clean, '1DgNJUNT3HiWlExjDQiVtIMVhQgp4GdWIvFi3qZrTFi8');
    }
  },

  async syncOrderToGoogleSheets(order) {
    if (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.syncOrderToSheetsWebhook) {
      return await ElementalesFirebase.syncOrderToSheetsWebhook(order);
    }
    const webhookUrl = this.getSheetsWebhookUrl();
    if (!webhookUrl || !webhookUrl.startsWith('http')) return false;

    try {
      await fetch(webhookUrl, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(order)
      });
      return true;
    } catch (e) {
      console.warn('[ElementalesDB] Error enviando a Google Sheets:', e);
      return false;
    }
  },

  async syncExcelLocal() {
    try {
      const res = await fetch(`${this.apiBase}/api/sync-excel`);
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      return { success: false, error: 'Servidor local no disponible' };
    }
    return { success: false, error: 'Error de respuesta del servidor' };
  },

  // Inicialización y limpieza de datos ficticios antiguos
  init() {
    // Si el nombre guardado es el antiguo ficticio "Lucía Gómez", limpiarlo para permitir nombres reales
    const savedName = localStorage.getItem('elementales_user_name');
    if (savedName === 'Lucía Gómez') {
      localStorage.removeItem('elementales_user_name');
      localStorage.removeItem('elementales_user_email');
    }
    this.getSession();
    this.fetchFromServer();
  }
};

// Auto-inicializar base de datos
if (typeof window !== 'undefined') {
  ElementalesDB.init();
}

// Auto-sincronización de usuarios registrados desde Firebase Cloud Firestore
if (typeof window !== 'undefined') {
  window.ElementalesDB = ElementalesDB;
  const startUsersCloudSync = () => {
    if (typeof ElementalesFirebase !== 'undefined' && ElementalesFirebase.listenToUsers) {
      ElementalesFirebase.listenToUsers((cloudUsers) => {
        if (!Array.isArray(cloudUsers)) return;
        try {
          const localUsers = ElementalesDB.getAllUsers();
          const map = new Map();
          localUsers.forEach(u => {
            const k = String(u.code || u.userCode || '').trim().toLowerCase();
            if (k) map.set(k, u);
          });
          cloudUsers.forEach(u => {
            const k = String(u.code || '').trim().toLowerCase();
            if (k) map.set(k, u);
          });
          const merged = Array.from(map.values());
          localStorage.setItem(ElementalesDB.KEYS.USERS, JSON.stringify(merged));
          window.dispatchEvent(new CustomEvent('elementales:usersUpdated', { detail: merged }));
        } catch (e) {}
      });
    } else {
      setTimeout(startUsersCloudSync, 700);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(startUsersCloudSync, 200));
  } else {
    setTimeout(startUsersCloudSync, 200);
  }
}
