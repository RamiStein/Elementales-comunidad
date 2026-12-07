// =========================================================================
// VRDE CLUB x ELEMENTALES - SINCRONIZACIÓN FEDERADA DE NODO (PROVIDER_ID: 1)
// =========================================================================
// Este módulo conecta a Elementales (Nodo Loma Verde / Red Fractal) con la
// plataforma central VRDE Club (vrde.club).
//
// Funcionalidades:
// 1. Prestación de servicios de compras colectivas (Proveedor ID 1).
// 2. Traer compras abiertas centrales (Compra Lunar, Compra Semanal).
// 3. Traer y proponer compras abiertas de nodos comunitarios (ej. Frutillas Loma Verde,
//    Verdura de huerta Maschwitz, Cítricos del Delta).
// 4. Curación de catálogo: el nodo selecciona qué alimentos publica a su comunidad.
// =========================================================================

const VrdeSync = {
  CONFIG: {
    apiUrl: 'https://vrde.club',
    providerId: 1, // Sincronizado con VITE_PROVIDER_ID=1 de VRDE Club
    nodeId: 'nodo-lomaverde',
    nodeName: 'Loma Verde (Escobar)',
    storageKey: 'elementales_vrde_campaigns',
    syncTimestampKey: 'elementales_vrde_last_sync'
  },

  // Campañas semilla de la red VRDE Club
  DEFAULT_CAMPAIGNS: [
    {
      id: 'camp-lunar',
      slug: 'lunar',
      nombre: 'Compra Lunar',
      subtitulo: 'Ciclos Comunitarios · Almacén al Costo de Red',
      tipo: 'lunar',
      estado: 'abierta', // 'abierta' | 'futura'
      origen: 'VRDE Club Central',
      origenNodo: 'central',
      esCentral: true,
      icono: '🌕',
      badge: 'Luna Nueva a Luna Llena',
      descripcion: 'Compras comunitarias organizadas al costo (-25%). Harinas integrales, legumbres, miel pura de monte, yerba y frutos secos.',
      apertura: 'Abierta ahora',
      cierre: 'Cierre ciclo lunar: 30 de Octubre',
      entrega: 'Entrega comunitaria: Primer sábado de Noviembre',
      habilitadoEnNodo: true,
      url: '/compralunar',
      productos: [
        {
          id: 'vrde-prod-harina-5k',
          name: 'Harina Integral Agroecológica Molino (5 kg)',
          cleanName: 'Harina Integral',
          producer: 'Molino Campesino Chasqui',
          category: 'Almacén',
          unit: 'Bolsa 5kg',
          costVRDE: 4200,
          priceSocio: 5000,
          priceRetail: 5800,
          emoji: '🌾',
          img: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=400&q=80',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-prod-miel-1k',
          name: 'Miel Pura de Monte y Delta (1 kg)',
          cleanName: 'Miel Pura de Monte',
          producer: 'Apícola Islas del Delta',
          category: 'Almacén',
          unit: 'Frasco 1kg',
          costVRDE: 4800,
          priceSocio: 5900,
          priceRetail: 6800,
          emoji: '🍯',
          img: 'public/assets/products/catalog/lunar-miel-delta-panal.webp',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-prod-yerba-grapia-1k',
          name: 'Yerba Mate Agroecológica Grápia Milenaria (1 kg)',
          cleanName: 'Yerba Grápia Milenaria (1kg)',
          producer: 'Cooperativa Agropecuaria El Colono',
          category: 'Almacén',
          unit: 'Paquete 1kg',
          costVRDE: 4900,
          priceSocio: 5900,
          priceRetail: 6900,
          emoji: '🧉',
          img: 'public/assets/products/yerba_grapia_1kg.jpg',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-prod-yerba-grapia-2k',
          name: 'Yerba Mate Agroecológica Grápia Milenaria (2 kg)',
          cleanName: 'Yerba Grápia Milenaria (2kg)',
          producer: 'Cooperativa Agropecuaria El Colono',
          category: 'Almacén',
          unit: 'Paquete 2kg',
          costVRDE: 9600,
          priceSocio: 11400,
          priceRetail: 13200,
          emoji: '🧉',
          img: 'public/assets/products/yerba_grapia_2kg.jpg',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-prod-arroz-3k',
          name: 'Arroz Yamaní Integral Agroecológico (3 kg)',
          cleanName: 'Arroz Yamaní',
          producer: 'Molino Río de la Plata',
          category: 'Almacén',
          unit: 'Bolsa 3kg',
          costVRDE: 3900,
          priceSocio: 4800,
          priceRetail: 5900,
          emoji: '🍚',
          img: 'public/assets/products/arroz_caupolican.jpg',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-aceite-lorenzo-1l',
          name: 'Aceite de Oliva Agroecológico Lorenzo Cabrera (Botella 1 Litro)',
          cleanName: 'Aceite de Oliva Lorenzo Cabrera (1L)',
          producer: 'Lorenzo Cabrera (Villa Mazán, La Rioja)',
          category: 'Aceites',
          unit: 'Botella 1L',
          costVRDE: 17000,
          priceSocio: 18700,
          priceRetail: 19700,
          priceDistribuidor: 18100,
          emoji: '🫒',
          img: 'public/assets/products/aceite_lorenzo_cabrera.jpg',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-aceite-lorenzo-2l',
          name: 'Aceite de Oliva Agroecológico Lorenzo Cabrera (Bidón 2 Litros - Ahorro)',
          cleanName: 'Aceite de Oliva Lorenzo Cabrera (2L)',
          producer: 'Lorenzo Cabrera (Villa Mazán, La Rioja)',
          category: 'Aceites',
          unit: 'Bidón 2L',
          costVRDE: 32000,
          priceSocio: 35600,
          priceRetail: 37500,
          priceDistribuidor: 34500,
          emoji: '🫒',
          img: 'public/assets/products/aceite_lorenzo_cabrera.jpg',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-aceite-lorenzo-5l',
          name: 'Aceite de Oliva Agroecológico Lorenzo Cabrera (Bidón 5 Litros - Familiar)',
          cleanName: 'Aceite de Oliva Lorenzo Cabrera (5L)',
          producer: 'Lorenzo Cabrera (Villa Mazán, La Rioja)',
          category: 'Aceites',
          unit: 'Bidón 5L',
          costVRDE: 76000,
          priceSocio: 84500,
          priceRetail: 89000,
          priceDistribuidor: 81900,
          emoji: '🫒',
          img: 'public/assets/products/aceite_lorenzo_cabrera.jpg',
          enabled: true,
          esCajon: false
        }
      ]
    },
    {
      id: 'camp-frutilla',
      slug: 'frutilla',
      nombre: 'Compra comunitaria frutilla',
      subtitulo: 'Finca Ecotipa · Cosecha Directa en Origen',
      tipo: 'abierta',
      estado: 'abierta',
      origen: 'Nodo Loma Verde',
      origenNodo: 'nodo-lomaverde',
      esCentral: false,
      icono: '🍓',
      badge: 'Finca Ecotipa',
      descripcion: 'Frutillas agroecológicas seleccionadas en origen directo de Finca Ecotipa. Cajón cooperativo de 5 kg.',
      apertura: 'Abierta ahora',
      cierre: '23/10 - 15hs',
      entrega: 'Viernes 23 en Loma Verde',
      habilitadoEnNodo: true,
      url: 'frutilla.html',
      productos: [
        {
          id: 'vrde-prod-frutilla-5k',
          name: 'Cajón Frutillas Agroecológicas Entero (5 kg)',
          cleanName: 'Cajón Frutillas Entero (5 kg)',
          producer: 'Finca Ecotipa (Loma Verde)',
          category: 'Frutas Agroecológicas',
          unit: 'Cajón 5kg',
          cajonKg: 5,
          costVRDE: 29000,
          priceSocio: 34000,
          priceRetail: 38000,
          emoji: '🍓',
          img: 'public/assets/products/catalog/stock-local-frutillas-agroecologicas-x-kg.webp',
          enabled: true,
          esCajon: true
        },
        {
          id: 'vrde-prod-frutilla-2k5',
          name: 'Medio Cajón Frutillas Agroecológicas (2.5 kg)',
          cleanName: 'Medio Cajón Frutillas (2.5 kg)',
          producer: 'Finca Ecotipa (Loma Verde)',
          category: 'Frutas Agroecológicas',
          unit: 'Medio Cajón 2.5kg',
          cajonKg: 2.5,
          costVRDE: 15500,
          priceSocio: 18000,
          priceRetail: 21000,
          emoji: '🍓',
          img: 'public/assets/products/catalog/stock-local-frutillas-agroecologicas-x-kg.webp',
          enabled: true,
          esCajon: true
        },
        {
          id: 'vrde-prod-frutilla-1k6',
          name: 'Tercio de Cajón Frutillas Agroecológicas (1.6 kg)',
          cleanName: 'Tercio de Cajón Frutillas (1.6 kg)',
          producer: 'Finca Ecotipa (Loma Verde)',
          category: 'Frutas Agroecológicas',
          unit: 'Porción 1.6kg',
          cajonKg: 1.6,
          costVRDE: 10500,
          priceSocio: 12500,
          priceRetail: 14500,
          emoji: '🍓',
          img: 'public/assets/products/catalog/stock-local-frutillas-agroecologicas-x-kg.webp',
          enabled: true,
          esCajon: true
        }
      ]
    },
    {
      id: 'camp-local',
      slug: 'local',
      nombre: 'Tienda del Local',
      subtitulo: 'Almacén, Lácteos, Bebidas, Artesanías y Salud',
      tipo: 'local',
      estado: 'abierta',
      origen: 'Nodo Loma Verde',
      origenNodo: 'nodo-lomaverde',
      esCentral: true,
      icono: '🏪',
      badge: 'Stock en el Local',
      descripcion: 'Todo el stock disponible en el local físico del nodo: almacén agroecológico, lácteos, bebidas, cosmética natural, artesanías y más.',
      apertura: 'Abierta ahora',
      cierre: 'Stock permanente',
      entrega: 'Retiro directo en el Local · Loma Verde',
      habilitadoEnNodo: true,
      url: '/lomaverde/tierra/local',
      productos: (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS))
        ? STOCK_LOCAL_PRODUCTS.filter(p => (Array.isArray(p.stores) ? (p.stores.includes('nodo') || p.stores.includes('local')) : p.inNodo !== false))
        : []
    },
    {
      id: 'camp-semanal',
      slug: 'semanal',
      nombre: 'Compra semanal',
      subtitulo: 'Frutas y Verduras Agroecológicas de Estación',
      tipo: 'semanal',
      estado: 'abierta',
      origen: 'Nodo Loma Verde',
      origenNodo: 'nodo-lomaverde',
      esCentral: true,
      icono: '☀️',
      badge: 'Frutas y Verduras',
      descripcion: '82 variedades de frutas y verduras agroecológicas frescas al precio final directo de quintas y productores.',
      apertura: 'Abierta ahora',
      cierre: 'Domingo 00hs',
      entrega: 'Miércoles en Punto Nodo',
      habilitadoEnNodo: true,
      url: '/lomaverde/tierra/semanal',
      productos: (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS))
        ? STOCK_LOCAL_PRODUCTS.filter(p => (Array.isArray(p.stores) ? p.stores.includes('semanal') : p.inSemanal === true))
        : []
    },
    
    {
      id: 'camp-oliva',
      slug: 'oliva',
      nombre: 'Compra comunitaria aceite de oliva',
      subtitulo: 'Lorenzo Cabrera · La Rioja',
      tipo: 'especial',
      estado: 'abierta',
      origen: 'Lorenzo Cabrera',
      origenNodo: 'nodo-lomaverde',
      esCentral: false,
      icono: '🫒',
      badge: 'Lorenzo Cabrera',
      descripcion: 'Aceite extra virgen 1° prensa en frío de olivares centenarios de La Rioja. Escala pequeña, familiar y comunitaria.',
      apertura: 'Abierta ahora',
      cierre: 'Abierta ahora',
      entrega: 'Nodo Loma Verde / Círculos',
      habilitadoEnNodo: true,
      url: 'oliva.html',
      productos: []
    },
    
    {
      id: 'camp-verdura-huerta',
      slug: 'verdura-huerta',
      nombre: 'Verdura de huerta viva',
      subtitulo: 'Cosecha de Bancales · Nodo Chasqui',
      tipo: 'abierta',
      estado: 'futura',
      origen: 'Nodo Chasqui Maschwitz',
      origenNodo: 'nodo-cooperativa',
      esCentral: false,
      icono: '🥬',
      badge: 'Huerta Viva',
      descripcion: 'Hojas verdes recién cortadas de bancales biodinámicos, rúcula, acelga criolla y aromáticas vivas.',
      apertura: 'Abre Viernes 10hs',
      cierre: 'Sábado 21hs',
      entrega: 'Cosecha fresca del día',
      habilitadoEnNodo: true,
      url: '/lomaverde/tierra/semanal',
      productos: [
        {
          id: 'vrde-prod-pack-verdes',
          name: 'Pack Verde Crocante: Acelga, Rúcula, Espinaca y Kale',
          cleanName: 'Pack Verde Crocante',
          producer: 'Huerta La Soñada (Chasqui)',
          category: 'Verduras & Huerta',
          unit: 'Atado Familiar 2kg',
          costVRDE: 3800,
          priceSocio: 4800,
          priceRetail: 5900,
          emoji: '🥗',
          img: 'https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=400&q=80',
          enabled: true,
          esCajon: false
        },
        {
          id: 'vrde-prod-aromaticas',
          name: 'Atado de Aromáticas Frescas (Albahaca, Cilantro, Romero)',
          cleanName: 'Aromáticas Frescas Vivas',
          producer: 'Huerta La Soñada (Chasqui)',
          category: 'Verduras & Huerta',
          unit: 'Atado x 3 variedades',
          costVRDE: 1400,
          priceSocio: 1900,
          priceRetail: 2400,
          emoji: '🌿',
          img: 'public/assets/products/catalog/stock-local-albahca-agro-x-atado.webp',
          enabled: true,
          esCajon: false
        }
      ]
    }
  ],

  // Normalizar Categoría y Subcategoría exactamente a las columnas del Excel (evita duplicados como Frutas / Frutas Agroecológicas)
  normalizeProductTaxonomy(p) {
    if (!p) return false;
    const normKey = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
    const rawCat = p.categoryName || p.category || p.categoria || '';
    const rawSub = p.subcat || '';
    const ck = normKey(rawCat);
    const sk = normKey(rawSub);
    const nk = normKey(p.name || p.cleanName || p.id || '');

    let nextCat = rawCat;
    let nextSub = rawSub;

    if (ck === 'frutas' || ck === 'frutas agroecologicas' || ck.includes('fruta')) {
      nextCat = 'Frutas';
      if (!nextSub || normKey(nextSub) === 'frutas') nextSub = 'Frutas de Estación';
    } else if (ck === 'verduras' || ck === 'verduras & huerta' || ck.includes('verdura') || ck === 'verduleria') {
      if (sk === 'frutas' || /\b(anana|arandano|banana|cereza|ciruela|damasco|durazno|frambuesa|frutilla|higo|kiwi|lima|limon|mandarina|mango|manzana|maracuya|melon|membrillo|mora|naranja|palta|papaya|pelon|pera|pomelo|sandia|uva|cayote|quinoto|granada|tuna)s?\b/.test(nk)) {
        nextCat = 'Frutas';
        if (!nextSub || normKey(nextSub) === 'frutas') nextSub = 'Frutas de Estación';
      } else {
        nextCat = 'Verduras';
        if (!nextSub || normKey(nextSub) === 'verduras') nextSub = 'Huerta';
      }
    } else if (ck === 'aceite oliva' || ck === 'aceites') {
      nextCat = 'Almacén';
      nextSub = 'Aceites';
    } else if (ck === 'granos & legumbres' || ck === 'granos y legumbres') {
      nextCat = 'Almacén';
      nextSub = 'Cereales y Legumbres';
    } else if (ck === 'harinas & molino' || ck === 'harinas') {
      nextCat = 'Almacén';
      nextSub = 'Harinas';
    } else if (ck === 'yerba mate' || ck === 'yerbas') {
      nextCat = 'Almacén';
      nextSub = 'Yerbas';
    } else if (ck === 'granja & mieles') {
      nextCat = 'Almacén';
      nextSub = nk.includes('huevo') ? 'Huevos' : 'Mieles';
    } else if (ck === 'cacao silvestre') {
      nextCat = 'Almacén';
      nextSub = 'Chocolate y Cacao';
    } else if (ck === 'hongos del delta' || ck === 'hongos') {
      nextCat = 'Almacén';
      nextSub = 'Hongos';
    } else if (ck === 'almacen') {
      nextCat = 'Almacén';
    } else if (ck === 'salud' || ck === 'salud & cuidado' || ck === 'salud y cuidado') {
      nextCat = 'Salud';
    } else if (ck === 'artesanias') {
      nextCat = 'Artesanías';
    } else if (ck === 'lacteos') {
      nextCat = 'Lácteos';
    } else if (ck === 'bebidas') {
      nextCat = 'Bebidas';
    } else if (ck === 'plantas' || ck === 'plantas & huerta') {
      nextCat = 'Plantas';
      if (!nextSub) nextSub = 'Decoración Viva';
    } else if (ck === 'inciensos' || ck === 'inciensos & aromas') {
      nextCat = 'Inciensos';
      if (!nextSub) nextSub = 'Conitos';
    } else if (ck === 'juguetes') {
      nextCat = 'Juguetes';
      if (!nextSub) nextSub = 'Tejidos';
    } else if (ck === 'libreria') {
      nextCat = 'Librería';
    }

    const SUB_MAP = {
      'alimentos macrobioticos': 'Alimentos Macrobióticos',
      'snacks y galletitas': 'Snacks y Galletitas',
      'conservas y untables': 'Conservas y Untables',
      'cereales y legumbres': 'Cereales y Legumbres',
      'chocolate cacao': 'Chocolate y Cacao',
      'chocolate y cacao': 'Chocolate y Cacao',
      'yuyos e infusiones': 'Yuyos e Infusiones',
      'vinagres y acetos': 'Vinagres y Acetos',
      'panaderia': 'Panadería',
      'cafe': 'Café',
      'cosmetica natural': 'Cosmética Natural',
      'medicina natural y tinturas': 'Medicina Natural y Tinturas',
      'aceites esenciales': 'Aceites Esenciales',
      'toallitas de tela': 'Toallitas de Tela',
      'saquitos de te': 'Saquitos de Té',
      'ceramica': 'Cerámica',
      'ceranica': 'Cerámica',
      'libreria': 'Librería',
      'liberia': 'Librería',
      'joyeria': 'Joyería',
      'tallas guaranies': 'Tallas Guaraníes',
      'jugos y sodas': 'Jugos y Sodas',
      'decoracion viva': 'Decoración Viva',
      'oraculos': 'Oráculos'
    };
    const nextSk = normKey(nextSub);
    if (SUB_MAP[nextSk]) nextSub = SUB_MAP[nextSk];

    let changed = false;
    if (nextCat && p.category !== nextCat) { p.category = nextCat; changed = true; }
    if (nextCat && p.categoryName !== nextCat) { p.categoryName = nextCat; changed = true; }
    if (nextCat && p.categoria !== undefined && p.categoria !== nextCat) { p.categoria = nextCat; changed = true; }
    if (nextSub && p.subcat !== nextSub) { p.subcat = nextSub; changed = true; }
    return changed;
  },

  // Sanitizar fotos erróneas heredadas de localStorage (ej. sandía en miel/polen, cerdito en huevos, fideos en porotos)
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
    const isBrokenUnsplash = imgStr.includes('photo-1587049352846') || imgStr.includes('photo-1516467508483') || imgStr.includes('photo-1551462147');
    if (FIXED_BY_ID[p.id] && (isBrokenUnsplash || imgStr.includes('unsplash.com') || !imgStr)) {
      p.img = FIXED_BY_ID[p.id];
      return true;
    }
    if (isBrokenUnsplash) {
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

  // Obtener todas las campañas sincronizadas
  getCampaigns() {
    try {
      const raw = localStorage.getItem(this.CONFIG.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          let imgsFixed = false;
          parsed.forEach(c => {
            if (Array.isArray(c.productos)) {
              c.productos.forEach(p => { if (this.sanitizeProductImage(p)) imgsFixed = true; });
            }
            if (c.slug === 'lunar' && (c.nombre === 'Compra Lunar - Ciclos Comunitarios' || !c.nombre)) {
              c.nombre = 'Compra Lunar';
            }
            if (c.slug === 'local' || c.id === 'camp-local') {
              if (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS) && STOCK_LOCAL_PRODUCTS.length > 0) {
                c.productos = STOCK_LOCAL_PRODUCTS.filter(p => (Array.isArray(p.stores) ? (p.stores.includes('nodo') || p.stores.includes('local')) : p.inNodo !== false));
              }
              c.estado = 'abierta';
              c.nombre = 'Tienda del Local';
              c.badge = 'Stock en el Local';
              c.subtitulo = 'Almacén, Lácteos, Bebidas, Artesanías y Salud';
            }
            if (c.slug === 'semanal') {
              if (typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS) && STOCK_LOCAL_PRODUCTS.length > 0) {
                c.productos = STOCK_LOCAL_PRODUCTS.filter(p => (Array.isArray(p.stores) ? p.stores.includes('semanal') : p.inSemanal === true));
              }
              c.estado = 'abierta';
              c.nombre = 'Compra semanal';
              c.badge = 'Frutas y Verduras';
              c.subtitulo = 'Frutas y Verduras Agroecológicas de Estación';
              c.descripcion = '82 variedades de frutas y verduras agroecológicas frescas al precio final directo de quintas y productores.';
            }
          });
          if (!parsed.some(c => c.slug === 'local' || c.id === 'camp-local')) {
            const localCamp = this.DEFAULT_CAMPAIGNS.find(c => c.slug === 'local');
            if (localCamp) parsed.unshift(localCamp);
          }
          if (!parsed.some(c => c.slug === 'oliva' || c.id === 'camp-oliva')) {
            const olivaCamp = this.DEFAULT_CAMPAIGNS.find(c => c.slug === 'oliva');
            if (olivaCamp) parsed.push(olivaCamp);
          }
          if (imgsFixed) {
            try { localStorage.setItem(this.CONFIG.storageKey, JSON.stringify(parsed)); } catch (eSave) {}
          }
          return parsed;
        }
      }
    } catch (e) {
      console.warn('Error leyendo campañas VRDE:', e);
    }
    // Inicializar semillas
    this.saveCampaigns(this.DEFAULT_CAMPAIGNS);
    return this.DEFAULT_CAMPAIGNS;
  },

  // Guardar campañas
  saveCampaigns(campaigns) {
    if (!Array.isArray(campaigns)) return;
    try {
      localStorage.setItem(this.CONFIG.storageKey, JSON.stringify(campaigns));
      localStorage.setItem(this.CONFIG.syncTimestampKey, new Date().toISOString());
      // Notificar eventos para que la UI se actualice
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('elementales_vrde_updated', { detail: campaigns }));
      }
    } catch (e) {
      console.error('Error guardando campañas VRDE:', e);
    }
  },

  // Obtener una campaña por id o slug
  getCampaign(idOrSlug) {
    const camps = this.getCampaigns();
    return camps.find(c => c.id === idOrSlug || c.slug === idOrSlug) || null;
  },

  // Conmutar si la campaña está habilitada en este nodo
  toggleCampaignInNode(campId, enabledState) {
    const camps = this.getCampaigns();
    const camp = camps.find(c => c.id === campId);
    if (camp) {
      camp.habilitadoEnNodo = (typeof enabledState === 'boolean') ? enabledState : !camp.habilitadoEnNodo;
      this.saveCampaigns(camps);
      return camp;
    }
    return null;
  },

  // Actualizar productos curados de una campaña
  updateCampaignProducts(campId, newProducts) {
    const camps = this.getCampaigns();
    const camp = camps.find(c => c.id === campId);
    if (camp && Array.isArray(newProducts)) {
      camp.productos = newProducts;
      this.saveCampaigns(camps);
      return camp;
    }
    return null;
  },

  // Proponer y agregar una nueva compra a la red
  addCampaign(campaignData) {
    const camps = this.getCampaigns();
    const newCamp = {
      id: 'camp-' + Date.now().toString(36) + '-' + Math.random().toString(36).substr(2, 4),
      slug: (campaignData.slug || campaignData.nombre.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')),
      nombre: campaignData.nombre || 'Nueva Compra Colectiva',
      subtitulo: campaignData.subtitulo || (campaignData.productor || 'Compra Comunitaria'),
      tipo: campaignData.tipo || 'abierta', // 'abierta' | 'semanal' | 'lunar'
      estado: campaignData.estado || 'abierta', // 'abierta' | 'futura'
      origen: 'Nodo ' + (this.CONFIG.nodeName || 'Loma Verde'),
      origenNodo: this.CONFIG.nodeId,
      esCentral: false,
      icono: campaignData.icono || '🌾',
      badge: campaignData.badge || 'Compra Comunitaria',
      descripcion: campaignData.descripcion || 'Compra colectiva autogestionada por la red.',
      apertura: campaignData.apertura || 'Abierta ahora',
      cierre: campaignData.cierre || 'Consultar cronograma',
      entrega: campaignData.entrega || 'Retiro en Nodo Loma Verde',
      habilitadoEnNodo: true,
      url: campaignData.url || '/lomaverde/tierra',
      productos: Array.isArray(campaignData.productos) ? campaignData.productos : []
    };

    camps.unshift(newCamp);
    this.saveCampaigns(camps);
    return newCamp;
  },

  // Obtener productos activos curados para una modalidad (lunar, semanal o local)
  getActiveProductsForMode(mode) {
    const normalized = (mode === 'luanar' || mode === 'lunar' || mode === 'mensual') ? 'lunar' : (mode === 'semanal' ? 'semanal' : mode);
    let prods = [];
    if (normalized === 'semanal' && typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS) && STOCK_LOCAL_PRODUCTS.length > 0) {
      prods = STOCK_LOCAL_PRODUCTS.filter(p => {
        if (!p.stores && !p.mostrarEn && !p.tipoCompra) return true;
        const stores = p.stores || [(p.tipoCompra || 'semanal').toLowerCase()];
        const mostrar = (p.mostrarEn || '').toLowerCase();
        return stores.includes('semanal') || mostrar.includes('semanal') || mostrar.includes('todas');
      });
    } else if ((normalized === 'lunar' || normalized === 'mensual') && typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS)) {
      const camp = this.getCampaign('lunar');
      const baseProds = (camp && Array.isArray(camp.productos)) ? camp.productos : [];
      const extraStock = STOCK_LOCAL_PRODUCTS.filter(p => {
        const stores = p.stores || [(p.tipoCompra || '').toLowerCase()];
        const mostrar = (p.mostrarEn || '').toLowerCase();
        return stores.includes('mensual') || mostrar.includes('mensual') || mostrar.includes('todas');
      });
      prods = [...baseProds, ...extraStock];
    } else if ((normalized === 'local' || normalized === 'nodo') && typeof STOCK_LOCAL_PRODUCTS !== 'undefined' && Array.isArray(STOCK_LOCAL_PRODUCTS)) {
      // Combinar con cambios del panel de gestión en localStorage si existen
      let sourceList = STOCK_LOCAL_PRODUCTS;
      try {
        const rawMaster = localStorage.getItem('elementales_master_catalog_v2');
        if (rawMaster) {
          const parsedMaster = JSON.parse(rawMaster);
          if (Array.isArray(parsedMaster) && parsedMaster.length > 0) {
            let fixedMaster = false;
            const byId = new Map(parsedMaster.map(p => [p.id, p]));
            // Sincronizar nuevos productos del Excel que aún no estén en localStorage (ej. Tallas Guaraníes, etc.)
            STOCK_LOCAL_PRODUCTS.forEach(sp => {
              const ex = byId.get(sp.id);
              if (!ex) {
                parsedMaster.push({
                  ...sp,
                  categoryName: sp.category,
                  prices: { minorista: sp.priceRetail || 0, mayorista: sp.priceSocio || 0, distribuidor: sp.costVRDE || 0 }
                });
                byId.set(sp.id, parsedMaster[parsedMaster.length - 1]);
                fixedMaster = true;
              } else {
                if (sp.category && (ex.category !== sp.category || ex.categoryName !== sp.category)) {
                  ex.category = sp.category;
                  ex.categoryName = sp.category;
                  fixedMaster = true;
                }
                if (sp.subcat && ex.subcat !== sp.subcat) {
                  ex.subcat = sp.subcat;
                  fixedMaster = true;
                }
              }
            });
            parsedMaster.forEach(p => {
              if (this.sanitizeProductImage(p)) fixedMaster = true;
              if (this.normalizeProductTaxonomy(p)) fixedMaster = true;
            });
            if (fixedMaster) {
              try {
                localStorage.setItem('elementales_master_catalog_v2', JSON.stringify(parsedMaster));
                localStorage.setItem('elementales_products_v1', JSON.stringify(parsedMaster));
              } catch (eFixM) {}
            }
            sourceList = parsedMaster;
          }
        }
      } catch (eM) {}
      prods = sourceList.filter(p => {
        if (p.enabled === false) return false;
        const stores = Array.isArray(p.stores) && p.stores.length > 0 ? p.stores : [(p.tipoCompra || 'local').toLowerCase()];
        const mostrar = (p.mostrarEn || '').toLowerCase();
        return stores.includes('nodo') || stores.includes('local') || p.inNodo === true || mostrar.includes('local') || mostrar.includes('todas');
      });
    } else {
      const camp = this.getCampaign(normalized);
      if (camp && Array.isArray(camp.productos)) {
        prods = camp.productos;
      }
    }
    if (!prods || prods.length === 0) return null;

    // Retorna productos curados que estén habilitados
    return prods
      .filter(p => p.enabled !== false)
      .map(p => {
        this.sanitizeProductImage(p);
        this.normalizeProductTaxonomy(p);
        const finalPrice = Number(p.priceRetail || (p.prices && p.prices.minorista) || p.priceSocio || p.price || 0);
        const socioPrice = Number(p.priceSocio || (p.prices && p.prices.mayorista) || finalPrice);
        const catLabel = p.categoryName || p.category || 'Almacén';
        return {
          id: p.id,
          name: p.name,
          cleanName: p.cleanName || p.name,
          slug: p.id,
          fullName: p.name + (p.producer ? ' (' + p.producer + ')' : ''),
          categoria: catLabel,
          category: catLabel,
          subcat: p.subcat || '',
          elemento: 'tierra',
          cajonKg: p.cajonKg || 1,
          costoBase: p.costVRDE || p.costoBase || socioPrice || 1000,
          precioCajon: socioPrice || 1200,
          precioPerKg: p.cajonKg ? Math.round((socioPrice || 1200) / p.cajonKg) : (socioPrice || 1200),
          precioLocal: finalPrice,
          precioSemanal: socioPrice,
          precioLunar: socioPrice,
          price: finalPrice,
          stock: p.stockNodo !== undefined ? p.stockNodo : (p.stock !== undefined ? p.stock : true),
          unit: p.unitLabel || p.unit || 'Unidad',
          emoji: p.emoji || '📦',
          img: p.img || '',
          producer: p.producer || p.provider || 'Productor Local',
          esCajon: !!p.esCajon,
          nodoId: this.CONFIG.nodeId
        };
      });
  },

  // Simular o conectar con VRDE Club
  async syncWithVrdeClub() {
    try {
      // Registrar intento de contacto
      const timestamp = new Date().toISOString();
      localStorage.setItem(this.CONFIG.syncTimestampKey, timestamp);
      return {
        success: true,
        providerId: this.CONFIG.providerId,
        nodeId: this.CONFIG.nodeId,
        campaignsCount: this.getCampaigns().length,
        timestamp: timestamp
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  },

  getLastSyncDate() {
    try {
      const raw = localStorage.getItem(this.CONFIG.syncTimestampKey);
      if (raw) return new Date(raw);
    } catch (e) {}
    return new Date();
  }
};

// Exportar en window para uso global
if (typeof window !== 'undefined') {
  window.VrdeSync = VrdeSync;
}
