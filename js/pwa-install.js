/* ============================================================================
 * Elementales Comunidad · Gestor Inteligente de Instalación PWA
 * - Registra /sw.js (network-first, sin caché agresivo)
 * - Detecta si la app ya está instalada (no vuelve a molestar nunca más)
 * - Cadencia respetuosa anti-saturación: máximo 3 avisos (0d -> 3d -> 7d)
 * - Soporte nativo para Android/Chrome/Edge + guía visual simple para iPhone/iPad
 * ============================================================================ */
(function () {
  'use strict';

  var pathnameLower = (window.location && window.location.pathname || '').toLowerCase();
  var APP_PROFILE = pathnameLower.indexOf('gestionelemental') !== -1
    ? {
        id: 'gestion',
        storageKey: 'elementales_pwa_state_gestion_v1',
        name: 'Gestión Elemental',
        title: 'Instalá la App de Gestión Elemental',
        sub: 'Recibí alertas de nuevos pedidos y gestioná todo desde tu celular.',
        iosTitle: 'Instalar Gestión Elemental en iPhone',
        iosSub: 'Queda como una app independiente con ícono propio y alertas',
        icon: '/public/assets/icons/icon-gestion-192.png',
        accent: '#1c3124',
        accentHover: '#14261c'
      }
    : (pathnameLower.indexOf('comprasemanal') !== -1
        ? {
            id: 'semanal',
            storageKey: 'elementales_pwa_state_semanal_v1',
            name: 'Pedidos Elementales',
            title: 'Instalá la App de Compra Semanal',
            sub: 'Pedí más rápido y recibí avisos de apertura, nafta y retiro.',
            iosTitle: 'Agregar Compra Semanal a tu iPhone',
            iosSub: 'En 2 pasos queda como app en tu inicio con avisos',
            icon: '/public/assets/icons/icon-192.png',
            accent: '#586b35',
            accentHover: '#47572a'
          }
        : {
            id: 'main',
            storageKey: 'elementales_pwa_state_v1',
            name: 'Elementales Comunidad',
            title: 'Llevá Elementales en tu celular',
            sub: 'Acceso directo desde tu pantalla de inicio, sin ocupar espacio.',
            iosTitle: 'Agregar Elementales a tu iPhone',
            iosSub: 'En 2 pasos queda con nuestro logo en tu inicio',
            icon: '/public/assets/icons/emblem_clean_transparent.png',
            accent: '#a6634f',
            accentHover: '#8f503d'
          });

  var STORAGE_KEY = APP_PROFILE.storageKey;
  var MAX_AUTO_PROMPTS = 3;
  // Espera tras cada cierre: 1er cierre = 3 días, 2do cierre = 7 días
  var COOLDOWN_DAYS = [0, 3, 7];
  var SHOW_DELAY_MS = 3500;

  var deferredPrompt = null;
  var bannerEl = null;
  var iosModalEl = null;
  var showTimer = null;

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { installed: false, dismissCount: 0, lastDismissAt: 0, neverAsk: false };
      var parsed = JSON.parse(raw);
      return {
        installed: !!parsed.installed,
        dismissCount: Number(parsed.dismissCount) || 0,
        lastDismissAt: Number(parsed.lastDismissAt) || 0,
        neverAsk: !!parsed.neverAsk
      };
    } catch (e) {
      return { installed: false, dismissCount: 0, lastDismissAt: 0, neverAsk: false };
    }
  }

  function saveState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function isStandaloneMode() {
    if (window.matchMedia && (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: window-controls-overlay)').matches
    )) {
      return true;
    }
    if (window.navigator && window.navigator.standalone === true) return true;
    if (document.referrer && document.referrer.indexOf('android-app://') === 0) return true;
    return false;
  }

  function isIOSDevice() {
    var ua = window.navigator.userAgent || '';
    var iOS = /iphone|ipad|ipod/i.test(ua);
    var iPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    return iOS || iPadOS;
  }

  function isAlreadyInstalled() {
    if (isStandaloneMode()) {
      var s = loadState();
      if (!s.installed) {
        s.installed = true;
        saveState(s);
      }
      return true;
    }
    return loadState().installed === true;
  }

  function canAutoPrompt() {
    if (isAlreadyInstalled()) return false;
    var s = loadState();
    if (s.neverAsk) return false;
    if (s.dismissCount >= MAX_AUTO_PROMPTS) return false;

    if (s.dismissCount > 0 && s.lastDismissAt > 0) {
      var waitDays = COOLDOWN_DAYS[Math.min(s.dismissCount, COOLDOWN_DAYS.length - 1)] || 7;
      var waitMs = waitDays * 24 * 60 * 60 * 1000;
      if (Date.now() - s.lastDismissAt < waitMs) {
        return false;
      }
    }
    return true;
  }

  function recordDismiss(permanent) {
    var s = loadState();
    s.dismissCount = (s.dismissCount || 0) + 1;
    s.lastDismissAt = Date.now();
    if (permanent) s.neverAsk = true;
    saveState(s);
  }

  function markInstalled() {
    var s = loadState();
    s.installed = true;
    saveState(s);
    hideBanner();
    closeIOSModal();
    updateManualTriggers();
  }

  function injectStyles() {
    if (document.getElementById('elementales-pwa-styles')) return;
    var style = document.createElement('style');
    style.id = 'elementales-pwa-styles';
    style.textContent = [
      '#el-pwa-banner {',
      '  position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%) translateY(18px);',
      '  width: calc(100% - 28px); max-width: 430px; z-index: 45;',
      '  background: rgba(252, 249, 244, 0.97); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);',
      '  border: 1.5px solid rgba(184, 115, 92, 0.36); border-radius: 20px;',
      '  box-shadow: 0 14px 36px -8px rgba(45, 31, 24, 0.18), 0 4px 12px -2px rgba(166, 99, 79, 0.10);',
      '  padding: 14px 16px; font-family: "Outfit", system-ui, -apple-system, sans-serif;',
      '  color: #2c2420; opacity: 0; transition: opacity 0.28s ease, transform 0.32s cubic-bezier(0.16, 1, 0.3, 1), bottom 0.25s ease;',
      '}',
      '#el-pwa-banner.el-pwa-visible { opacity: 1; transform: translateX(-50%) translateY(0); }',
      '#el-pwa-banner.el-pwa-elevated { bottom: 86px; }',
      '.el-pwa-row { display: flex; align-items: center; gap: 12px; }',
      '.el-pwa-icon { width: 46px; height: 46px; border-radius: 13px; background: #f4ece2; border: 1px solid rgba(184, 115, 92, 0.25); display: flex; align-items: center; justify-content: center; flex-shrink: 0; padding: 6px; }',
      '.el-pwa-icon img { width: 100%; height: 100%; object-fit: contain; display: block; }',
      '.el-pwa-copy { flex: 1; min-width: 0; text-align: left; }',
      '.el-pwa-title { font-weight: 700; font-size: 14.5px; line-height: 1.25; color: #2a211d; margin: 0 0 2px 0; }',
      '.el-pwa-sub { font-weight: 400; font-size: 12.5px; line-height: 1.35; color: #61554d; margin: 0; }',
      '.el-pwa-close { background: transparent; border: none; color: #8c7e74; font-size: 16px; line-height: 1; padding: 4px 6px; cursor: pointer; align-self: flex-start; border-radius: 8px; }',
      '.el-pwa-close:hover { background: rgba(166, 99, 79, 0.1); color: #3d312b; }',
      '.el-pwa-actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 12px; padding-top: 10px; border-top: 1px solid rgba(184, 115, 92, 0.16); }',
      '.el-pwa-btn-primary { background: ' + APP_PROFILE.accent + '; color: #ffffff; border: none; border-radius: 999px; padding: 9px 18px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; transition: background 0.18s ease, transform 0.12s ease; }',
      '.el-pwa-btn-primary:hover { background: ' + APP_PROFILE.accentHover + '; }',
      '.el-pwa-btn-primary:active { transform: scale(0.97); }',
      '.el-pwa-secondary-group { display: flex; align-items: center; gap: 12px; }',
      '.el-pwa-btn-ghost { background: transparent; border: none; color: #6e6158; font-size: 12.5px; font-weight: 500; cursor: pointer; padding: 6px 4px; font-family: inherit; }',
      '.el-pwa-btn-ghost:hover { color: #2c2420; text-decoration: underline; }',
      '.el-pwa-btn-never { color: #9a8c82; font-size: 11.5px; }',
      '#el-pwa-ios-backdrop { position: fixed; inset: 0; z-index: 90; background: rgba(30, 23, 19, 0.45); backdrop-filter: blur(4px); display: flex; align-items: flex-end; justify-content: center; padding: 16px; font-family: "Outfit", system-ui, -apple-system, sans-serif; }',
      '@media (min-width: 640px) { #el-pwa-ios-backdrop { align-items: center; } }',
      '.el-pwa-ios-card { width: 100%; max-width: 390px; background: #fcfaf7; border: 1.5px solid rgba(184, 115, 92, 0.35); border-radius: 24px; padding: 22px 20px 18px; box-shadow: 0 22px 50px rgba(28, 21, 17, 0.25); color: #2c2420; text-align: left; }',
      '.el-pwa-ios-head { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }',
      '.el-pwa-ios-steps { list-style: none; margin: 0 0 18px 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }',
      '.el-pwa-ios-steps li { display: flex; align-items: flex-start; gap: 11px; font-size: 13.5px; line-height: 1.4; color: #473d37; }',
      '.el-pwa-ios-num { width: 24px; height: 24px; border-radius: 50%; background: #f2e6dc; color: #9e5b45; font-weight: 700; font-size: 12.5px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; margin-top: 1px; }',
      '.el-pwa-ios-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; }'
    ].join('\n');
    document.head.appendChild(style);
  }

  function syncCartOffset() {
    if (!bannerEl) return;
    var cartBar = document.getElementById('mobile-floating-cart');
    var cartVisible = cartBar && !cartBar.classList.contains('hidden') && window.innerWidth < 640;
    if (cartVisible) {
      bannerEl.classList.add('el-pwa-elevated');
    } else {
      bannerEl.classList.remove('el-pwa-elevated');
    }
  }

  function hideBanner() {
    if (bannerEl && bannerEl.parentNode) {
      bannerEl.classList.remove('el-pwa-visible');
      var el = bannerEl;
      bannerEl = null;
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 280);
    }
  }

  function closeIOSModal() {
    if (iosModalEl && iosModalEl.parentNode) {
      iosModalEl.parentNode.removeChild(iosModalEl);
      iosModalEl = null;
    }
  }

  function openIOSModal(forceGenericGuide) {
    closeIOSModal();
    injectStyles();
    hideBanner();

    var isIOS = isIOSDevice();
    var stepsHtml = isIOS
      ? '<li><span class="el-pwa-ios-num">1</span><span>Tocá el botón <strong>Compartir</strong> (el cuadradito con la flecha hacia arriba <strong>⬆</strong>) en la barra inferior de Safari.</span></li>' +
        '<li><span class="el-pwa-ios-num">2</span><span>Deslizá hacia abajo y elegí <strong>«Agregar a inicio»</strong>, luego tocá <strong>Agregar</strong>.</span></li>' +
        '<li><span class="el-pwa-ios-num">3</span><span>Abrí <strong>' + APP_PROFILE.name + '</strong> desde tu pantalla de inicio y tocá la campanita 🔔 para activar las notificaciones.</span></li>'
      : '<li><span class="el-pwa-ios-num">1</span><span>Abrí el menú del navegador (los <strong>3 puntitos ⋮</strong> arriba a la derecha en Chrome/Edge).</span></li>' +
        '<li><span class="el-pwa-ios-num">2</span><span>Elegí <strong>«Instalar aplicación»</strong> o <strong>«Agregar a la pantalla principal»</strong> y confirmá.</span></li>' +
        '<li><span class="el-pwa-ios-num">3</span><span>Abrí <strong>' + APP_PROFILE.name + '</strong> desde el ícono instalado y activá las notificaciones en la campanita 🔔.</span></li>';

    var backdrop = document.createElement('div');
    backdrop.id = 'el-pwa-ios-backdrop';
    backdrop.innerHTML =
      '<div class="el-pwa-ios-card" role="dialog" aria-modal="true" aria-label="Instalar ' + APP_PROFILE.name + '">' +
        '<div class="el-pwa-ios-head">' +
          '<div class="el-pwa-icon" style="padding:3px;overflow:hidden;"><img src="' + APP_PROFILE.icon + '" alt="' + APP_PROFILE.name + '" style="border-radius:10px;" /></div>' +
          '<div>' +
            '<h3 class="el-pwa-title" style="font-size:16px;">' + (isIOS ? APP_PROFILE.iosTitle : ('Instalar ' + APP_PROFILE.name)) + '</h3>' +
            '<p class="el-pwa-sub">' + APP_PROFILE.iosSub + '</p>' +
          '</div>' +
        '</div>' +
        '<ol class="el-pwa-ios-steps">' + stepsHtml + '</ol>' +
        '<div class="el-pwa-ios-foot">' +
          '<button type="button" class="el-pwa-btn-ghost" id="el-pwa-ios-done">Ya la instalé</button>' +
          '<button type="button" class="el-pwa-btn-primary" id="el-pwa-ios-ok">Entendido</button>' +
        '</div>' +
      '</div>';

    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) {
        recordDismiss(false);
        closeIOSModal();
      }
    });

    document.body.appendChild(backdrop);
    iosModalEl = backdrop;

    var btnOk = document.getElementById('el-pwa-ios-ok');
    var btnDone = document.getElementById('el-pwa-ios-done');
    if (btnOk) {
      btnOk.addEventListener('click', function () {
        recordDismiss(false);
        closeIOSModal();
      });
    }
    if (btnDone) {
      btnDone.addEventListener('click', function () {
        markInstalled();
      });
    }
  }

  function triggerNativeInstall() {
    if (isIOSDevice()) {
      openIOSModal();
      return;
    }
    if (!deferredPrompt) {
      openIOSModal(true);
      return;
    }

    var promptEvent = deferredPrompt;
    deferredPrompt = null;
    hideBanner();

    promptEvent.prompt();
    promptEvent.userChoice.then(function (choice) {
      if (choice && choice.outcome === 'accepted') {
        markInstalled();
      } else {
        recordDismiss(false);
      }
      updateManualTriggers();
    }).catch(function () {
      updateManualTriggers();
    });
  }

  function showBanner(mode) {
    if (bannerEl || isAlreadyInstalled()) return;
    injectStyles();

    var state = loadState();
    var showNeverBtn = state.dismissCount >= 1;
    var ctaLabel = mode === 'ios' ? 'Cómo agregarla' : 'Instalar app';

    var div = document.createElement('div');
    div.id = 'el-pwa-banner';
    div.setAttribute('role', 'region');
    div.setAttribute('aria-label', 'Instalar Elementales Comunidad');
    div.innerHTML =
      '<div class="el-pwa-row">' +
        '<div class="el-pwa-icon" style="padding:3px;overflow:hidden;"><img src="' + APP_PROFILE.icon + '" alt="' + APP_PROFILE.name + '" style="border-radius:10px;" /></div>' +
        '<div class="el-pwa-copy">' +
          '<p class="el-pwa-title">' + APP_PROFILE.title + '</p>' +
          '<p class="el-pwa-sub">' + APP_PROFILE.sub + '</p>' +
        '</div>' +
        '<button type="button" class="el-pwa-close" aria-label="Cerrar" title="Cerrar">✕</button>' +
      '</div>' +
      '<div class="el-pwa-actions">' +
        '<div class="el-pwa-secondary-group">' +
          '<button type="button" class="el-pwa-btn-ghost" data-action="later">Ahora no</button>' +
          (showNeverBtn ? '<button type="button" class="el-pwa-btn-ghost el-pwa-btn-never" data-action="never">No mostrar más</button>' : '') +
        '</div>' +
        '<button type="button" class="el-pwa-btn-primary" data-action="install">' + ctaLabel + '</button>' +
      '</div>';

    div.querySelector('.el-pwa-close').addEventListener('click', function () {
      recordDismiss(false);
      hideBanner();
    });
    div.querySelector('[data-action="later"]').addEventListener('click', function () {
      recordDismiss(false);
      hideBanner();
    });
    var neverBtn = div.querySelector('[data-action="never"]');
    if (neverBtn) {
      neverBtn.addEventListener('click', function () {
        recordDismiss(true);
        hideBanner();
      });
    }
    div.querySelector('[data-action="install"]').addEventListener('click', function () {
      triggerNativeInstall();
    });

    document.body.appendChild(div);
    bannerEl = div;
    syncCartOffset();

    // Animar entrada suave
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (bannerEl) bannerEl.classList.add('el-pwa-visible');
      });
    });
  }

  function scheduleAutoBanner(mode) {
    if (!canAutoPrompt()) return;
    if (showTimer) clearTimeout(showTimer);
    showTimer = setTimeout(function () {
      if (canAutoPrompt()) {
        showBanner(mode);
      }
    }, SHOW_DELAY_MS);
  }

  function updateManualTriggers() {
    var triggers = document.querySelectorAll('[data-pwa-install-trigger]');
    var installed = isAlreadyInstalled();
    // Mostrar siempre el botón manual mientras la app no esté instalada (abre diálogo nativo o guía paso a paso)
    var canManual = !installed;

    for (var i = 0; i < triggers.length; i++) {
      var el = triggers[i];
      if (canManual) {
        el.style.display = '';
        el.removeAttribute('hidden');
      } else {
        el.style.display = 'none';
      }
    }
  }

  function bindManualTriggers() {
    document.addEventListener('click', function (e) {
      var trigger = e.target && e.target.closest ? e.target.closest('[data-pwa-install-trigger]') : null;
      if (!trigger) return;
      e.preventDefault();
      triggerNativeInstall();
    });
  }

  // 1. Registrar Service Worker liviano
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    });
  }

  // 2. Interceptar evento nativo de instalación (Android / Chrome / Edge)
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    updateManualTriggers();
    scheduleAutoBanner('native');
  });

  // 3. Escuchar cuando la persona completa la instalación
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    markInstalled();
  });

  // 4. Observar cambios en barra de carrito móvil para no superponer nunca
  window.addEventListener('resize', syncCartOffset);

  // 5. Inicialización al cargar DOM (incluye detección iOS + chequeo apps relacionadas)
  function onReady() {
    bindManualTriggers();

    if (navigator.getInstalledRelatedApps) {
      navigator.getInstalledRelatedApps().then(function (apps) {
        if (apps && apps.length > 0) {
          markInstalled();
        }
      }).catch(function () {});
    }

    if (isAlreadyInstalled()) {
      updateManualTriggers();
      return;
    }

    updateManualTriggers();

    // En iOS/Safari no existe beforeinstallprompt: mostramos el aviso suave según cadencia
    if (isIOSDevice()) {
      scheduleAutoBanner('ios');
    }

    // Observar visibilidad de #mobile-floating-cart en comprasemanal
    var cartBar = document.getElementById('mobile-floating-cart');
    if (cartBar && window.MutationObserver) {
      var obs = new MutationObserver(syncCartOffset);
      obs.observe(cartBar, { attributes: true, attributeFilter: ['class'] });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    onReady();
  }

  // API pública por si se quiere invocar desde cualquier botón del sitio
  window.ElementalesPWA = {
    install: triggerNativeInstall,
    isInstalled: isAlreadyInstalled,
    resetCadenceForTest: function () {
      try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    }
  };
})();
