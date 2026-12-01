/* Kiosco welcome.bezares.com */
(function () {
  'use strict';

  var API = 'api/kiosk-config.php';
  var POLL_MS = 60000;           // comprobar cambios cada minuto
  var CACHE_KEY = 'wk-config';   // copia local para funcionar sin red

  var cfg = null;
  var welcomeTimer = null, welcomeSwap = null;
  var modal = null, pending = null, idleTimer = null;
  var $ = function (s) { return document.querySelector(s); };

  /* ---------------- Estadísticas de interacción ---------------- */
  // Eventos agregados (sin datos personales) para la página de estadísticas del panel.
  // La vista previa del panel (?preview=1) no cuenta.
  var PREVIEW = /[?&]preview=1/.test(location.search);

  /* ---------------- Diagnóstico (abrir el kiosco con ?diag=1) ---------------- */
  // Muestra en pantalla qué pasa con el vídeo (caché, descarga, errores de reproducción) para poder
  // averiguar por qué no se ve en un dispositivo concreto. Sin ?diag=1 no hace nada.
  var DIAG = /[?&]diag=1/.test(location.search), diagBox = null, diagLines = [];
  function diag(msg) {
    if (!DIAG) return;
    var t = new Date().toTimeString().slice(0, 8);
    diagLines.push(t + '  ' + msg);
    if (diagLines.length > 14) diagLines.shift();
    if (!diagBox) {
      diagBox = document.createElement('pre');
      diagBox.style.cssText = 'position:fixed;left:8px;right:8px;top:8px;z-index:999;margin:0;padding:8px;'
        + 'background:rgba(0,0,0,.8);color:#7fff7f;font:12px/1.35 monospace;white-space:pre-wrap;pointer-events:none';
      document.body.appendChild(diagBox);
    }
    diagBox.textContent = navigator.userAgent + '\nCache Storage: ' + (window.caches ? 'sí' : 'NO')
      + ' · contexto seguro: ' + (window.isSecureContext ? 'sí' : 'NO') + '\n\n' + diagLines.join('\n');
  }
  var started = false;
  function track(e, extra) {
    if (PREVIEW || !cfg || !cfg.track) return;
    var body = { t: cfg.track, e: e };
    for (var k in extra) body[k] = extra[k];
    var data = JSON.stringify(body);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon('api/track.php', new Blob([data], { type: 'application/json' }))) return;
    } catch (err) {}
    try { fetch('api/track.php', { method: 'POST', body: data, keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'application/json' } }); } catch (err) {}
  }

  // Suscripciones a la newsletter = clics en el botón de enviar del formulario de Bezares Mailing.
  // Funciona con Bezares Mailing tal cual, sin cambios: el formulario (otro dominio) solo avisa de su altura,
  // lo que sirve para saber que la ventana contiene ese formulario. Cada envío recarga el iframe, así que
  // cada recarga posterior a la primera carga cuenta como un envío, salvo la recarga automática del modo
  // kiosco, que llega N segundos después del mensaje mostrado tras un envío (ajuste «segundos del mensaje»
  // en Apariencia, el mismo valor que en Bezares Mailing; por defecto 5).
  var mail = null; // { entry (ventana precargada), icon, loads, lastLoad, afterSubmit }
  window.addEventListener('message', function (e) {
    if (!e.data || typeof e.data.bezaresMailingHeight !== 'number') return;
    Object.keys(frames).forEach(function (k) { if (frames[k].fr.contentWindow === e.source) frames[k].isMailing = true; });
  });
  function mailFrameLoaded() {
    if (!mail) return;
    var now = Date.now(), k = (cfg && cfg.mailing_kiosk_secs) || 5;
    if (mail.loads > 0 && mail.entry.isMailing) {
      var dt = (now - mail.lastLoad) / 1000;
      var autoRefresh = mail.afterSubmit && dt >= k - 1.5 && dt <= k + 3;
      if (!autoRefresh) track('nl', { i: mail.icon }); // recarga provocada por un envío del formulario
      mail.afterSubmit = !autoRefresh;
    }
    mail.loads++;
    mail.lastLoad = now;
  }

  /* ---------------- Carga de configuración ---------------- */
  function load() {
    return fetch(API + '?t=' + Date.now(), { cache: 'no-store', credentials: 'omit' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
  }

  function saveLocal(c) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (e) {} }
  function readLocal() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (e) { return null; } }

  function cssUrl(p) { return 'url("' + encodeURI(p).replace(/"/g, '%22') + '")'; }

  /* ---------------- Vista previa en directo (panel) ---------------- */
  // En la vista previa del panel (?preview=1), el panel envía los valores que se están escribiendo, sin
  // guardar, y se pintan encima de la configuración guardada. Solo se aceptan mensajes de la ventana que
  // contiene la vista previa y del mismo origen. El kiosco real no escucha estos mensajes.
  var baseCfg = null, liveVals = null;
  // Claves que el servidor sustituye por las del tema oscuro cuando está activo
  var THEMED = ['page_bg', 'welcome_color', 'welcome_color2', 'text_color', 'line_color', 'footer_title_color',
                'footer_bg', 'footer_fg', 'footer_strip'];
  function withLive(c) {
    if (!liveVals) return c;
    var out = {}, k;
    for (k in c) out[k] = c[k];
    var common = liveVals.common || {}, themed = (c.theme === 'dark' ? liveVals.dark : liveVals.light) || {};
    for (k in common) out[k] = common[k];
    for (k in themed) if (THEMED.indexOf(k) !== -1 || k === 'logo_tile') out[k] = themed[k];
    return out;
  }
  function apply(c) {
    baseCfg = c;
    render(withLive(c));
  }
  if (PREVIEW && window.parent !== window) {
    window.addEventListener('message', function (e) {
      if (e.origin !== location.origin || e.source !== window.parent) return;
      var d = e.data;
      if (!d || d.type !== 'wk-live') return;
      liveVals = d.values || null;
      if (baseCfg) render(withLive(baseCfg));
    });
    try { window.parent.postMessage({ type: 'wk-preview-ready' }, location.origin); } catch (err) {}
  }

  /* ---------------- Pintar ---------------- */
  function render(c) {
    cfg = c;
    var r = document.documentElement.style;
    r.setProperty('--page-bg', c.page_bg);
    r.setProperty('--welcome-color', c.welcome_color);
    r.setProperty('--text-color', c.text_color);
    r.setProperty('--line-color', c.line_color);
    r.setProperty('--footer-bg', c.footer_bg);
    r.setProperty('--footer-fg', c.footer_fg);
    r.setProperty('--footer-strip', c.footer_strip || 'transparent');
    r.setProperty('--footer-strip-h', (c.footer_strip_height || 0) + 'vh');
    r.setProperty('--footer-title-color', c.footer_title_color || '#12100b');

    var ft = $('#footer-title');
    ft.textContent = c.footer_title || '';
    ft.hidden = !(c.footer_title || '').trim();
    r.setProperty('--pulse-scale', String(c.bg_pulse_scale || 1));
    r.setProperty('--pulse-duration', (c.bg_pulse_duration || 2.4) + 's');

    document.documentElement.classList.toggle('theme-dark', c.theme === 'dark');
    $('#logo').classList.toggle('tile', !!c.logo_tile);
    $('#bg').style.backgroundImage = c.background_image ? cssUrl(c.background_image) : 'none';

    var header = $('#header');
    if (c.header_image) {
      var himg = header.querySelector('img');
      himg.onload = fit;
      himg.src = c.header_image;
      header.hidden = false;
    }
    else { header.hidden = true; }

    // Solo se reinicia la animación si cambian sus datos (en la vista previa se repinta en cada tecla)
    var wArgs = [c.welcome_texts || [], c.welcome_interval || 3, [c.welcome_color, c.welcome_color2 || c.welcome_color]];
    var wKey = JSON.stringify(wArgs);
    if (wKey !== welcomeKey) { welcomeKey = wKey; startWelcome(wArgs[0], wArgs[1], wArgs[2]); }

    var t1 = c.center_text || '', t2 = c.center_text2 || '';
    $('#center-text').textContent = t1;
    $('#center-text2').textContent = t2;
    $('#center-text').hidden = t1.trim() === '';
    $('#center-text2').hidden = t2.trim() === '';
    var has = t1.trim() !== '' || t2.trim() !== '';
    $('#center').hidden = !has;
    $('#deco2').hidden = !has;

    // Sin textos centrales: el primer icono de vídeo (YouTube) se reproduce en el centro, en lugar de la
    // línea decorativa, y su icono sale del rodapié.
    // Se puede desactivar en el panel (center_video = false): entonces se queda la línea y el icono.
    var icons = c.icons || [], vid = null;
    if (!has && c.center_video !== false) {
      for (var i = 0; i < icons.length; i++) {
        var x = icons[i];
        if (!x.blocked && ((x.type === 'youtube' && x.youtube_id) || (x.type === 'video' && x.video))) { vid = x; break; }
      }
    }
    $('#deco1').hidden = !!vid;
    centerVideo(vid);
    pruneMedia(icons);

    var logo = $('#logo img');
    logo.onload = fit;
    logo.src = c.logo;

    var fIcons = vid ? icons.filter(function (ic) { return ic !== vid; }) : icons;
    var fKey = JSON.stringify(fIcons);
    if (fKey !== footerKey) { footerKey = fKey; buildFooter(fIcons); }
    else { // mismos iconos: solo se actualizan los manejadores (apuntan al objeto de la config actual)
      var btns = $('#footer-icons').children;
      fIcons.forEach(function (ic, i) { if (btns[i]) btns[i].onclick = function (ev) { ev.stopPropagation(); openModal(ic); }; });
    }
    syncFrames(fIcons);
    fit();
  }
  var welcomeKey = '', footerKey = '';

  /* ---------------- Vídeo en el centro ---------------- */
  // Fijo en la pantalla, silenciado y en bucle (los navegadores solo permiten la reproducción automática
  // sin sonido). No se abre ninguna ventana al tocarlo: los toques pasan al fondo, como en la línea.
  var centerVid = '';
  function centerVideo(ic) {
    var wrap = $('#cvideo'), box = wrap.querySelector('.vbox');
    var key = !ic ? '' : ic.type === 'video' ? 'v|' + ic.video : 'y|' + ic.youtube_id + '|' + (ic.allow_same_origin ? 1 : 0);
    wrap.hidden = !ic;
    if (key === centerVid) return; // mismo vídeo: no se reinicia al recibir otra configuración
    centerVid = key;
    box.textContent = '';
    if (!ic) return;
    if (ic.type === 'video') {
      // Vídeo subido: se reproduce desde la caché del navegador (se descarga una sola vez)
      var v = document.createElement('video');
      v.muted = true; v.defaultMuted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
      v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('disablepictureinpicture', '');
      v.setAttribute('tabindex', '-1');
      box.appendChild(v);
      var tryPlay = function () {
        if (centerVid !== key || !v.src || !v.paused) return;
        var p = v.play();
        if (p && p.catch) p.catch(function (err) { diag('play() rechazado: ' + (err && err.name)); });
      };
      // Si la copia local falla al decodificarse, se reproduce directamente del servidor
      v.addEventListener('error', function () {
        var code = v.error ? v.error.code : '?';
        diag('error de vídeo (código ' + code + ') con ' + (v.src.indexOf('blob:') === 0 ? 'copia local' : 'servidor'));
        if (v.src.indexOf('blob:') === 0) { v.src = ic.video; tryPlay(); }
      });
      ['loadedmetadata', 'canplay', 'playing', 'pause', 'stalled', 'waiting'].forEach(function (ev) {
        v.addEventListener(ev, function () { diag(ev + ' · ' + (v.src.indexOf('blob:') === 0 ? 'local' : 'servidor')); if (ev === 'canplay') tryPlay(); });
      });
      // Algunos navegadores de kiosco (WebView) no permiten el arranque automático: se reintenta en
      // cualquier toque y al volver a la pantalla.
      document.addEventListener('pointerdown', tryPlay, true);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) tryPlay(); });
      cachedMedia(ic.video).then(function (src) {
        if (centerVid !== key) return; // cambió mientras se descargaba
        diag('fuente: ' + (src.indexOf('blob:') === 0 ? 'caché local' : 'servidor (sin caché)'));
        v.src = src;
        tryPlay();
      });
      return;
    }
    var id = encodeURIComponent(ic.youtube_id);
    var fr = document.createElement('iframe');
    fr.title = ic.label || 'Vídeo';
    fr.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    fr.allow = 'autoplay; encrypted-media; picture-in-picture';
    fr.setAttribute('sandbox', 'allow-scripts allow-presentation' + (ic.allow_same_origin ? ' allow-same-origin' : ''));
    fr.setAttribute('tabindex', '-1');
    fr.src = 'https://www.youtube-nocookie.com/embed/' + id +
             '?autoplay=1&mute=1&loop=1&playlist=' + id +
             '&controls=0&rel=0&playsinline=1&modestbranding=1&disablekb=1&iv_load_policy=3&fs=0';
    box.appendChild(fr);
  }

  /* ---------------- Caché de vídeos subidos ---------------- */
  // Cada vídeo subido se descarga una vez y se guarda en la Cache Storage del navegador (persiste entre
  // recargas y sin conexión). Se reproduce desde un blob local, así que no se vuelve a pedir al servidor.
  // Los nombres de archivo son únicos: un vídeo nuevo es otra URL y el antiguo se borra de la caché.
  var MEDIA_CACHE = 'wk-media-v1';
  var mediaReq = {};   // ruta → Promise<url reproducible>
  var mediaBlob = {};  // ruta → URL blob: creada (para liberarla)
  var canCache = !!(window.caches && window.fetch && window.URL && URL.createObjectURL);
  if (canCache && navigator.storage && navigator.storage.persist) {
    try { navigator.storage.persist().catch(function () {}); } catch (e) {} // pide que no se borre por falta de espacio
  }

  function cachedMedia(path) {
    if (mediaReq[path]) return mediaReq[path];
    if (!canCache) return Promise.resolve(path);
    var p = caches.open(MEDIA_CACHE).then(function (cache) {
      return cache.match(path).then(function (hit) {
        if (hit) { diag('vídeo en caché local: ' + path); return hit; }
        diag('descargando vídeo (1.ª vez): ' + path);
        return fetch(path, { credentials: 'omit' }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return cache.put(path, res.clone()).then(function () { diag('vídeo guardado en caché'); return res; },
            function (err) { diag('no se pudo guardar en caché: ' + (err && err.name)); return res; });
        });
      });
    }).then(function (res) { return res.blob(); })
      .then(function (blob) {
        diag('copia local lista: ' + (blob.size / 1048576).toFixed(1) + ' MB, tipo ' + (blob.type || '?'));
        if (!blob.type) blob = new Blob([blob], { type: /\.webm$/i.test(path) ? 'video/webm' : 'video/mp4' }); // algunos Android lo necesitan
        var u = URL.createObjectURL(blob); mediaBlob[path] = u; return u;
      })
      .catch(function (err) { diag('caché no disponible (' + (err && (err.name || err.message)) + '): del servidor'); delete mediaReq[path]; return path; });
    mediaReq[path] = p;
    return p;
  }

  /** Borra de la caché (y de memoria) los vídeos que ya no usa ningún icono. */
  function pruneMedia(icons) {
    var keep = {};
    icons.forEach(function (ic) { if (ic.type === 'video' && ic.video) keep[new URL(ic.video, location.href).pathname] = 1; });
    Object.keys(mediaBlob).forEach(function (p) {
      if (!keep[new URL(p, location.href).pathname]) { URL.revokeObjectURL(mediaBlob[p]); delete mediaBlob[p]; delete mediaReq[p]; }
    });
    if (!canCache) return;
    caches.open(MEDIA_CACHE).then(function (cache) {
      return cache.keys().then(function (reqs) {
        reqs.forEach(function (r) { if (!keep[new URL(r.url).pathname]) cache.delete(r); });
      });
    }).catch(function () {});
  }

  /* ---------------- Welcome / Bienvenidos ---------------- */
  function startWelcome(texts, interval, colors) {
    clearInterval(welcomeTimer); clearTimeout(welcomeSwap);
    var el = $('#welcome-text');
    if (!texts.length) texts = ['Welcome!'];
    var i = 0;
    el.textContent = texts[0];
    el.style.color = colors[0];
    el.className = 'show';
    if (texts.length < 2) return;
    welcomeTimer = setInterval(function () {
      el.className = 'hide';
      welcomeSwap = setTimeout(function () {
        i = (i + 1) % texts.length;
        el.textContent = texts[i];
        el.style.color = colors[i % 2];
        el.className = 'show';
      }, 600);
    }, Math.max(1.5, interval) * 1000);
  }

  /* ---------------- Tamaño de los textos centrales ---------------- */
  // Cada texto tiene su modo (auto/manual), tamaño y negrita. Los automáticos se ajustan al ancho;
  // si entre todos no caben en el alto disponible, los automáticos se reducen en proporción.
  function fit() {
    if (!cfg) return;
    var center = $('#center');
    if (center.hidden) return;

    var items = [
      { el: $('#center-text'),  mode: cfg.center_font_mode,  size: cfg.center_font_size,  bold: cfg.center_bold },
      { el: $('#center-text2'), mode: cfg.center_font_mode2, size: cfg.center_font_size2, bold: cfg.center_bold2 }
    ].filter(function (it) { return !it.el.hidden; });

    var autos = [];
    items.forEach(function (it) {
      it.el.classList.toggle('bold', !!it.bold);
      if (it.mode === 'auto') {
        it.el.classList.add('auto');
        it.el.style.fontSize = '8px';
        autos.push(it);
      } else {
        it.el.classList.remove('auto');
        it.el.style.fontSize = (it.size || 6) + 'vw';
      }
    });
    if (!autos.length) return;

    var main = $('#main'), cs = getComputedStyle(main);
    var availW = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    var minDeco = parseFloat(getComputedStyle($('#deco1')).minHeight) || 0; // alto mínimo de cada línea decorativa
    var gap = items.length > 1 ? parseFloat(getComputedStyle(center).rowGap) || 0 : 0;
    var availH = main.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
               - $('#welcome').offsetHeight - $('#logo').offsetHeight - 2 * minDeco - gap;
    var fixedH = 0;
    items.forEach(function (it) { if (it.mode !== 'auto') fixedH += it.el.offsetHeight; });
    var roomH = Math.max(availH - fixedH, 20);

    // 1) Tamaño máximo de cada texto automático por separado (ancho y alto disponibles)
    autos.forEach(function (it) {
      var lo = 8, hi = Math.max(roomH, 9);
      for (var n = 0; n < 22; n++) {
        var mid = (lo + hi) / 2;
        it.el.style.fontSize = mid + 'px';
        var b = it.el.getBoundingClientRect();
        if (b.width <= availW && b.height <= roomH) lo = mid; else hi = mid;
      }
      it.px = Math.floor(lo);
      it.el.style.fontSize = it.px + 'px';
    });

    // 2) Si juntos no caben en el alto, reducir todos en proporción
    var sumH = 0;
    autos.forEach(function (it) { sumH += it.el.offsetHeight; });
    if (sumH > roomH) {
      var k = roomH / sumH;
      autos.forEach(function (it) { it.px = Math.max(8, Math.floor(it.px * k)); it.el.style.fontSize = it.px + 'px'; });
    }

    // 3) Seguridad: si aún desborda (imágenes cargando, etc.), reducir hasta que quepa
    var guard = 0;
    while (guard++ < 200 && (center.scrollHeight > center.clientHeight + 1 || main.scrollHeight > main.clientHeight + 1)) {
      var shrunk = false;
      autos.forEach(function (it) { if (it.px > 8) { it.px -= 2; it.el.style.fontSize = it.px + 'px'; shrunk = true; } });
      if (!shrunk) break;
    }
  }

  /* ---------------- Rodapié ---------------- */
  function buildFooter(icons) {
    var box = $('#footer-icons');
    box.textContent = '';
    icons.forEach(function (ic) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ficon';
      if (ic.icon_image) {
        var img = new Image(); img.src = ic.icon_image; img.alt = ''; b.appendChild(img);
      } else {
        b.appendChild(window.kioskIcon(ic.icon));
      }
      if (ic.label) {
        var l = document.createElement('span'); l.className = 'lbl'; l.textContent = ic.label; b.appendChild(l);
      }
      b.setAttribute('aria-label', ic.label || ic.icon);
      if (ic.icon_image) b.querySelector('img').onload = fit;
      b.onclick = function (ev) { ev.stopPropagation(); openModal(ic); };
      box.appendChild(b);
    });
  }

  /* ---------------- Ventanas emergentes ---------------- */
  /* Comprobación en el propio kiosco (además de la del servidor): solo https, nunca el mismo origen,
     y solo dominios de la lista permitida. */
  function hostAllowed(host, list) {
    host = host.toLowerCase();
    return (list || []).some(function (d) {
      return d.indexOf('*.') === 0 ? host.slice(-(d.length - 1)) === d.slice(1) : host === d;
    });
  }
  function frameUrlOk(url) {
    try {
      var u = new URL(url);
      return u.protocol === 'https:' && u.origin !== location.origin && !u.username && !u.port
        && hostAllowed(u.hostname, cfg.frame_domains);
    } catch (e) { return false; }
  }

  /* Páginas web precargadas: cada botón de página web tiene su ventana ya cargada (oculta) desde que
     arranca el kiosco, así al tocarlo se muestra al instante la copia que ya está en memoria en vez de
     descargar la página cada vez. Al cerrar se oculta; solo se vuelve a cargar si la persona la ha tocado
     o ha navegado dentro (para que la siguiente la encuentre como nueva), y cada pocas horas para no
     enseñar una copia antigua. Los vídeos no se precargan (sonarían ocultos); el subido ya va desde la caché. */
  var REFRESH_MS = 6 * 3600 * 1000;
  var frames = {}, current = null; // clave → { ic, ov, fr, loaded, loadedAt, isMailing, touched, navigated, stale }
  function frameKey(ic) {
    return JSON.stringify([ic.id, ic.url, !!ic.allow_same_origin, ic.display, ic.width, ic.height, ic.label,
      ic.close_text, ic.close_bg, ic.close_fg, ic.close_position, ic.close_size]);
  }
  function frameEntry(ic) {
    var k = frameKey(ic), e = frames[k];
    if (e) { e.ic = ic; return e; }
    var built = buildOverlay(ic);
    e = { key: k, ic: ic, ov: built.ov, fr: built.fr, loaded: false, loadedAt: 0, isMailing: false, touched: false, navigated: false, stale: false };
    e.fr.addEventListener('load', function () {
      e.loaded = true; e.loadedAt = Date.now();
      if (mail && mail.entry === e) { mailFrameLoaded(); if (mail.loads > 1) e.navigated = true; }
    });
    e.ov.classList.add('parked');
    document.body.appendChild(e.ov);
    frames[k] = e;
    return e;
  }
  function reloadFrame(e) {
    e.loaded = false; e.touched = false; e.navigated = false;
    e.fr.src = e.ic.url; // volver a asignar la dirección recarga la página desde el principio
  }
  function dropFrame(e) { e.ov.remove(); delete frames[e.key]; }
  // Crea las ventanas de los botones actuales y quita las que ya no se usan
  function syncFrames(icons) {
    var want = {};
    icons.forEach(function (ic) {
      if (ic.type !== 'url' || ic.blocked || !frameUrlOk(ic.url)) return;
      want[frameKey(ic)] = true;
      if (!PREVIEW) frameEntry(ic); // la vista previa del panel no precarga webs
    });
    Object.keys(frames).forEach(function (k) {
      if (want[k]) return;
      if (frames[k] === current) frames[k].stale = true; else dropFrame(frames[k]);
    });
  }
  function refreshFrames() {
    var now = Date.now();
    Object.keys(frames).forEach(function (k) {
      var e = frames[k];
      if (e !== current && e.loadedAt && now - e.loadedAt > REFRESH_MS) reloadFrame(e);
    });
  }

  function openModal(ic) {
    closeModal();
    if (ic.blocked || (ic.type === 'url' && !frameUrlOk(ic.url)) || (ic.type === 'video' && !ic.video)) return;
    track('open', { i: ic.id });
    openedAt = Date.now();
    openedIcon = ic.id;
    if (ic.type === 'url') {
      var e = frameEntry(ic);
      e.touched = false; e.navigated = false;
      e.ov.classList.remove('parked');
      current = e;
      modal = e.ov;
      // Si la página ya estaba cargada, esa carga cuenta como la primera (las siguientes son envíos)
      mail = { entry: e, icon: ic.id, loads: e.loaded ? 1 : 0, lastLoad: Date.now(), afterSubmit: false };
    } else {
      var built = buildOverlay(ic);
      document.body.appendChild(built.ov);
      modal = built.ov;
    }
    bumpIdle();
  }

  function buildOverlay(ic) {
    var full = ic.display === 'fullscreen';
    var ov = document.createElement('div');
    ov.className = 'overlay ' + (full ? 'full' : 'popup');

    var box = document.createElement('div');
    box.className = 'box';
    var fr = document.createElement(ic.type === 'video' ? 'video' : 'iframe');
    fr.title = ic.label || '';

    if (ic.type === 'video') {
      // Vídeo subido, con sonido y controles; desde la caché del navegador
      box.classList.add('video');
      fr.controls = true; fr.autoplay = true; fr.playsInline = true;
      fr.setAttribute('playsinline', ''); fr.setAttribute('controlslist', 'nodownload noremoteplayback');
      fr.setAttribute('disablepictureinpicture', '');
      cachedMedia(ic.video).then(function (src) {
        if (!fr.isConnected) return; // la ventana ya se cerró
        fr.src = src;
        var p = fr.play(); if (p && p.catch) p.catch(function () {});
      });
      fr.addEventListener('play', bumpIdle);
      fr.addEventListener('error', function () { // copia local dañada: directamente del servidor
        if (fr.src.indexOf('blob:') === 0) { fr.src = ic.video; var q = fr.play(); if (q && q.catch) q.catch(function () {}); }
      });
    } else if (ic.type === 'youtube') {
      fr.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      box.classList.add('video');
      fr.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(ic.youtube_id) +
               '?autoplay=1&rel=0&playsinline=1&modestbranding=1';
      fr.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
      fr.setAttribute('allowfullscreen', '');
      fr.setAttribute('sandbox', 'allow-scripts allow-presentation' + (ic.allow_same_origin ? ' allow-same-origin' : ''));
    } else {
      // Sin allow-top-navigation: la web cargada no puede sacar al kiosco de esta página.
      // allow-same-origin solo si el administrador lo activa para ese icono (y nunca para el propio kiosco,
      // que frameUrlOk ya ha descartado). El sandbox se fija antes de asignar src.
      fr.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      fr.setAttribute('sandbox', 'allow-scripts allow-forms' + (ic.allow_same_origin ? ' allow-same-origin' : ''));
      fr.src = ic.url;
    }
    var isVid = ic.type === 'youtube' || ic.type === 'video';

    if (!full) {
      box.style.width = ic.width || '80%';
      if (!isVid || ic.height !== 'auto') {
        fr.style.height = (ic.height && ic.height !== 'auto') ? ic.height : '80vh';
        if (isVid) fr.style.aspectRatio = 'auto';
      }
      // Medidas en píxeles: se guardan para ampliarlas en pantallas grandes (zoomBox)
      var pxRe = /^\s*(\d+(?:\.\d+)?)px\s*$/, mw = pxRe.exec(box.style.width), mh = pxRe.exec(fr.style.height);
      if (mw) box.dataset.pxw = mw[1];
      if (mh) box.dataset.pxh = mh[1];
    }
    if (ic.type === 'url' || !full) box.dataset.zoom = '1';
    box.appendChild(fr);
    ov.appendChild(box);

    var btn = document.createElement('button');
    btn.type = 'button';
    var pos = ic.close_position || 'bottom-center';
    var flow = !full && pos === 'bottom-center';
    btn.className = 'close size-' + (ic.close_size || 'large') + ' pos-' + pos + (flow ? ' flow' : ' fixed');
    btn.textContent = ic.close_text || '✕';
    btn.style.background = ic.close_bg || '#e30613';
    btn.style.color = ic.close_fg || '#fff';
    btn.addEventListener('click', function () { closeModal('button'); });
    ov.appendChild(btn);

    if (!full) {
      ov.addEventListener('click', function (e) { if (e.target === ov) closeModal('backdrop'); });
    }
    ov.addEventListener('pointerdown', bumpIdle);
    zoomBox(ov);
    return { ov: ov, fr: fr };
  }

  /* Pantallas grandes (p. ej. 2560×1440): las ventanas con medidas en píxeles y las páginas web a
     pantalla completa se amplían en proporción al diseño original (1080 de lado corto), contenido
     incluido, para que no se vean diminutas. En pantallas de 1080 o menos no cambia nada. */
  function screenZoom() { return Math.max(1, Math.min(innerWidth, innerHeight) / 1080); }
  function zoomBox(ov) {
    var box = ov.querySelector('.box');
    if (!box || !box.dataset.zoom) return;
    var k = screenZoom();
    if (ov.classList.contains('full')) {
      box.style.zoom = k > 1 ? String(k) : '';
      box.style.width = k > 1 ? (innerWidth / k) + 'px' : '';
      box.style.height = k > 1 ? (innerHeight / k) + 'px' : '';
      return;
    }
    var w = parseFloat(box.dataset.pxw) || 0, h = parseFloat(box.dataset.pxh) || 0;
    if (!w && !h) return;
    if (w) k = Math.min(k, innerWidth * 0.96 / w);   // sin salirse de la pantalla
    if (h) k = Math.min(k, innerHeight * 0.80 / h);
    box.style.zoom = k > 1 ? String(k) : '';
  }

  var openedAt = 0, openedIcon = '';
  function closeModal(reason) {
    clearTimeout(idleTimer);
    if (modal && openedIcon) {
      track('close', { i: openedIcon, d: Math.round((Date.now() - openedAt) / 1000), r: typeof reason === 'string' ? reason : 'button' });
      openedIcon = '';
    }
    mail = null;
    if (current) {
      // Página precargada: se oculta y se queda en memoria para la próxima vez
      var e = current; current = null;
      e.ov.classList.add('parked');
      try { window.focus(); } catch (err) {}
      if (e.stale) dropFrame(e);
      else if (e.touched || e.navigated) reloadFrame(e);
      modal = null;
    }
    if (modal) { modal.remove(); modal = null; }
    if (reloadPending) { reloadPending = false; hardReload(true); return; } // actualización esperando a que se cerrara
    if (pending) { var p = pending; pending = null; apply(p); }
  }

  function bumpIdle() {
    clearTimeout(idleTimer);
    if (modal && cfg && cfg.popup_idle_close > 0) {
      idleTimer = setTimeout(function () { closeModal('idle'); }, cfg.popup_idle_close * 1000);
    }
  }
  // Al tocar dentro del iframe la ventana pierde el foco: lo contamos como actividad
  window.addEventListener('blur', function () {
    if (current && document.activeElement === current.fr) current.touched = true; // se ha usado la página
    bumpIdle();
  });

  /* ---------------- 3 clics en el fondo = recarga sin caché ---------------- */
  // Cuenta los clics en cualquier zona de fondo de la página o del rodapié (no en los iconos
  // ni dentro de una ventana abierta). 3 clics en menos de 2 segundos recargan.
  var clicks = [];
  document.addEventListener('click', function (e) {
    if (modal) return;
    if (e.target.closest && e.target.closest('.ficon, button, a, .overlay')) return;
    var now = Date.now();
    clicks = clicks.filter(function (t) { return now - t < 2000; });
    clicks.push(now);
    if (clicks.length >= 3) { clicks = []; hardReload(); }
  });

  function hardReload(auto) {
    if (!auto) track('reload', {}); // las recargas automáticas por actualización no cuentan como recargas manuales
    $('#reloading').hidden = false;
    var tasks = [];
    try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
    if (window.caches && caches.keys) {
      // Se vacían las cachés salvo la de vídeos: el vídeo no cambia (nombre único) y descargarlo de nuevo gasta datos.
      // Si el vídeo cambia, pruneMedia() borra el antiguo.
      tasks.push(caches.keys().then(function (ks) {
        return Promise.all(ks.filter(function (k) { return k !== MEDIA_CACHE; }).map(function (k) { return caches.delete(k); }));
      }));
    }
    ['assets/kiosk.css', 'assets/kiosk.js', 'assets/icons.js', location.pathname].forEach(function (u) {
      tasks.push(fetch(u, { cache: 'reload' }).catch(function () {}));
    });
    Promise.all(tasks).catch(function () {}).then(function () {
      location.replace(location.pathname + '?r=' + Date.now());
    });
  }

  /* ---------------- Bloqueos propios de kiosco ---------------- */
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  document.addEventListener('dragstart', function (e) { e.preventDefault(); });
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); }); // pellizco (iOS)
  // El zoom por doble toque se desactiva con CSS (touch-action: manipulation).

  /* ---------------- Arranque ---------------- */
  var resizeT;
  window.addEventListener('resize', function () {
    clearTimeout(resizeT);
    resizeT = setTimeout(function () { fit(); document.querySelectorAll('.overlay').forEach(zoomBox); }, 150);
  });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);

  // Código nuevo en el servidor: la huella «build» cambia y la pantalla se recarga sola (si hay una
  // ventana abierta, al cerrarla). Así un kiosco que lleva días encendido no se queda con el código viejo.
  var BUILD = null, reloadPending = false;
  function checkBuild(c) {
    if (!c || !c.build) return false;
    if (BUILD === null) { BUILD = c.build; diag('código del kiosco: ' + c.build); return false; }
    if (c.build === BUILD) return false;
    if (modal) { reloadPending = true; return true; }
    hardReload(true);
    return true;
  }

  function start() {
    load().then(function (c) { saveLocal(c); checkBuild(c); apply(c); if (!started) { started = true; track('start', {}); } })
      .catch(function () {
        var local = readLocal();
        if (local && !cfg) apply(local);
        setTimeout(start, 10000);
      });
  }
  start();

  setInterval(function () {
    refreshFrames();
    load().then(function (c) {
      if (checkBuild(c)) { saveLocal(c); return; }
      if (!cfg || c.version !== cfg.version) {
        saveLocal(c);
        if (modal) pending = c; else apply(c);
      }
    }).catch(function () {});
  }, POLL_MS);
})();
