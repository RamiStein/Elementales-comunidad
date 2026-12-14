// =========================================================================
// ELEMENTALES COMUNIDAD - ACTUALIZADOR AUTOMÁTICO DE PRECIOS DE PROVEEDORES
// =========================================================================
// Soporta 4 fuentes:
//   1. PDF (PDF.js en navegador + Gemini Vision opcional para PDFs escaneados)
//   2. Imagen / Captura / Foto (Gemini Vision opcional + Tesseract.js OCR local)
//   3. Web / Script Web (API directa Tiendas Chasqui Vendure GraphQL + CSV/JSON + Script universal)
//   4. Texto / WhatsApp / TSV / CSV pegado
// Compara contra la solapa real del proveedor en Google Sheets (Diff Antes vs Después)
// y publica los cambios vía Apps Script Webhook + refresca BASE DE DATOS UNIFICADA.

(function (root) {
  'use strict';

  const DEFAULT_SPREADSHEET_ID = '1DgNJUNT3HiWlExjDQiVtIMVhQgp4GdWIvFi3qZrTFi8';
  const STORAGE_KEY_GEMINI = 'elementales_gemini_api_key_v1';
  const STORAGE_KEY_SOURCES = 'elementales_supplier_sources_v1';

  // Perfiles preconfigurados de proveedores oficiales
  const DEFAULT_SUPPLIER_PROFILES = [
    {
      id: 'PROV-RUMBO',
      name: 'Rumbo Orgánico',
      sheetTab: 'RUMBO ORGANICO',
      schema: 'standard_12',
      defaultMode: 'pdf',
      webUrl: '',
      defaultCategory: 'VERDURA',
      defaultCert: 'AGRO',
      notes: 'Lista semanal en PDF (Frutas y Verduras agroecológicas/orgánicas).'
    },
    {
      id: 'PROV-CENTRAL',
      name: 'Central Cooperativa',
      sheetTab: 'CENTRAL COOPERATIVA',
      schema: 'central_14',
      defaultMode: 'web',
      webUrl: 'https://tiendaschasqui.ar/centralcooperativa',
      defaultCategory: 'Almacén',
      defaultCert: 'AGRO',
      bulkMarkupPct: 40,
      notes: 'Catálogo online en Tiendas Chasqui (extracción directa en 1 clic).'
    },
    {
      id: 'PROV-CELIO',
      name: 'Celio (Gírgolas)',
      sheetTab: 'CELIO',
      schema: 'standard_12',
      defaultMode: 'image',
      webUrl: '',
      defaultCategory: 'Hongos',
      defaultCert: 'AGRO',
      notes: 'Gírgolas frescas agroecológicas (1 kg, 1/2 kg, 1/3 kg).'
    },
    {
      id: 'PROV-VRDE',
      name: 'VRDE Club',
      sheetTab: 'VRDE CLUB',
      schema: 'vrde_16',
      defaultMode: 'pdf',
      webUrl: '',
      defaultCategory: 'Almacén',
      defaultCert: 'Agroecológico',
      notes: 'Compra Lunar / Federados (aceites, mieles, legumbres, harinas).'
    },
    {
      id: 'PROV-LOCAL',
      name: 'Stock Local (Tienda Nodo)',
      sheetTab: 'STOCK LOCAL',
      schema: 'stock_local',
      defaultMode: 'image',
      webUrl: '',
      defaultCategory: 'Almacén',
      defaultCert: 'Agroecológico',
      notes: 'Productos de almacén y productores locales del Nodo.'
    }
  ];

  // Script universal para copiar y ejecutar en la consola de cualquier web externa
  const UNIVERSAL_WEB_EXTRACTOR_SCRIPT = `(function(){
  const items=[];const seen=new Set();
  const parsePrice=(t)=>{const m=String(t||'').match(/\\$\\s*([\\d.,]+)/);if(!m)return 0;let s=m[1].replace(/\\./g,'').replace(',','.');const n=Math.round(parseFloat(s));return isFinite(n)?n:0;};
  const cards=document.querySelectorAll('[class*="product"],[class*="item"],[class*="card"],article,tr');
  cards.forEach(el=>{
    const txt=(el.innerText||'').trim();
    if(!txt||txt.length>450||!txt.includes('$'))return;
    const price=parsePrice(txt);
    if(!price||price<50)return;
    const h=el.querySelector('h1,h2,h3,h4,h5,[class*="title"],[class*="name"],a,td');
    const name=(h?h.innerText:txt.split('\\n')[0]||'').replace(/\\s+/g,' ').trim();
    if(!name||name.length<2||name.length>140)return;
    const key=name.toLowerCase()+'::'+price;
    if(seen.has(key))return;
    seen.add(key);
    const imgEl=el.querySelector('img');
    items.push({name,unitPrice:price,unit:'Unidad',category:'',img:imgEl?(imgEl.src||''):''});
  });
  const out=JSON.stringify(items,null,2);
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(out).then(()=>alert('Listo: '+items.length+' productos copiados al portapapeles. Pegalos en Gestion Elemental.')).catch(()=>{console.log(out);alert('Se extrajeron '+items.length+' productos. Copialos desde la consola.');});}
  else{console.log(out);alert('Se extrajeron '+items.length+' productos. Copialos desde la consola.');}
})();`;

  // -------------------------------------------------------------------------
  // UTILIDADES DE NORMALIZACIÓN Y PARSEO
  // -------------------------------------------------------------------------
  function normKey(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseArPrice(raw) {
    if (typeof raw === 'number' && isFinite(raw)) return Math.round(raw);
    let s = String(raw || '').trim();
    if (!s) return 0;
    s = s.replace(/\$/g, '').replace(/ars/ig, '').replace(/\s+/g, '');
    if (!s) return 0;
    // Decimal con 4+ decimales (ej. "902.6666667" o "902,6666667") -> es decimal, no miles
    if (/^\d+[.,]\d{4,}$/.test(s)) {
      const f = parseFloat(s.replace(',', '.'));
      return (isFinite(f) && f > 0) ? Math.round(f) : 0;
    }
    // Formato argentino típico: 15.500,50 o 15.500 o 15500
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else if (/^\d+,\d{1,2}$/.test(s)) {
      s = s.replace(',', '.');
    } else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) {
      s = s.replace(/,/g, '');
    } else {
      // Si tiene punto seguido de exactamente 3 dígitos (ej 20.000), quitar punto de miles
      if (/\.\d{3}($|\D)/.test(s)) s = s.replace(/\./g, '');
      s = s.replace(',', '.');
    }
    const n = parseFloat(s.replace(/[^\d.]/g, ''));
    return (isFinite(n) && n > 0) ? Math.round(n) : 0;
  }

  function formatARS(num) {
    const n = Math.round(Number(num) || 0);
    if (!n) return '—';
    return '$' + n.toLocaleString('es-AR');
  }

  function todayArStr() {
    const d = new Date();
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  function loadScriptOnce(src, globalCheck) {
    return new Promise((resolve, reject) => {
      if (globalCheck && globalCheck()) return resolve();
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', (e) => reject(e));
        setTimeout(() => { if (globalCheck && globalCheck()) resolve(); }, 1500);
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = (e) => reject(new Error('No se pudo cargar librería externa: ' + src));
      document.head.appendChild(s);
    });
  }

  // -------------------------------------------------------------------------
  // CARGA DE PERFILES Y CONFIGURACIÓN PERSISTENTE
  // -------------------------------------------------------------------------
  function getSavedSourceOverrides() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_SOURCES);
      return raw ? JSON.parse(raw) : {};
    } catch (e) { return {}; }
  }

  function saveSourceOverride(sheetTab, patch) {
    try {
      const map = getSavedSourceOverrides();
      map[sheetTab] = { ...(map[sheetTab] || {}), ...patch, updatedAt: Date.now() };
      localStorage.setItem(STORAGE_KEY_SOURCES, JSON.stringify(map));
    } catch (e) {}
  }

  function getGeminiApiKey() {
    try { return (localStorage.getItem(STORAGE_KEY_GEMINI) || '').trim(); } catch (e) { return ''; }
  }

  function setGeminiApiKey(key) {
    try {
      const clean = String(key || '').trim();
      if (clean) localStorage.setItem(STORAGE_KEY_GEMINI, clean);
      else localStorage.removeItem(STORAGE_KEY_GEMINI);
    } catch (e) {}
  }

  // -------------------------------------------------------------------------
  // LECTURA EN VIVO DE LA SOLAPA ACTUAL DEL PROVEEDOR EN GOOGLE SHEETS
  // -------------------------------------------------------------------------
  async function fetchCurrentSupplierSheetRows(profile) {
    const fb = root.ElementalesFirebase;
    if (!fb || typeof fb.fetchGvizTable !== 'function') {
      return [];
    }
    const spreadsheetId = fb.spreadsheetId || DEFAULT_SPREADSHEET_ID;
    const tab = profile.sheetTab;
    const schema = profile.schema || 'standard_12';

    try {
      let query = 'select A,B,C,D,E,F,G,H,I,J,K,L';
      if (schema === 'central_14') query = 'select A,B,C,D,E,F,G,H,I,J,K,L,M,N';
      else if (schema === 'vrde_16') query = 'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P';
      else if (schema === 'stock_local') query = 'select A,B,C,D,E,F,G,H,I,J,K,L,M,N,O';

      const rows = await fb.fetchGvizTable(spreadsheetId, tab, query);
      const parsed = [];

      rows.forEach((row, idx) => {
        const cells = (row && Array.isArray(row.c)) ? row.c : [];
        const val = (i) => (cells[i] && cells[i].v !== undefined && cells[i].v !== null) ? cells[i].v : '';
        const fmt = (i) => (cells[i] && cells[i].f !== undefined && cells[i].f !== null) ? String(cells[i].f) : String(val(i) || '');

        if (schema === 'vrde_16') {
          const name = String(val(6) || '').trim();
          if (!name || name.toLowerCase() === 'producto') return;
          parsed.push({
            rowNumber: idx + 2,
            id: String(val(0) || '').trim(),
            category: String(val(1) || '').trim(),
            note: String(val(2) || '').trim(),
            producer: String(val(3) || '').trim(),
            name,
            unit: String(val(7) || 'Unidad').trim(),
            qtyAprox: 1,
            certification: String(val(5) || '').trim(),
            unitPrice: parseArPrice(val(8)),
            cratePrice: parseArPrice(val(12)),
            retailPrice: parseArPrice(val(10)),
            status: String(val(15) || 'Activo').trim() || 'Activo',
            vigencia: ''
          });
          return;
        }

        if (schema === 'stock_local') {
          const name = String(val(5) || '').trim();
          if (!name || name.toLowerCase() === 'producto') return;
          parsed.push({
            rowNumber: idx + 2,
            category: String(val(0) || '').trim(),
            note: String(val(1) || '').trim(),
            producer: String(val(2) || '').trim(),
            provider: String(val(3) || '').trim(),
            certification: String(val(4) || '').trim(),
            name,
            unit: 'Unidad',
            qtyAprox: Number(val(6) || 0) || 0,
            unitPrice: parseArPrice(val(7)),
            cratePrice: parseArPrice(val(11)),
            status: String(val(13) || 'Activo').trim() || 'Activo',
            vigencia: fmt(14).trim()
          });
          return;
        }

        // standard_12 y central_14 (RUMBO ORGANICO, CENTRAL COOPERATIVA, CELIO, etc.)
        const name = String(val(2) || '').trim();
        if (!name || name.toLowerCase() === 'producto') return;
        const noteStr = String(val(1) || '').trim();
        const mSku = noteStr.match(/sku:\s*([a-zA-Z0-9_-]+)/i);
        const qtyVal = val(5) !== '' ? val(5) : '';
        const crateVal = parseArPrice(val(8));
        const rawBulkCol = schema === 'central_14' ? String(val(12) || '').trim() : '';
        const inferredBulk = rawBulkCol
          ? (/^s[ií]|true|1/i.test(rawBulkCol) ? 'Sí' : 'No')
          : ((Number(qtyVal) > 1 || crateVal > 0 || /por\s+bulto|jaula/i.test(noteStr + ' ' + name)) ? 'Sí' : 'No');
        parsed.push({
          rowNumber: idx + 2,
          category: String(val(0) || '').trim(),
          note: noteStr,
          sku: mSku ? mSku[1].trim().toUpperCase() : '',
          name,
          producer: String(val(3) || '').trim(),
          unit: String(val(4) || 'KG').trim(),
          qtyAprox: qtyVal,
          certification: String(val(6) || 'AGRO').trim(),
          unitPrice: parseArPrice(val(7)),
          cratePrice: crateVal,
          bulk6Price: parseArPrice(val(9)),
          vigencia: fmt(10).trim(),
          status: String(val(11) || 'Activo').trim() || 'Activo',
          isBulk: inferredBulk
        });
      });

      return parsed;
    } catch (err) {
      console.warn('[SupplierUpdater] No se pudo leer solapa actual ' + tab + ':', err);
      return [];
    }
  }

  // -------------------------------------------------------------------------
  // ENGINE 1: EXTRACCIÓN DESDE WEB (TIENDAS CHASQUI GRAPHQL + CSV/JSON/PROXY)
  // -------------------------------------------------------------------------
  function extractChasquiSlug(url) {
    const m = String(url || '').trim().match(/tiendaschasqui\.ar\/([a-zA-Z0-9_-]+)/i);
    return m ? m[1].toLowerCase() : '';
  }

  function inferCategoryFromChasqui(collectionNames, productName) {
    const joined = (collectionNames.join(' ') + ' ' + productName).toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (joined.includes('hongo') || joined.includes('girgola') || joined.includes('shiitake')) return 'Hongos';
    if (joined.includes('fruta') || /\b(manzana|banana|naranja|mandarina|pomelo|limon|pera|durazno|ciruela|kiwi|palta|frutilla|arandano|mango|uva|melon|sandia|anana|higo|pelon)\b/.test(joined)) return 'Frutas';
    if (joined.includes('verdura') || joined.includes('huerta') || joined.includes('bolson') || /\b(acelga|espinaca|lechuga|tomate|cebolla|papa|batata|boniato|zanahoria|zapallo|zapallito|anco|brocoli|coliflor|repollo|morron|pepino|berenjena|apio|verdeo|puerro|rucula|radicheta|remolacha|ajo|choclo|kale|perejil|cilantro|albahaca|jengibre|curcuma)\b/.test(joined)) return 'Verduras';
    if (joined.includes('aceite')) return 'Aceite';
    if (joined.includes('lacteo') || joined.includes('queso') || joined.includes('manteca') || joined.includes('dulce de leche') || joined.includes('yogur')) return 'Lácteos';
    if (joined.includes('bebida') || joined.includes('jugo') || joined.includes('vino') || joined.includes('kombucha') || joined.includes('cerveza')) return 'Bebidas';
    if (joined.includes('salud') || joined.includes('tintura') || joined.includes('cosmetica') || joined.includes('jabon')) return 'Salud';
    return 'Almacén';
  }

  function cleanChasquiName(productName, variantName) {
    let raw = String(variantName || productName || '').replace(/\s+/g, ' ').trim();
    const pName = String(productName || '').replace(/\s+/g, ' ').trim();
    if (pName && raw.length > pName.length + 10 && raw.toLowerCase().startsWith(pName.toLowerCase())) {
      const tail = raw.slice(pName.length).trim();
      if (tail.length >= 10 && pName.toLowerCase().includes(tail.toLowerCase().slice(0, 12))) {
        raw = pName;
      }
    }
    raw = raw.replace(/\)\s*\)+$/g, ')').trim();
    return raw;
  }

  function parseChasquiUnitAndProducer(rawName, sku) {
    let name = String(rawName || '').replace(/\s+/g, ' ').trim();
    let producer = 'Central Cooperativa';
    const mProd = name.match(/\(([^()]{2,60})\)\s*$/);
    if (mProd) producer = mProd[1].trim();

    let unit = 'Unidad';
    let qtyAprox = 1;
    let isBulk = false;
    const skuUp = String(sku || '').trim().toUpperCase();
    const isUnitSku = /COB$/.test(skuUp);
    const isBulkSku = /(COA|COM)$/.test(skuUp);

    // Corregir typos como "2O KG" (letra O en lugar de cero 0)
    const low = name.toLowerCase().replace(/(\d)[oO]\s*(kg|atado)/g, '$10 $2');

    const mPack = low.match(/(?:pack|caja|bulto)?\s*x\s*(\d+)\s*(?:unidades|unid\.?|botellas|paquetes|frascos|latas)\b/);
    const mAt = low.match(/(?:jaula\s+de\s+|x\s*)?(\d+)\s*atados?\b|x\s*atado\s*(\d+)|\bx\s*1?\s*atado\b|\b1\s*atado\b/);
    const mKg = low.match(/(?:x\s*)?(\d+(?:[.,]\d+)?)\s*(?:kg|k\b)/);
    const mGr = low.match(/(\d+)\s*(?:grs?|gs|g)\b/);
    const mMl = low.match(/(\d+)\s*(?:ml|cc)\b/);
    const mL = low.match(/(\d+(?:[.,]\d+)?)\s*(?:lt|l)\b/);

    if (mPack && Number(mPack[1]) > 1) {
      unit = 'Unidad';
      qtyAprox = Number(mPack[1]);
      isBulk = true;
    } else if (mAt) {
      unit = 'ATADO';
      const q = Number(mAt[1] || mAt[2] || 1);
      qtyAprox = q > 0 ? q : 1;
      if (qtyAprox > 1) isBulk = true;
    } else if (mKg) {
      unit = 'KG';
      const q = parseFloat(String(mKg[1] || '1').replace(',', '.'));
      qtyAprox = (isFinite(q) && q > 0) ? q : 1;
      if (qtyAprox > 1) isBulk = true;
    } else if (mGr) {
      unit = 'GR';
      qtyAprox = Number(mGr[1]) || 1;
    } else if (mMl) {
      unit = 'ML';
      qtyAprox = Number(mMl[1]) || 1;
    } else if (mL) {
      unit = 'L';
      qtyAprox = parseFloat(String(mL[1]).replace(',', '.')) || 1;
    } else if (low.includes('maple')) {
      unit = 'MAPLE';
      qtyAprox = 1;
    } else if (low.includes('bolson') || low.includes('bolsón')) {
      unit = 'BOLSON';
      qtyAprox = 1;
    }

    // SKU terminado en COB con cantidad 1 NUNCA es bulto aunque el título diga "CAJON 1 KG"
    if (isUnitSku && qtyAprox <= 1) {
      isBulk = false;
    } else if ((isBulkSku || !isUnitSku) && (unit === 'KG' || unit === 'ATADO') && qtyAprox >= 2) {
      isBulk = true;
    }

    return { producer, unit, qtyAprox, isBulk };
  }

  async function extractFromTiendasChasqui(slug, onProgress) {
    const endpoint = 'https://panel.tiendaschasqui.ar/shop-api';
    const headers = {
      'Content-Type': 'application/json',
      'vendure-token': slug
    };

    if (onProgress) onProgress(`Conectando con Tiendas Chasqui (${slug})...`);

    // 1. Obtener colecciones (categorías)
    const colResp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        query: 'query { collections(options: { take: 100 }) { items { id name slug } } }'
      })
    });
    if (!colResp.ok) throw new Error(`Tiendas Chasqui devolvió HTTP ${colResp.status}`);
    const colJson = await colResp.json();
    const colMap = new Map();
    ((colJson.data && colJson.data.collections && colJson.data.collections.items) || []).forEach(c => {
      colMap.set(String(c.id), c.name);
    });

    // 2. Paginar todos los productos en stock
    const allItems = [];
    let skip = 0;
    const take = 100;
    let total = 1;

    while (skip < total && skip < 1000) {
      if (onProgress) onProgress(`Descargando catálogo (${allItems.length}/${total > 1 ? total : '...'})...`);
      const qResp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: `query($take: Int!, $skip: Int!) {
            search(input: { take: $take, skip: $skip, groupByProduct: false, inStock: true }) {
              totalItems
              items {
                sku
                productName
                productVariantName
                inStock
                priceWithTax {
                  ... on SinglePrice { value }
                  ... on PriceRange { min max }
                }
                collectionIds
                productAsset { preview }
              }
            }
          }`,
          variables: { take, skip }
        })
      });
      if (!qResp.ok) throw new Error(`Error consultando productos (HTTP ${qResp.status})`);
      const qJson = await qResp.json();
      const sr = (qJson.data && qJson.data.search) || {};
      total = Number(sr.totalItems || 0);
      const batch = Array.isArray(sr.items) ? sr.items : [];
      if (batch.length === 0) break;
      allItems.push(...batch);
      skip += batch.length;
    }

    const today = todayArStr();
    const normalized = [];
    allItems.forEach(it => {
      const rawName = cleanChasquiName(it.productName, it.productVariantName);
      if (!rawName) return;
      const pObj = it.priceWithTax || {};
      const rawCents = Number(pObj.value !== undefined ? pObj.value : (pObj.min || 0));
      const fullPrice = Math.round(rawCents / 100);
      if (fullPrice <= 0) return;

      const colNames = (it.collectionIds || []).map(cid => colMap.get(String(cid)) || '').filter(Boolean);
      const category = inferCategoryFromChasqui(colNames, rawName);
      const meta = parseChasquiUnitAndProducer(rawName, it.sku);
      const isBulk = meta.isBulk;
      // Solo dividir precio de bulto por cantidad cuando la unidad es KG o ATADO (nunca por gramos ni ml)
      const canDivideUnit = isBulk && (meta.unit === 'KG' || meta.unit === 'ATADO') && meta.qtyAprox >= 2 && meta.qtyAprox <= 40;
      const unitPrice = canDivideUnit ? Math.round(fullPrice / meta.qtyAprox) : fullPrice;
      const cratePrice = isBulk ? fullPrice : 0;

      normalized.push({
        category,
        note: isBulk ? `Por bulto · sku: ${it.sku || ''}` : (it.sku ? `Sku: ${it.sku}` : 'Unidad'),
        name: rawName,
        producer: meta.producer,
        unit: meta.unit,
        qtyAprox: meta.qtyAprox,
        certification: rawName.toLowerCase().includes('organ') ? 'ORG' : 'AGRO',
        unitPrice,
        cratePrice,
        vigencia: `${today} · Tiendas Chasqui`,
        status: 'Activo',
        isBulk: isBulk ? 'Sí' : 'No',
        sku: String(it.sku || '').trim().toUpperCase(),
        img: (it.productAsset && it.productAsset.preview) || ''
      });
    });

    return normalized;
  }

  async function extractFromWebUrl(url, profile, onProgress) {
    const cleanUrl = String(url || '').trim();
    if (!cleanUrl) throw new Error('Ingresá una URL válida.');

    // Caso 1: Tiendas Chasqui (extracción directa por API GraphQL oficial)
    const chasquiSlug = extractChasquiSlug(cleanUrl);
    if (chasquiSlug) {
      return await extractFromTiendasChasqui(chasquiSlug, onProgress);
    }

    // Caso 2: Google Sheet externo (gviz CSV/JSON)
    const mSheet = cleanUrl.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (mSheet) {
      if (onProgress) onProgress('Leyendo planilla de Google Sheets...');
      const csvUrl = `https://docs.google.com/spreadsheets/d/${mSheet[1]}/export?format=csv`;
      const resp = await fetch(csvUrl);
      if (!resp.ok) throw new Error('No se pudo leer la planilla (verificá que sea pública o compartida con enlace).');
      const text = await resp.text();
      return parseStructuredTextPriceList(text, profile);
    }

    // Caso 3: JSON / CSV / HTML directo (si CORS lo permite)
    if (onProgress) onProgress('Consultando URL web...');
    try {
      const resp = await fetch(cleanUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      const body = await resp.text();
      if (ctype.includes('json') || body.trim().startsWith('[') || body.trim().startsWith('{')) {
        return parseJsonPriceList(body, profile);
      }
      if (ctype.includes('csv') || cleanUrl.toLowerCase().endsWith('.csv')) {
        return parseStructuredTextPriceList(body, profile);
      }
      // HTML simple
      const doc = new DOMParser().parseFromString(body, 'text/html');
      const extractedText = (doc.body && doc.body.innerText) ? doc.body.innerText : body.replace(/<[^>]+>/g, '\n');
      const parsed = parseStructuredTextPriceList(extractedText, profile);
      if (parsed.length > 0) return parsed;
      throw new Error('La página no devolvió precios legibles directamente (probablemente carga por JavaScript). Usá el Script Web Universal de abajo.');
    } catch (err) {
      throw new Error(`Esta web bloquea lectura directa del navegador (CORS) o requiere JavaScript (${err.message}). Copiá el "Script Web Universal" de abajo, ejecutalo en esa página y pegá el resultado en la pestaña "Texto / JSON".`);
    }
  }

  // -------------------------------------------------------------------------
  // ENGINE 2: PARSER INTELIGENTE DE LISTAS DE PRECIOS (TEXTO / PDF / OCR / CSV / JSON)
  // -------------------------------------------------------------------------
  function parseJsonPriceList(rawJson, profile) {
    const data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    const arr = Array.isArray(data) ? data : (Array.isArray(data.items) ? data.items : (Array.isArray(data.products) ? data.products : []));
    const today = todayArStr();
    return arr.map(it => {
      const name = String(it.name || it.producto || it.title || it.Producto || '').trim();
      const unitPrice = parseArPrice(it.unitPrice ?? it.precioUnitario ?? it.price ?? it.precio ?? it['Valor Unitario']);
      const cratePrice = parseArPrice(it.cratePrice ?? it.precioCajon ?? it.bulto ?? it['Valor Cajon / Bulto']);
      if (!name || (!unitPrice && !cratePrice)) return null;
      return {
        category: String(it.category || it.categoria || it.Categoria || profile.defaultCategory || 'Almacén').trim(),
        note: String(it.note || it.aviso || it.subcat || '').trim(),
        name,
        producer: String(it.producer || it.origen || it.productor || profile.name || '').trim(),
        unit: String(it.unit || it.unidad || 'Unidad').trim(),
        qtyAprox: it.qtyAprox || it.cantidad || '',
        certification: String(it.certification || it.certificacion || profile.defaultCert || 'AGRO').trim(),
        unitPrice: unitPrice || cratePrice,
        cratePrice: cratePrice || 0,
        vigencia: String(it.vigencia || today).trim(),
        status: 'Activo',
        isBulk: cratePrice > 0 && unitPrice !== cratePrice ? 'Sí' : 'No'
      };
    }).filter(Boolean);
  }

  function detectCategoryHeader(line) {
    const clean = String(line || '').trim().toUpperCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (clean.length > 35 || /\$\s*\d/.test(clean) || /\d{3,}/.test(clean)) return '';
    if (/^(FRUTA|FRUTAS)$/.test(clean)) return 'FRUTA';
    if (/^(VERDURA|VERDURAS|VERDULERIA|HUERTA|HORTALIZAS)$/.test(clean)) return 'VERDURA';
    if (/^(HONGO|HONGOS|GIRGOLAS)$/.test(clean)) return 'Hongos';
    if (/^(ALMACEN|SECOS|GRANOS|HARINAS|DESPENSA)$/.test(clean)) return 'Almacén';
    if (/^(LACTEO|LACTEOS|QUESOS|MANTECAS)$/.test(clean)) return 'Lácteos';
    if (/^(BEBIDAS|JUGOS|VINOS)$/.test(clean)) return 'Bebidas';
    if (/^(ACEITE|ACEITES)$/.test(clean)) return 'Aceite';
    if (/^(OTROS|HUEVOS|GRANJA|VARIOS)$/.test(clean)) return 'OTROS';
    return '';
  }

  function parseStructuredTextPriceList(rawText, profile) {
    const text = String(rawText || '').trim();
    if (!text) return [];

    // Si es JSON pegado directamente
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        const res = parseJsonPriceList(text, profile);
        if (res.length > 0) return res;
      } catch (e) {}
    }

    const lines = text.split(/\r?\n/).map(l => l.replace(/\u00A0/g, ' ').trim()).filter(Boolean);
    const results = [];
    let currentCat = (profile && profile.defaultCategory) || 'Almacén';
    const today = todayArStr();

    // Detectar vigencia si aparece en encabezado del PDF (ej. "HASTA EL 12/12/2026" o "Semana 11/12")
    let detectedVigencia = today;
    for (let i = 0; i < Math.min(lines.length, 15); i++) {
      const mVig = lines[i].match(/(?:hasta|vigencia|valido|válido)[^0-9]*(\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?)/i);
      if (mVig) { detectedVigencia = 'Hasta ' + mVig[1]; break; }
    }

    lines.forEach((rawLine) => {
      // 1. Verificar si es título de categoría
      const catHit = detectCategoryHeader(rawLine);
      if (catHit) {
        currentCat = catHit;
        return;
      }

      // Ignorar encabezados de tabla
      const lowLine = rawLine.toLowerCase();
      if (/^(producto|articulo|artículo|categoria|categoría|lista de precios|fecha|valor unitario)\b/.test(lowLine) && !/\$\s*\d/.test(lowLine)) {
        return;
      }

      // 2. Caso TSV / CSV con columnas separadas por tabulador o ';'
      if (rawLine.includes('\t') || (rawLine.split(';').length >= 3)) {
        const cols = rawLine.includes('\t') ? rawLine.split('\t').map(c => c.trim()) : rawLine.split(';').map(c => c.trim());
        const priceCols = [];
        cols.forEach((c, idx) => {
          const p = parseArPrice(c);
          if (p >= 100 && (c.includes('$') || /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(c) || /^\d{3,7}$/.test(c))) {
            priceCols.push({ idx, val: p });
          }
        });
        if (priceCols.length > 0) {
          // Buscar columna de nombre (primer texto largo no numérico)
          const nameCol = cols.find(c => c.length >= 2 && !/^[\d$.,\s%]+$/.test(c) && !/^(FRUTA|VERDURA|AGRO|ORG|CON|KG|ATADO|UNI|ACTIVO|PAUSADO)$/i.test(c));
          if (nameCol) {
            const prices = priceCols.map(x => x.val).sort((a, b) => a - b);
            const unitPrice = prices[0];
            const cratePrice = prices.length > 1 ? prices[prices.length - 1] : 0;
            const unitMatch = cols.find(c => /^(kg|atado|uni|unidad|bolsa|bandeja|cajon|cajón|l|lt|ml|gr|maple|docena|1\s*kg|1\/2\s*kg|1\/3\s*kg)$/i.test(c)) || 'KG';
            const certMatch = cols.find(c => /^(agro|org|con|organico|orgánico|agroecologico|agroecológico)$/i.test(c)) || (profile.defaultCert || 'AGRO');
            results.push({
              category: currentCat,
              note: '',
              name: nameCol,
              producer: profile.name || '',
              unit: unitMatch.toUpperCase(),
              qtyAprox: '',
              certification: certMatch.toUpperCase(),
              unitPrice,
              cratePrice,
              vigencia: detectedVigencia,
              status: 'Activo',
              isBulk: cratePrice > unitPrice ? 'Sí' : 'No'
            });
            return;
          }
        }
      }

      // 3. Caso texto libre / fila reconstruida de PDF / OCR / WhatsApp
      // Buscar todos los precios en la línea (con $ o miles tipo 15.500 o números >= 200 al final)
      const priceMatches = [];
      const reMoney = /\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/g;
      let m;
      while ((m = reMoney.exec(rawLine)) !== null) {
        const val = parseArPrice(m[1]);
        if (val >= 50) priceMatches.push({ val, index: m.index, raw: m[0] });
      }

      // Si no había símbolo $, buscar números tipo precio al final de la línea (ej. "Naranja ENTRE RIOS KG 15 AGRO 1033 15500")
      if (priceMatches.length === 0) {
        const rePlain = /(?:^|\s)(\d{1,3}(?:\.\d{3})+|\d{3,6})(?=\s|$)/g;
        while ((m = rePlain.exec(rawLine)) !== null) {
          const val = parseArPrice(m[1]);
          // Descartar años (2024-2030) y gramajes seguidos de gr/ml/g
          const after = rawLine.slice(m.index + m[0].length, m.index + m[0].length + 6).toLowerCase();
          if (val >= 2020 && val <= 2035) continue;
          if (/^\s*(gr|g|ml|cc|kg|cm)\b/.test(after)) continue;
          if (val >= 150) priceMatches.push({ val, index: m.index, raw: m[0] });
        }
      }

      if (priceMatches.length === 0) return;

      // Extraer parte de texto antes del primer precio
      const firstPriceIdx = priceMatches[0].index;
      let leftText = rawLine.slice(0, firstPriceIdx).replace(/[-–—:|•]+$/g, '').trim();
      if (!leftText || leftText.length < 2) {
        // Quizás el precio vino antes del nombre (ej. "$20.000 Girgolas 1 kg")
        leftText = rawLine.replace(priceMatches[0].raw, '').replace(/[-–—:|•]+/g, ' ').trim();
      }
      if (!leftText || leftText.length < 2) return;

      // Detectar unidad, certificación y cantidad aprox dentro de leftText
      let unit = 'KG';
      let cert = (profile && profile.defaultCert) || 'AGRO';
      let qtyAprox = '';
      let note = '';

      const mCert = leftText.match(/\b(AGRO|ORG|CON|ORG[ÁA]NIC[OA]|AGROECOL[ÓO]GIC[OA])\b/i);
      if (mCert) {
        const cUp = mCert[1].toUpperCase();
        cert = cUp.startsWith('ORG') ? 'ORG' : (cUp.startsWith('CON') ? 'CON' : 'AGRO');
        leftText = leftText.replace(mCert[0], ' ').trim();
      }

      const mUnit = leftText.match(/\b(ATADO|CAJON|CAJÓN|BANDEJA|MAPLE|DOCENA|BOLSA|UNIDAD|UNI|KG|1\/2\s*KG|1\/3\s*KG|1\/4\s*KG|500\s*GR|250\s*GR|LT|L)\b/i);
      if (mUnit) {
        unit = mUnit[1].toUpperCase().replace(/\s+/g, ' ');
        // Solo sacar tokens sueltos genéricos de unidad de tabla (no fracciones que identifican la variante como 1/2 kg)
        if (/^(ATADO|KG|UNI|UNIDAD)$/i.test(unit) && leftText.length > unit.length + 3) {
          leftText = leftText.replace(new RegExp('\\b' + mUnit[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i'), ' ').trim();
        }
      }

      const mQty = leftText.match(/\b(\d{1,2})\s*$/);
      if (mQty && Number(mQty[1]) >= 2 && Number(mQty[1]) <= 30 && priceMatches.length >= 2) {
        qtyAprox = Number(mQty[1]);
        leftText = leftText.slice(0, mQty.index).trim();
      }

      if (/muy poca|poca|cosecha nueva|ultimos|últimos|oferta|sin stock/i.test(leftText)) {
        const mNote = leftText.match(/(muy poca|cosecha nueva|[úu]ltimos|oferta)/i);
        if (mNote) {
          note = mNote[1].toUpperCase();
          leftText = leftText.replace(mNote[0], ' ').trim();
        }
      }

      const cleanName = leftText.replace(/\s+/g, ' ').replace(/^[\W_]+|[\W_]+$/g, '').trim();
      if (!cleanName || cleanName.length < 2) return;

      const sortedPrices = priceMatches.map(p => p.val).sort((a, b) => a - b);
      const unitPrice = sortedPrices[0];
      const cratePrice = sortedPrices.length > 1 ? sortedPrices[sortedPrices.length - 1] : 0;

      results.push({
        category: currentCat,
        note,
        name: cleanName,
        producer: (profile && profile.name) || '',
        unit,
        qtyAprox,
        certification: cert,
        unitPrice,
        cratePrice,
        vigencia: detectedVigencia,
        status: 'Activo',
        isBulk: cratePrice > unitPrice ? 'Sí' : 'No'
      });
    });

    return results;
  }

  // -------------------------------------------------------------------------
  // ENGINE 3: GEMINI VISION (OPCIONAL, GRATIS CON API KEY DE GOOGLE AI STUDIO)
  // -------------------------------------------------------------------------
  async function extractWithGeminiVision(base64Parts, profile, onProgress) {
    const apiKey = getGeminiApiKey();
    if (!apiKey) throw new Error('No hay API Key de Gemini configurada.');

    if (onProgress) onProgress('Analizando lista de precios con Gemini Vision IA...');

    const prompt = `Sos un extractor experto de listas de precios mayoristas agroecológicas para Elementales Comunidad (Argentina).
Proveedor actual: "${profile.name}" (Solapa: "${profile.sheetTab}", Categoría por defecto: "${profile.defaultCategory || 'Almacén'}").

Extraé TODOS los productos con sus precios desde las imágenes adjuntas.
Devolvé ÚNICAMENTE un JSON válido (sin markdown, sin explicaciones) con un array de objetos con esta estructura exacta:
[
  {
    "category": "FRUTA | VERDURA | Hongos | Almacén | Lácteos | Bebidas | Aceite | OTROS",
    "note": "aviso breve si hay (ej. COSECHA NUEVA, MUY POCA) o cadena vacía",
    "name": "Nombre limpio del producto (si hay variantes de peso como 1 kg, 1/2 kg, 1/3 kg, creá una fila por variante e incluí el peso en el nombre)",
    "producer": "Origen o productor si figura (ej. ENTRE RIOS, BRANDSEN) o '${profile.name}'",
    "unit": "KG | ATADO | UNI | BANDEJA | MAPLE | 1 kg | 1/2 kg | 1/3 kg | etc.",
    "qtyAprox": 0,
    "certification": "AGRO | ORG | CON",
    "unitPrice": 1500,
    "cratePrice": 15000,
    "vigencia": "fecha si figura en la lista o '${todayArStr()}'"
  }
]
Reglas importantes:
- Todos los precios deben ser números enteros en pesos argentinos (sin signo $, sin puntos ni comas de miles). Si dice "$20.000", devolvé 20000.
- Si solo hay un precio por unidad/kg y no hay precio de cajón/bulto, poné cratePrice: 0.
- Si solo hay precio de cajón/bulto y cantidad de kg (ej. Cajón 15 kg $15.500), calculá unitPrice = Math.round(15500 / 15) y cratePrice = 15500.
- No inventes productos ni precios que no estén en la imagen.`;

    const parts = [{ text: prompt }];
    base64Parts.forEach(p => {
      parts.push({
        inline_data: {
          mime_type: p.mimeType || 'image/jpeg',
          data: p.base64
        }
      });
    });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json'
        }
      })
    });

    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw new Error(`Gemini API devolvió HTTP ${resp.status}: ${errTxt.slice(0, 180)}`);
    }

    const json = await resp.json();
    const rawText = (json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts && json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text) || '[]';
    const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    return parseJsonPriceList(cleanJson, profile);
  }

  // -------------------------------------------------------------------------
  // ENGINE 4: PDF.JS EN NAVEGADOR + FALLBACK CANVAS/OCR/GEMINI
  // -------------------------------------------------------------------------
  async function extractFromPDFFile(file, profile, onProgress) {
    if (onProgress) onProgress('Cargando lector de PDF...');
    await loadScriptOnce(
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      () => typeof root.pdfjsLib !== 'undefined'
    );
    root.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

    const arrayBuffer = await file.arrayBuffer();
    const pdf = await root.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const totalPages = pdf.numPages;

    // Si hay Gemini API Key configurada y el PDF tiene <= 6 páginas, renderizar a imagen da la máxima precisión en tablas complejas
    const hasGemini = Boolean(getGeminiApiKey());
    if (hasGemini && totalPages <= 6) {
      const pageImgs = [];
      for (let pNum = 1; pNum <= totalPages; pNum++) {
        if (onProgress) onProgress(`Renderizando página ${pNum} de ${totalPages} para IA...`);
        const page = await pdf.getPage(pNum);
        const viewport = page.getViewport({ scale: 1.8 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;
        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        pageImgs.push({ mimeType: 'image/jpeg', base64: dataUrl.split(',')[1] });
      }
      try {
        const aiItems = await extractWithGeminiVision(pageImgs, profile, onProgress);
        if (aiItems.length > 0) return { items: aiItems, engine: 'Gemini Vision IA (PDF)', rawText: '' };
      } catch (errAi) {
        console.warn('[SupplierUpdater] Gemini falló en PDF, usando lector local PDF.js:', errAi);
      }
    }

    // Motor local PDF.js: reconstrucción exacta de filas por coordenadas (X, Y)
    const reconstructedLines = [];
    for (let pNum = 1; pNum <= totalPages; pNum++) {
      if (onProgress) onProgress(`Leyendo texto del PDF (página ${pNum}/${totalPages})...`);
      const page = await pdf.getPage(pNum);
      const textContent = await page.getTextContent();
      const rowBuckets = [];

      textContent.items.forEach(item => {
        const str = String(item.str || '').trim();
        if (!str) return;
        const x = item.transform[4];
        const y = item.transform[5];
        let bucket = rowBuckets.find(b => Math.abs(b.y - y) < 4.5);
        if (!bucket) {
          bucket = { y, cells: [] };
          rowBuckets.push(bucket);
        }
        bucket.cells.push({ x, str });
      });

      rowBuckets.sort((a, b) => b.y - a.y);
      rowBuckets.forEach(b => {
        b.cells.sort((a, c) => a.x - c.x);
        const lineStr = b.cells.map(c => c.str).join('\t');
        if (lineStr.trim()) reconstructedLines.push(lineStr);
      });
    }

    const fullText = reconstructedLines.join('\n');
    let parsed = parseStructuredTextPriceList(fullText, profile);

    // Si el PDF era escaneado (sin capa de texto), usar Tesseract OCR en página 1..3
    if (parsed.length === 0 && fullText.trim().length < 40) {
      if (onProgress) onProgress('PDF escaneado detectado. Aplicando OCR local...');
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const ocrText = await runLocalTesseractOCR(canvas.toDataURL('image/png'), onProgress);
      parsed = parseStructuredTextPriceList(ocrText, profile);
      return { items: parsed, engine: 'OCR Local (PDF escaneado)', rawText: ocrText };
    }

    return { items: parsed, engine: 'Lector PDF Local (PDF.js)', rawText: fullText };
  }

  // -------------------------------------------------------------------------
  // ENGINE 5: IMAGEN / CAPTURA (GEMINI VISION + FALLBACK TESSERACT.JS OCR)
  // -------------------------------------------------------------------------
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  async function runLocalTesseractOCR(imageSrc, onProgress) {
    if (onProgress) onProgress('Cargando motor OCR (Tesseract.js)...');
    await loadScriptOnce(
      'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
      () => typeof root.Tesseract !== 'undefined'
    );
    const result = await root.Tesseract.recognize(imageSrc, 'spa', {
      logger: (m) => {
        if (m && m.status === 'recognizing text' && onProgress) {
          onProgress(`Reconociendo texto en la imagen (${Math.round((m.progress || 0) * 100)}%)...`);
        }
      }
    });
    return (result && result.data && result.data.text) ? result.data.text : '';
  }

  async function extractFromImageFile(file, profile, onProgress) {
    const dataUrl = await fileToDataUrl(file);
    const mimeType = file.type || 'image/jpeg';
    const base64 = dataUrl.split(',')[1];

    if (getGeminiApiKey()) {
      try {
        const items = await extractWithGeminiVision([{ mimeType, base64 }], profile, onProgress);
        if (items.length > 0) return { items, engine: 'Gemini Vision IA', rawText: '' };
      } catch (errAi) {
        console.warn('[SupplierUpdater] Gemini falló en imagen, pasando a OCR local:', errAi);
        if (onProgress) onProgress('Gemini no respondió; cambiando a OCR local...');
      }
    }

    const ocrText = await runLocalTesseractOCR(dataUrl, onProgress);
    const items = parseStructuredTextPriceList(ocrText, profile);
    return { items, engine: 'OCR Local (Tesseract.js)', rawText: ocrText };
  }

  // -------------------------------------------------------------------------
  // MOTOR DE COMPARACIÓN (DIFF ANTES VS DESPUÉS)
  // -------------------------------------------------------------------------
  function isItemBulkRow(row) {
    if (!row) return false;
    if (row.isBulk === true || /^s[ií]$/i.test(String(row.isBulk || '').trim())) return true;
    const qty = Number(String(row.qtyAprox || '').replace(',', '.'));
    if (isFinite(qty) && qty > 1) return true;
    if (Number(row.cratePrice || 0) > 0 && Number(row.cratePrice || 0) > Number(row.unitPrice || 0)) return true;
    const txt = `${row.note || ''} ${row.name || ''}`.toLowerCase();
    if (/por\s+bulto|caj[oó]n|jaula|\b\d{2,}\s*(?:kg|atados?)\b/.test(txt)) return true;
    return false;
  }

  function findBestExistingMatch(item, currentRows, usedIndices) {
    // 0. Coincidencia exacta por SKU (máxima precisión para Tiendas Chasqui)
    const itemSku = String(item.sku || '').trim().toUpperCase();
    if (itemSku && itemSku.length >= 4) {
      for (let i = 0; i < currentRows.length; i++) {
        if (usedIndices.has(i)) continue;
        if (currentRows[i].sku && currentRows[i].sku === itemSku) {
          usedIndices.add(i);
          return currentRows[i];
        }
      }
    }

    const targetKey = normKey(item.name);
    if (!targetKey) return null;
    const targetBulk = isItemBulkRow(item);
    const targetQty = Number(String(item.qtyAprox || '').replace(',', '.')) || 0;

    // 1. Coincidencia exacta normalizada (respetando bulto vs unidad)
    for (let i = 0; i < currentRows.length; i++) {
      if (usedIndices.has(i)) continue;
      if (isItemBulkRow(currentRows[i]) !== targetBulk) continue;
      if (normKey(currentRows[i].name) === targetKey) {
        usedIndices.add(i);
        return currentRows[i];
      }
    }

    // 2. Coincidencia por tokens conservando números (1 kg NO puede cruzar con 15 kg ni 18 kg)
    const keepToken = (t) => t.length >= 3 || /^\d+$/.test(t);
    const targetTokens = targetKey.split(' ').filter(keepToken);
    if (targetTokens.length === 0) return null;

    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < currentRows.length; i++) {
      if (usedIndices.has(i)) continue;
      const cand = currentRows[i];
      if (isItemBulkRow(cand) !== targetBulk) continue;
      const candQty = Number(String(cand.qtyAprox || '').replace(',', '.')) || 0;
      if (targetQty > 0 && candQty > 0 && Math.abs(targetQty - candQty) > 2) continue;

      const candKey = normKey(cand.name);
      const candTokens = candKey.split(' ').filter(keepToken);
      if (candTokens.length === 0) continue;
      const overlap = targetTokens.filter(t => candTokens.includes(t)).length;
      const score = (2 * overlap) / (targetTokens.length + candTokens.length);
      if (score >= 0.78 && score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      usedIndices.add(bestIdx);
      return currentRows[bestIdx];
    }
    return null;
  }

  function computeSupplierDiff(currentRows, extractedItems) {
    const usedIndices = new Set();
    const rows = [];

    extractedItems.forEach((item, idx) => {
      const existing = findBestExistingMatch(item, currentRows, usedIndices);
      if (!existing) {
        rows.push({
          uid: 'new-' + idx,
          changeType: 'new',
          selected: true,
          matchedRowNumber: null,
          existingName: '',
          oldUnitPrice: 0,
          oldCratePrice: 0,
          pctDelta: null,
          ...item,
          status: 'Activo'
        });
      } else {
        const oldU = Number(existing.unitPrice || 0);
        const newU = Number(item.unitPrice || 0);
        const oldC = Number(existing.cratePrice || 0);
        const newC = Number(item.cratePrice || 0);
        const wasPaused = String(existing.status || '').toLowerCase().includes('paus');
        const unitChanged = Math.abs(oldU - newU) >= 2;
        const crateChanged = newC > 0 && Math.abs(oldC - newC) >= 2;
        const changeType = (unitChanged || crateChanged || wasPaused) ? 'changed' : 'unchanged';
        const pctDelta = (oldU > 0 && newU > 0) ? Math.round(((newU - oldU) / oldU) * 100) : null;

        rows.push({
          uid: 'upd-' + idx,
          changeType,
          selected: changeType !== 'unchanged',
          matchedRowNumber: existing.rowNumber,
          existingName: existing.name,
          oldUnitPrice: oldU,
          oldCratePrice: oldC,
          pctDelta,
          category: existing.category || item.category, // Conservar categoría curada en el Sheet
          note: existing.note || item.note || '',
          name: existing.name, // Mantener el nombre estable de la solapa para no romper referencias en ASIGNACION
          extractedName: item.name,
          producer: existing.producer || item.producer || '',
          unit: item.unit || existing.unit || 'KG',
          qtyAprox: item.qtyAprox !== '' && item.qtyAprox !== undefined ? item.qtyAprox : (existing.qtyAprox || ''),
          certification: existing.certification || item.certification || 'AGRO',
          unitPrice: newU || oldU,
          cratePrice: newC || oldC,
          vigencia: item.vigencia || todayArStr(),
          status: 'Activo',
          isBulk: item.isBulk || existing.isBulk || 'No'
        });
      }
    });

    // Faltantes: estaban Activos en Google Sheets y NO vinieron en la lista nueva
    currentRows.forEach((ex, idx) => {
      if (usedIndices.has(idx)) return;
      const isPaused = String(ex.status || '').toLowerCase().includes('paus');
      if (isPaused) return;
      rows.push({
        uid: 'miss-' + idx,
        changeType: 'missing',
        selected: true,
        matchedRowNumber: ex.rowNumber,
        existingName: ex.name,
        oldUnitPrice: ex.unitPrice,
        oldCratePrice: ex.cratePrice,
        pctDelta: null,
        ...ex,
        status: 'Pausado'
      });
    });

    // Ordenar: cambios primero, luego nuevos, luego faltantes, luego sin cambios
    const order = { changed: 0, new: 1, missing: 2, unchanged: 3 };
    rows.sort((a, b) => (order[a.changeType] ?? 9) - (order[b.changeType] ?? 9));
    return rows;
  }

  // -------------------------------------------------------------------------
  // PUBLICACIÓN HACIA GOOGLE SHEETS (APPS SCRIPT WEBHOOK) + EXPORTACIÓN TSV
  // -------------------------------------------------------------------------
  function buildTsvForManualPaste(profile, diffRows, missingAction) {
    const schema = profile.schema || 'standard_12';
    const lines = [];
    diffRows.forEach(r => {
      if (r.changeType === 'missing') {
        if (missingAction === 'delete') return;
        const st = missingAction === 'pause' ? 'Pausado' : 'Activo';
        if (schema === 'central_14') {
          lines.push([r.category, r.note, r.name, r.producer, r.unit, r.qtyAprox, r.certification, r.unitPrice, r.cratePrice || '', '', r.vigencia, st, r.isBulk || 'No', ''].join('\t'));
        } else {
          lines.push([r.category, r.note, r.name, r.producer, r.unit, r.qtyAprox, r.certification, r.unitPrice, r.cratePrice || '', '', r.vigencia, st].join('\t'));
        }
        return;
      }
      if (schema === 'central_14') {
        lines.push([r.category, r.note, r.name, r.producer, r.unit, r.qtyAprox, r.certification, r.unitPrice, r.cratePrice || '', '', r.vigencia || todayArStr(), 'Activo', r.isBulk || 'No', ''].join('\t'));
      } else {
        lines.push([r.category, r.note, r.name, r.producer, r.unit, r.qtyAprox, r.certification, r.unitPrice, r.cratePrice || '', '', r.vigencia || todayArStr(), 'Activo'].join('\t'));
      }
    });
    return lines.join('\n');
  }

  async function pushDiffToGoogleSheetsWebhook(profile, diffRows, missingAction) {
    const fb = root.ElementalesFirebase;
    let webhookUrl = (fb && fb.sheetsWebhookUrl) || '';
    if (!webhookUrl && typeof localStorage !== 'undefined') {
      try { webhookUrl = (localStorage.getItem('elementales_sheets_webhook_url') || '').trim(); } catch (e) {}
    }
    if (!webhookUrl || !webhookUrl.startsWith('http')) {
      throw new Error('No hay Webhook de Google Apps Script configurado. Configuralo en "Sincronizar Excel / Google Sheets".');
    }

    const upsertItems = diffRows
      .filter(r => r.selected && (r.changeType === 'new' || r.changeType === 'changed' || r.changeType === 'unchanged'))
      .map(r => ({
        matchedName: r.existingName || r.name,
        category: r.category || profile.defaultCategory || 'Almacén',
        note: r.note || '',
        name: r.name,
        producer: r.producer || profile.name,
        unit: r.unit || 'KG',
        qtyAprox: r.qtyAprox !== undefined && r.qtyAprox !== null ? r.qtyAprox : '',
        certification: r.certification || profile.defaultCert || 'AGRO',
        unitPrice: Number(r.unitPrice || 0),
        cratePrice: Number(r.cratePrice || 0),
        vigencia: r.vigencia || todayArStr(),
        status: 'Activo',
        isBulk: r.isBulk || (Number(r.cratePrice || 0) > Number(r.unitPrice || 0) ? 'Sí' : 'No')
      }));

    const missingNames = diffRows
      .filter(r => r.selected && r.changeType === 'missing')
      .map(r => r.existingName || r.name)
      .filter(Boolean);

    const payload = {
      action: 'update_supplier_prices',
      sheetTab: profile.sheetTab,
      schema: profile.schema || 'standard_12',
      providerName: profile.name,
      vigencia: todayArStr(),
      missingAction: missingAction || 'pause',
      items: upsertItems,
      missingNames
    };

    // Enviamos con CORS normal (Content-Type text/plain evita preflight OPTIONS y Apps Script devuelve JSON legible)
    let serverData = null;
    try {
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });
      const rawText = await resp.text();
      let parsed = null;
      try { parsed = JSON.parse(rawText); } catch (e) { parsed = null; }

      if (!resp.ok) {
        throw new Error(`Google Apps Script devolvió error HTTP ${resp.status}. Verificá la implementación del script.`);
      }
      if (!parsed || parsed.result !== 'success' || !parsed.data || typeof parsed.data.updated === 'undefined') {
        throw new Error(
          'Tu Google Apps Script publicado todavía tiene una versión anterior (no soporta "update_supplier_prices"), por eso no se modificó el Excel. ' +
          'Abrí "Sincronizar Excel / Google Sheets" → copiá el nuevo Código Apps Script → en Google Sheets (Extensiones → Apps Script) pegalo y tocá "Implementar → Administrar implementaciones → ✏️ → Nueva versión → Implementar".'
        );
      }
      serverData = parsed.data;
    } catch (err) {
      if (err && err.message && err.message.includes('Google Apps Script')) {
        throw err;
      }
      throw new Error(
        'No se pudo confirmar la escritura en Google Sheets (' + (err.message || err) + '). ' +
        'Verificá que el Webhook en "Sincronizar Excel" tenga el código Apps Script actualizado y esté implementado como "Cualquier persona".'
      );
    }

    saveSourceOverride(profile.sheetTab, {
      lastUpdatedAt: Date.now(),
      lastUpdatedStr: todayArStr(),
      lastUpsertedCount: (serverData.updated || 0) + (serverData.added || 0),
      lastMissingCount: (serverData.paused || 0) + (serverData.deleted || 0)
    });

    return {
      upsertedCount: upsertItems.length,
      missingCount: missingNames.length,
      serverData
    };
  }

  // -------------------------------------------------------------------------
  // CONTROLADOR DE UI DEL MODAL (#modal-supplier-price-updater)
  // -------------------------------------------------------------------------
  const state = {
    profiles: [...DEFAULT_SUPPLIER_PROFILES],
    selectedSheetTab: 'RUMBO ORGANICO',
    activeInputTab: 'pdf', // 'pdf' | 'image' | 'web' | 'text'
    currentSheetRows: [],
    diffRows: [],
    diffFilter: 'all', // 'all' | 'changed' | 'new' | 'missing' | 'unchanged'
    missingAction: 'pause',
    lastEngine: '',
    pendingFile: null
  };

  function getActiveProfile() {
    const customTab = (document.getElementById('spu-custom-tab-input')?.value || '').trim();
    if (state.selectedSheetTab === '__custom__') {
      return {
        id: 'PROV-CUSTOM',
        name: customTab || 'Proveedor Personalizado',
        sheetTab: customTab || 'NUEVO PROVEEDOR',
        schema: 'standard_12',
        defaultMode: state.activeInputTab,
        webUrl: '',
        defaultCategory: 'Almacén',
        defaultCert: 'AGRO',
        notes: 'Solapa personalizada en Google Sheets.'
      };
    }
    return state.profiles.find(p => p.sheetTab === state.selectedSheetTab) || state.profiles[0];
  }

  function setStatus(msg, tone) {
    const box = document.getElementById('spu-status-banner');
    const txt = document.getElementById('spu-status-text');
    if (!box || !txt) return;
    if (!msg) {
      box.classList.add('hidden');
      return;
    }
    const tones = {
      info: 'bg-blue-50 border-blue-200 text-blue-900',
      success: 'bg-emerald-50 border-emerald-200 text-emerald-900',
      warning: 'bg-amber-50 border-amber-200 text-amber-900',
      error: 'bg-rose-50 border-rose-200 text-rose-900'
    };
    box.className = `px-4 py-3 rounded-2xl border text-xs font-bold flex items-center justify-between gap-2 ${tones[tone || 'info']}`;
    txt.textContent = msg;
    box.classList.remove('hidden');
  }

  async function loadCurrentSupplierPreview() {
    const profile = getActiveProfile();
    const infoEl = document.getElementById('spu-current-sheet-info');
    if (infoEl) infoEl.textContent = `⏳ Leyendo solapa "${profile.sheetTab}" desde Google Sheets...`;

    const overrides = getSavedSourceOverrides()[profile.sheetTab] || {};
    const webInp = document.getElementById('spu-web-url-input');
    if (webInp) webInp.value = overrides.webUrl || profile.webUrl || '';

    state.currentSheetRows = await fetchCurrentSupplierSheetRows(profile);
    const activeCount = state.currentSheetRows.filter(r => !String(r.status || '').toLowerCase().includes('paus')).length;
    const pausedCount = state.currentSheetRows.length - activeCount;

    if (infoEl) {
      if (state.currentSheetRows.length > 0) {
        infoEl.innerHTML = `📊 Solapa <strong>${escapeHtml(profile.sheetTab)}</strong>: <strong class="text-emerald-700">${activeCount} activos</strong>${pausedCount ? ` · <span class="text-stone-500">${pausedCount} pausados</span>` : ''}${overrides.lastUpdatedStr ? ` · Última act.: ${escapeHtml(overrides.lastUpdatedStr)}` : ''}`;
      } else {
        infoEl.innerHTML = `📄 Solapa <strong>${escapeHtml(profile.sheetTab)}</strong> lista (sin filas cargadas aún o solapa nueva).`;
      }
    }
  }

  function renderProfileSelect() {
    const sel = document.getElementById('spu-supplier-select');
    if (!sel) return;
    sel.innerHTML = state.profiles.map(p => (
      `<option value="${escapeHtml(p.sheetTab)}" ${p.sheetTab === state.selectedSheetTab ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.sheetTab)})</option>`
    )).join('') + `<option value="__custom__" ${state.selectedSheetTab === '__custom__' ? 'selected' : ''}>➕ Otro proveedor / solapa personalizada...</option>`;
  }

  function switchInputTab(tab) {
    state.activeInputTab = tab;
    ['pdf', 'image', 'web', 'text'].forEach(t => {
      const btn = document.getElementById('spu-tab-btn-' + t);
      const panel = document.getElementById('spu-tab-panel-' + t);
      if (btn) {
        btn.className = t === tab
          ? 'px-3.5 py-2 rounded-xl text-xs font-black bg-stone-900 text-white shadow-xs cursor-pointer transition-all flex items-center gap-1.5'
          : 'px-3.5 py-2 rounded-xl text-xs font-bold bg-stone-100 hover:bg-stone-200 text-stone-700 cursor-pointer transition-all flex items-center gap-1.5';
      }
      if (panel) panel.classList.toggle('hidden', t !== tab);
    });
  }

  function renderDiffSection() {
    const wrap = document.getElementById('spu-diff-section');
    const tbody = document.getElementById('spu-diff-tbody');
    if (!wrap || !tbody) return;

    if (!state.diffRows || state.diffRows.length === 0) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');

    const counts = { all: state.diffRows.length, changed: 0, new: 0, missing: 0, unchanged: 0 };
    let selectedToApply = 0;
    state.diffRows.forEach(r => {
      counts[r.changeType] = (counts[r.changeType] || 0) + 1;
      if (r.selected) selectedToApply++;
    });

    ['all', 'changed', 'new', 'missing', 'unchanged'].forEach(k => {
      const el = document.getElementById('spu-count-' + k);
      if (el) el.textContent = counts[k] || 0;
      const pill = document.getElementById('spu-filter-' + k);
      if (pill) {
        pill.classList.toggle('ring-2', state.diffFilter === k);
        pill.classList.toggle('ring-stone-900', state.diffFilter === k);
      }
    });

    const pubLabel = document.getElementById('spu-publish-btn-label');
    if (pubLabel) pubLabel.textContent = `Aplicar ${selectedToApply} cambio(s) en Google Sheets y Web`;

    const engineBadge = document.getElementById('spu-engine-badge');
    if (engineBadge && state.lastEngine) {
      engineBadge.textContent = `Motor: ${state.lastEngine}`;
      engineBadge.classList.remove('hidden');
    }

    const filtered = state.diffFilter === 'all'
      ? state.diffRows
      : state.diffRows.filter(r => r.changeType === state.diffFilter);

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="py-8 text-center text-stone-400 text-xs font-bold">No hay productos en este filtro.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map(r => {
      const badgeMap = {
        changed: '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">🟡 Precio</span>',
        new: '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900 border border-emerald-300">🟢 Nuevo</span>',
        missing: '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-900 border border-rose-300">🔴 Faltante</span>',
        unchanged: '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-200">⚪ Igual</span>'
      };
      const rowBg = r.changeType === 'changed' ? 'bg-amber-50/35'
        : (r.changeType === 'new' ? 'bg-emerald-50/35'
          : (r.changeType === 'missing' ? 'bg-rose-50/35' : ''));

      const deltaHtml = (r.pctDelta !== null && r.pctDelta !== 0)
        ? `<span class="ml-1 text-[10px] font-mono font-black ${r.pctDelta > 0 ? 'text-rose-700' : 'text-emerald-700'}">(${r.pctDelta > 0 ? '+' : ''}${r.pctDelta}%)</span>`
        : '';

      const isMissing = r.changeType === 'missing';

      return `
        <tr class="border-b border-stone-100 hover:bg-stone-50/80 ${rowBg}">
          <td class="py-2 px-2 text-center w-9">
            <input type="checkbox" ${r.selected ? 'checked' : ''} onchange="ElementalesSupplierUpdater.toggleDiffRow('${escapeHtml(r.uid)}', this.checked)" class="w-4 h-4 rounded border-stone-300 text-emerald-600 cursor-pointer" />
          </td>
          <td class="py-2 px-2 whitespace-nowrap">${badgeMap[r.changeType] || ''}</td>
          <td class="py-2 px-2 min-w-[200px]">
            <input type="text" value="${escapeHtml(r.name)}" ${isMissing ? 'readonly' : ''} onchange="ElementalesSupplierUpdater.editDiffField('${escapeHtml(r.uid)}', 'name', this.value)" class="w-full bg-transparent hover:bg-white focus:bg-white border border-transparent focus:border-emerald-400 rounded-lg px-1.5 py-0.5 text-xs font-bold text-stone-900 outline-none" />
            <div class="flex items-center gap-1.5 px-1.5 mt-0.5 text-[10px] text-stone-500">
              <span>${escapeHtml(r.category || '')}</span>
              ${r.note ? `<span>· ${escapeHtml(r.note)}</span>` : ''}
            </div>
          </td>
          <td class="py-2 px-2 w-24">
            <input type="text" value="${escapeHtml(r.unit || '')}" ${isMissing ? 'readonly' : ''} onchange="ElementalesSupplierUpdater.editDiffField('${escapeHtml(r.uid)}', 'unit', this.value)" class="w-full bg-transparent hover:bg-white focus:bg-white border border-transparent focus:border-emerald-400 rounded-lg px-1.5 py-0.5 text-xs font-semibold text-stone-700 outline-none" />
          </td>
          <td class="py-2 px-2 text-right font-mono text-xs text-stone-500 whitespace-nowrap">
            ${formatARS(r.oldUnitPrice)}
          </td>
          <td class="py-2 px-2 text-right whitespace-nowrap">
            ${isMissing ? `<span class="text-[11px] font-bold text-rose-700">${state.missingAction === 'pause' ? 'Se pausará' : (state.missingAction === 'delete' ? 'Se eliminará' : 'Sin cambios')}</span>` : `
              <div class="inline-flex items-center justify-end gap-0.5">
                <span class="text-stone-400 text-xs font-mono">$</span>
                <input type="number" value="${Number(r.unitPrice || 0)}" onchange="ElementalesSupplierUpdater.editDiffField('${escapeHtml(r.uid)}', 'unitPrice', Number(this.value || 0))" class="w-20 text-right bg-white border border-stone-300 focus:border-emerald-500 rounded-lg px-1.5 py-0.5 font-mono font-black text-xs text-stone-900 outline-none" />
                ${deltaHtml}
              </div>
            `}
          </td>
          <td class="py-2 px-2 text-right whitespace-nowrap">
            ${isMissing ? `<span class="text-[11px] font-mono text-stone-400">${formatARS(r.oldCratePrice)}</span>` : `
              <div class="inline-flex items-center justify-end gap-0.5">
                <span class="text-stone-400 text-xs font-mono">$</span>
                <input type="number" value="${Number(r.cratePrice || 0)}" onchange="ElementalesSupplierUpdater.editDiffField('${escapeHtml(r.uid)}', 'cratePrice', Number(this.value || 0))" class="w-20 text-right bg-white border border-stone-200 focus:border-emerald-500 rounded-lg px-1.5 py-0.5 font-mono font-bold text-xs text-stone-700 outline-none" title="Precio Cajón / Bulto (0 si no aplica)" />
              </div>
            `}
          </td>
        </tr>
      `;
    }).join('');
  }

  // -------------------------------------------------------------------------
  // API PÚBLICA DEL MÓDULO
  // -------------------------------------------------------------------------
  const ElementalesSupplierUpdater = {
    UNIVERSAL_WEB_EXTRACTOR_SCRIPT,

    async openModal(preselectedTab) {
      const modal = document.getElementById('modal-supplier-price-updater');
      if (!modal) return;
      if (preselectedTab) state.selectedSheetTab = preselectedTab;

      renderProfileSelect();
      const profile = getActiveProfile();
      switchInputTab(profile.defaultMode || 'pdf');

      const keyInp = document.getElementById('spu-gemini-key-input');
      if (keyInp) keyInp.value = getGeminiApiKey();
      const keyBadge = document.getElementById('spu-gemini-status-badge');
      if (keyBadge) {
        const hasKey = Boolean(getGeminiApiKey());
        keyBadge.textContent = hasKey ? '🤖 IA Gemini Activa' : '⚙️ Sin API Key (usa motor local)';
        keyBadge.className = hasKey
          ? 'px-2.5 py-1 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200'
          : 'px-2.5 py-1 rounded-full text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-200';
      }

      const scriptPre = document.getElementById('spu-universal-script-code');
      if (scriptPre) scriptPre.textContent = UNIVERSAL_WEB_EXTRACTOR_SCRIPT;

      state.diffRows = [];
      state.diffFilter = 'all';
      renderDiffSection();
      setStatus('', 'info');
      modal.classList.remove('hidden');

      await loadCurrentSupplierPreview();
    },

    closeModal() {
      document.getElementById('modal-supplier-price-updater')?.classList.add('hidden');
    },

    async onSupplierChange(sheetTab) {
      state.selectedSheetTab = sheetTab;
      const customWrap = document.getElementById('spu-custom-tab-wrap');
      if (customWrap) customWrap.classList.toggle('hidden', sheetTab !== '__custom__');
      const profile = getActiveProfile();
      if (profile.defaultMode) switchInputTab(profile.defaultMode);
      state.diffRows = [];
      renderDiffSection();
      setStatus('', 'info');
      await loadCurrentSupplierPreview();
    },

    switchInputTab,

    saveGeminiKeyFromUI() {
      const val = (document.getElementById('spu-gemini-key-input')?.value || '').trim();
      setGeminiApiKey(val);
      const keyBadge = document.getElementById('spu-gemini-status-badge');
      if (keyBadge) {
        keyBadge.textContent = val ? '🤖 IA Gemini Activa' : '⚙️ Sin API Key (usa motor local)';
        keyBadge.className = val
          ? 'px-2.5 py-1 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200'
          : 'px-2.5 py-1 rounded-full text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-200';
      }
      setStatus(val ? '✓ API Key de Gemini guardada en este navegador. PDFs e imágenes usarán IA Vision.' : 'API Key eliminada. Se usará el motor local (PDF.js + OCR).', 'success');
    },

    async handlePdfSelected(file) {
      if (!file) return;
      const profile = getActiveProfile();
      setStatus(`⏳ Analizando PDF "${file.name}"...`, 'info');
      try {
        if (state.currentSheetRows.length === 0) await loadCurrentSupplierPreview();
        const { items, engine, rawText } = await extractFromPDFFile(file, profile, (m) => setStatus('⏳ ' + m, 'info'));
        if (!items || items.length === 0) {
          if (rawText) {
            const ta = document.getElementById('spu-raw-text-input');
            if (ta) ta.value = rawText;
          }
          setStatus('⚠️ No se detectaron filas de precios en el PDF. Si es una imagen escaneada compleja, activá Gemini Vision IA (gratis) arriba o revisá el texto extraído en la pestaña "Texto".', 'warning');
          return;
        }
        state.lastEngine = engine;
        state.diffRows = computeSupplierDiff(state.currentSheetRows, items);
        state.diffFilter = 'all';
        renderDiffSection();
        setStatus(`✅ Se extrajeron ${items.length} productos desde "${file.name}" (${engine}). Revisá los cambios y hacé clic en Aplicar.`, 'success');
      } catch (err) {
        console.error('[SupplierUpdater] PDF error:', err);
        setStatus('❌ Error leyendo PDF: ' + (err.message || err), 'error');
      }
    },

    async handleImageSelected(file) {
      if (!file) return;
      const profile = getActiveProfile();
      // Mostrar vista previa de la imagen
      try {
        const previewImg = document.getElementById('spu-image-preview');
        const previewWrap = document.getElementById('spu-image-preview-wrap');
        if (previewImg && previewWrap) {
          previewImg.src = URL.createObjectURL(file);
          previewWrap.classList.remove('hidden');
        }
      } catch (e) {}

      setStatus(`⏳ Leyendo precios desde la imagen "${file.name || 'captura'}"...`, 'info');
      try {
        if (state.currentSheetRows.length === 0) await loadCurrentSupplierPreview();
        const { items, engine, rawText } = await extractFromImageFile(file, profile, (m) => setStatus('⏳ ' + m, 'info'));
        if (!items || items.length === 0) {
          if (rawText) {
            const ta = document.getElementById('spu-raw-text-input');
            if (ta) ta.value = rawText;
          }
          setStatus('⚠️ No se detectaron productos con precio en la imagen. Tip: para fotos o tablas con muchas columnas, agregá tu API Key gratuita de Gemini Vision arriba.', 'warning');
          return;
        }
        state.lastEngine = engine;
        state.diffRows = computeSupplierDiff(state.currentSheetRows, items);
        state.diffFilter = 'all';
        renderDiffSection();
        setStatus(`✅ Se extrajeron ${items.length} productos desde la imagen (${engine}). Revisá la tabla comparativa abajo.`, 'success');
      } catch (err) {
        console.error('[SupplierUpdater] Image error:', err);
        setStatus('❌ Error leyendo imagen: ' + (err.message || err), 'error');
      }
    },

    async runWebExtraction() {
      const profile = getActiveProfile();
      const url = (document.getElementById('spu-web-url-input')?.value || '').trim();
      if (!url) {
        setStatus('⚠️ Ingresá la URL de la tienda o planilla (ej. https://tiendaschasqui.ar/centralcooperativa).', 'warning');
        return;
      }
      saveSourceOverride(profile.sheetTab, { webUrl: url });
      setStatus('⏳ Extrayendo precios en vivo desde la web...', 'info');
      try {
        if (state.currentSheetRows.length === 0) await loadCurrentSupplierPreview();
        const items = await extractFromWebUrl(url, profile, (m) => setStatus('⏳ ' + m, 'info'));
        if (!items || items.length === 0) {
          setStatus('⚠️ No se encontraron productos con precio en esa URL.', 'warning');
          return;
        }
        state.lastEngine = extractChasquiSlug(url) ? 'API Tiendas Chasqui En Vivo' : 'Extractor Web';
        state.diffRows = computeSupplierDiff(state.currentSheetRows, items);
        state.diffFilter = 'all';
        renderDiffSection();
        setStatus(`✅ ¡${items.length} productos descargados en vivo! Revisá las diferencias y aplicá los cambios en 1 clic.`, 'success');
      } catch (err) {
        console.error('[SupplierUpdater] Web error:', err);
        setStatus('❌ ' + (err.message || err), 'error');
      }
    },

    async runRawTextExtraction() {
      const profile = getActiveProfile();
      const raw = (document.getElementById('spu-raw-text-input')?.value || '').trim();
      if (!raw) {
        setStatus('⚠️ Pegá primero el texto, mensaje de WhatsApp, CSV o JSON extraído.', 'warning');
        return;
      }
      setStatus('⏳ Procesando texto pegado...', 'info');
      try {
        if (state.currentSheetRows.length === 0) await loadCurrentSupplierPreview();
        const items = parseStructuredTextPriceList(raw, profile);
        if (!items || items.length === 0) {
          setStatus('⚠️ No se pudieron detectar líneas con producto + precio (ej. "Gírgolas 1 kg $20.000").', 'warning');
          return;
        }
        state.lastEngine = raw.startsWith('[') || raw.startsWith('{') ? 'JSON / Script Web' : 'Parser de Texto / WhatsApp';
        state.diffRows = computeSupplierDiff(state.currentSheetRows, items);
        state.diffFilter = 'all';
        renderDiffSection();
        setStatus(`✅ Se detectaron ${items.length} productos. Revisá el comparador abajo antes de aplicar.`, 'success');
      } catch (err) {
        setStatus('❌ Error procesando texto: ' + (err.message || err), 'error');
      }
    },

    setDiffFilter(f) {
      state.diffFilter = f;
      renderDiffSection();
    },

    setMissingAction(action) {
      state.missingAction = action || 'pause';
      state.diffRows.forEach(r => {
        if (r.changeType === 'missing') {
          r.selected = (state.missingAction !== 'keep');
        }
      });
      renderDiffSection();
    },

    toggleDiffRow(uid, checked) {
      const row = state.diffRows.find(r => r.uid === uid);
      if (row) row.selected = !!checked;
      renderDiffSection();
    },

    editDiffField(uid, field, val) {
      const row = state.diffRows.find(r => r.uid === uid);
      if (!row) return;
      row[field] = val;
      if (field === 'unitPrice') {
        row.selected = true;
        if (row.oldUnitPrice > 0 && val > 0) {
          row.pctDelta = Math.round(((val - row.oldUnitPrice) / row.oldUnitPrice) * 100);
        }
      }
      renderDiffSection();
    },

    selectAllChangedAndNew() {
      state.diffRows.forEach(r => {
        r.selected = (r.changeType === 'changed' || r.changeType === 'new' || (r.changeType === 'missing' && state.missingAction !== 'keep'));
      });
      renderDiffSection();
    },

    copyUniversalWebScript() {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(UNIVERSAL_WEB_EXTRACTOR_SCRIPT)
          .then(() => setStatus('✓ Script Web Universal copiado. Abrí la página del proveedor, presioná F12 → Consola, pegalo y presioná Enter.', 'success'))
          .catch(() => setStatus('No se pudo copiar automáticamente; seleccionalo manualmente desde el recuadro.', 'warning'));
      }
    },

    copyDiffAsTsv() {
      const profile = getActiveProfile();
      const tsv = buildTsvForManualPaste(profile, state.diffRows, state.missingAction);
      if (!tsv) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(tsv)
          .then(() => setStatus(`✓ Tabla copiada (TSV). Podés pegarla directo en la solapa "${profile.sheetTab}" de Google Sheets.`, 'success'))
          .catch(() => setStatus('No se pudo copiar al portapapeles.', 'warning'));
      }
    },

    async publishChanges() {
      const profile = getActiveProfile();
      const selectedCount = state.diffRows.filter(r => r.selected).length;
      if (selectedCount === 0) {
        setStatus('⚠️ No hay cambios tildados para aplicar.', 'warning');
        return;
      }

      const ok = typeof root.elementalesConfirm === 'function'
        ? await root.elementalesConfirm({
            title: `¿Actualizar "${profile.name}"?`,
            message: `Se enviarán ${selectedCount} cambio(s) a la solapa "${profile.sheetTab}" en Google Sheets y luego se refrescará el catálogo de la web.`,
            confirmText: 'Sí, actualizar precios',
            tone: 'primary',
            icon: '⚡'
          })
        : window.confirm(`¿Enviar ${selectedCount} cambio(s) a "${profile.sheetTab}"?`);
      if (!ok) return;

      const btn = document.getElementById('spu-publish-btn');
      if (btn) btn.disabled = true;

      try {
        setStatus(`⏳ Enviando ${selectedCount} actualización(es) a la solapa "${profile.sheetTab}" en Google Sheets...`, 'info');
        const res = await pushDiffToGoogleSheetsWebhook(profile, state.diffRows, state.missingAction);

        const sd = res.serverData || {};
        const detailTxt = `${sd.updated || 0} actualizados · ${sd.added || 0} nuevos${sd.paused ? ` · ${sd.paused} pausados` : ''}${sd.deleted ? ` · ${sd.deleted} eliminados` : ''}`;
        setStatus(`⏳ Google Sheets confirmó cambios en "${profile.sheetTab}" (${detailTxt}). Sincronizando BASE DE DATOS UNIFICADA y web...`, 'info');
        await new Promise(r => setTimeout(r, 2200));

        if (typeof root.syncCatalogFromGoogleSheetUI === 'function') {
          await root.syncCatalogFromGoogleSheetUI();
        }
        if (typeof root._adminComparisonCache !== 'undefined') {
          root._adminComparisonCache = null;
        }
        await loadCurrentSupplierPreview();

        // Quitar de la vista los ítems ya aplicados con éxito
        const appliedUids = new Set(state.diffRows.filter(r => r.selected).map(r => r.uid));
        state.diffRows = state.diffRows.filter(r => !appliedUids.has(r.uid));
        renderDiffSection();

        setStatus(`✅ ¡Listo! Confirmado en Google Sheets "${profile.sheetTab}" (${detailTxt}) y sincronizado en la web.`, 'success');
        if (typeof root.showElementalesToast === 'function') {
          root.showElementalesToast(`✓ ${profile.name} actualizado en Excel (${detailTxt}) y en la web.`, 'success');
        }
      } catch (err) {
        console.error('[SupplierUpdater] Publish error:', err);
        setStatus('❌ Error publicando cambios: ' + (err.message || err), 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    }
  };

  // Permitir pegar imagen directamente con Ctrl+V cuando el modal está abierto en la pestaña Imagen
  document.addEventListener('paste', (e) => {
    const modal = document.getElementById('modal-supplier-price-updater');
    if (!modal || modal.classList.contains('hidden')) return;
    if (state.activeInputTab !== 'image') return;
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          ElementalesSupplierUpdater.handleImageSelected(file);
          return;
        }
      }
    }
  });

  root.ElementalesSupplierUpdater = ElementalesSupplierUpdater;
})(typeof window !== 'undefined' ? window : globalThis);
