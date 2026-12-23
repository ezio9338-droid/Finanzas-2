/* Hucha · aplicación */
(function () {
  'use strict';
  var C = HuchaCore, SANT = C.SANT, TRADE = C.TRADE;
  // La versión es el «?v=N» con el que index.html carga este archivo: así siempre es la del código que se está ejecutando.
  var VERSION = (/[?&]v=(\d+)/.exec((document.currentScript || {}).src || '') || [])[1] || '?';
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

  // ---------------------------------------------------------------- utilidades
  function $(s, r) { return (r || document).querySelector(s); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(x, signo) { return C.fmt(x, signo); }
  /** Sin decimales si es un número redondo: 1.450 € */
  function fmt0(x) { var n = C.r2(x); return n % 1 === 0 ? C.fmt(n).replace(',00 €', ' €') : C.fmt(n); }
  function hoy() { var d = new Date(); return d.getFullYear() + '-' + C.pad(d.getMonth() + 1) + '-' + C.pad(d.getDate()); }
  function fCorta(s) { var d = C.parseISO(s); return d.getUTCDate() + ' ' + MESES[d.getUTCMonth()] + (s.slice(0, 4) !== hoy().slice(0, 4) ? ' ' + s.slice(0, 4) : ''); }
  function cap(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }
  function nombreMes(mes, conAnio) { return cap(C.nombreMes(mes)) + (conAnio ? ' ' + mes.slice(0, 4) : ''); }
  function aInput(n) { return n === '' || n == null ? '' : String(C.r2(n)).replace('.', ','); }
  function normal(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function sw(on, act, attrs, cls) { return '<button class="sw' + (cls ? ' ' + cls : '') + '" role="switch" aria-checked="' + !!on + '" data-act="' + act + '" ' + (attrs || '') + '></button>'; }

  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem('hcati.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('hcati.' + k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem('hcati.' + k); } catch (e) {} }
  };
  var DB = {
    db: null,
    open: function () {
      var self = this;
      return new Promise(function (res) {
        try {
          var r = indexedDB.open('hucha-cati', 1);
          r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
          r.onsuccess = function () { self.db = r.result; res(); };
          r.onerror = function () { res(); };
        } catch (e) { res(); }
      });
    },
    get: function (k) {
      var self = this;
      if (!self.db) return Promise.resolve(LS.get('kv.' + k, null));
      return new Promise(function (res) {
        try { var r = self.db.transaction('kv').objectStore('kv').get(k); r.onsuccess = function () { res(r.result === undefined ? null : r.result); }; r.onerror = function () { res(null); }; }
        catch (e) { res(null); }
      });
    },
    set: function (k, v) {
      var self = this;
      if (!self.db) { LS.set('kv.' + k, v); return Promise.resolve(); }
      return new Promise(function (res) {
        try { var tx = self.db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = res; }
        catch (e) { res(); }
      });
    }
  };
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 2200);
  }

  // ---------------------------------------------------------------- estado
  var snapshot = null, queue = [], V = null;
  var ui = { tab: 'santander', sub: null, q: '', rango: 'mes', desde: '', hasta: '', limite: 200, stats: 'mes', statsMes: '', statsCats: {}, statsCol: {}, statsAnio: '' };
  var sync = { estado: 'idle', ultimo: 0, error: '' }, syncing = false, syncTimer = null;
  var sesion = { url: '', clave: '' }, llave = null, caja = null, seguridad = null;

  function modo() {
    if (LS.get('demo', false)) return 'demo';
    if (caja && !llave) return 'bloqueado';
    return sesion.url ? 'online' : 'setup';
  }

  function recompute() {
    if (!snapshot) { V = null; return; }
    V = C.aplicarOps(clone(snapshot), queue);
  }

  var cadena = Promise.resolve();
  /** Guarda en el dispositivo. Fuera del modo demo, solo cifrado y solo si la caja está abierta. */
  function persist() {
    if (modo() === 'demo') { DB.set('demo.snapshot', snapshot); DB.set('demo.queue', queue); return; }
    if (!llave || !caja) return;
    var k = llave, meta = caja, datos = { url: sesion.url, clave: sesion.clave, snapshot: snapshot, queue: queue, ultimoSync: sync.ultimo };
    cadena = cadena.then(function () { return HuchaVault.cifrar(k, datos); }).then(function (c) {
      if (caja !== meta) return;
      meta.iv = c.iv; meta.ct = c.ct;
      return DB.set('vault', meta);
    }).catch(function () {});
  }

  function commit(ops) {
    if (modo() === 'demo') C.aplicarOps(snapshot, ops);
    else queue = queue.concat(ops);
    persist(); recompute(); render(); programarSync(300);
  }

  function programarSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(hacerSync, ms || 0); }

  function hacerSync() {
    if (modo() !== 'online' || syncing) return Promise.resolve();
    if (!navigator.onLine) { sync.estado = 'off'; pintarEstado(); return Promise.resolve(); }
    syncing = true; sync.estado = 'sync'; pintarEstado();
    var enviadas = queue.length, ops = queue.slice(0, enviadas);
    return fetch(sesion.url, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ clave: sesion.clave, ops: ops })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error(j.error || 'Error desconocido');
      snapshot = j.estado; queue = queue.slice(enviadas); seguridad = j.seguridad || null; sync.version = j.version || 1;
      sync.estado = queue.length ? 'pend' : 'ok'; sync.ultimo = Date.now(); sync.error = '';
      persist(); recompute(); if (!hoja) render(); else pintarEstado();
    }).catch(function (e) {
      sync.estado = 'err';
      sync.error = /CLAVE_INCORRECTA/.test(e.message) ? 'La clave secreta no coincide.'
        : /PETICION_INVALIDA/.test(e.message) ? 'La hoja ha rechazado un cambio. Revisa Más → Conexión.'
        : (e.message === 'Failed to fetch' || e.message === 'Load failed' ? 'No se pudo contactar con Google.' : e.message);
      pintarEstado();
    }).then(function () {
      syncing = false;
      if (queue.length && sync.estado === 'ok') programarSync(200);
    });
  }

  function estadoTexto() {
    if (modo() === 'demo') return { cls: '', txt: 'Demo' };
    if (sync.estado === 'sync') return { cls: 'pend', txt: 'Sincronizando…' };
    if (sync.estado === 'err') return { cls: 'err', txt: queue.length ? queue.length + ' sin enviar' : 'Error' };
    if (sync.estado === 'off' || !navigator.onLine) return { cls: 'pend', txt: queue.length ? 'Sin conexión · ' + queue.length : 'Sin conexión' };
    if (queue.length) return { cls: 'pend', txt: queue.length + ' pendientes' };
    return { cls: 'ok', txt: 'Al día' };
  }
  function pillHTML() { var e = estadoTexto(); return '<button class="pill ' + e.cls + '" data-act="sync" id="pill"><span class="dot"></span>' + e.txt + '</button>'; }
  function pintarEstado() { var p = $('#pill'); if (p) p.outerHTML = pillHTML(); }

  // ---------------------------------------------------------------- consultas
  function cats(tipo) { return (V.categorias || []).filter(function (c) { return !c.sub && c.tipo === tipo; }); }
  function subs(cat) { return (V.categorias || []).filter(function (c) { return c.cat === cat && c.sub; }).map(function (c) { return c.sub; }); }
  function icono(cat) { return C.icono(V, cat); }
  function mov(id) { return V.movimientos.filter(function (m) { return m.id === id; })[0]; }
  /** Emoji propio del gasto fijo del que viene un movimiento (o '' si no tiene). */
  function iconoFijo(m) {
    if (!m.previsto || m.previsto.indexOf('fijo:') !== 0) return '';
    var id = m.previsto.split(':')[1], f = (V.fijos || []).filter(function (x) { return x.id === id; })[0];
    return f && f.icono ? f.icono : '';
  }
  function lineaPrev(clave) {
    var enCiclo = C.previsionCiclo(V, hoy()).filter(function (l) { return l.clave === clave; })[0];
    if (enCiclo) return enCiclo;
    var mes = C.mesDe(hoy());
    if (clave.indexOf('fijo:') === 0) mes = clave.split(':')[2].slice(0, 7);
    else (V.previsiones || []).forEach(function (p) { if ('prev:' + p.id === clave) mes = p.mes; });
    return C.prevision(V, mes, hoy()).filter(function (l) { return l.clave === clave; })[0];
  }
  /** Cómo va una partida añadida a mano (gastado, restante…). */
  function estadoPrev(p) { return C.estadoPartida(C.pagosPrevistos(V)['prev:' + p.id], p.importe); }
  /** Operaciones para borrar una partida: sus compras se quedan, como gastos fuera de la previsión. */
  function opsBorrarPartida(p) {
    return estadoPrev(p).pagos.map(function (m) { var q = clone(m); q.previsto = ''; q.prevImporte = ''; return { op: 'mov', mov: q }; }).concat([{ op: 'borrarPrev', id: p.id }]);
  }
  /** Da por terminada una partida gastada a medias: su última compra pasa a cerrarla. */
  function opCerrarPartida(pagos, importe) { var q = clone(pagos[pagos.length - 1]); q.prevImporte = C.r2(importe); return { op: 'mov', mov: q }; }
  /** Más reciente primero; el mismo día, por orden de creación (editar no lo sube arriba). */
  function ordenMovs(a, b) { return a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : (b.act || 0) - (a.act || 0); }

  // ---------------------------------------------------------------- render
  function render() {
    var app = $('#app');
    if (modo() === 'bloqueado') { $('#tabbar').hidden = true; app.innerHTML = vistaBloqueo(); return; }
    if (modo() === 'setup' || !V) { $('#tabbar').hidden = true; app.innerHTML = vistaBienvenida(); return; }
    $('#tabbar').hidden = false;
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('on', t.dataset.tab === ui.tab); });
    var vistas = { santander: vistaSantander, ahorro: vistaAhorro, deudas: vistaDeudas, mas: vistaMas };
    var subvistas = { movs: vistaMovimientos, stats: vistaStats, fijos: vistaFijos, cats: vistaCategorias, meses: vistaMeses, seguridad: vistaSeguridad, conexion: vistaConexion };
    var html = ui.sub && subvistas[ui.sub] ? subvistas[ui.sub]() : vistas[ui.tab]();
    var y = window.scrollY;
    app.innerHTML = '<div class="view">' + html + '</div>';
    window.scrollTo(0, y);
  }

  function vistaBienvenida() {
    return '<div class="view welcome">' +
      '<img class="logo" src="icons/icon-192.png" alt="">' +
      '<h1>Hucha</h1><p class="lead">Santander, previsión del mes, deudas y ahorro.</p>' +
      '<div class="field">' +
      '<div class="frow"><span class="k">URL</span><input id="w-url" placeholder="https://script.google.com/…/exec" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="frow"><span class="k">Clave secreta</span><input id="w-clave" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
      '</div>' +
      '<button class="btn primary block" data-act="conectar">Conectar con mi hoja</button>' +
      '<p class="err" id="w-err"></p>' +
      '<button class="link" data-act="demo">Probar con datos de ejemplo</button></div>';
  }

  function avisosGenerales() {
    var h = '';
    if (sync.estado === 'err' && modo() === 'online') h += '<div class="alert red">⚠️<div class="grow"><b class="k">No se ha podido sincronizar.</b> ' + esc(sync.error) + '</div></div>';
    if (seguridad && seguridad.ultimo && seguridad.ultimo > LS.get('fallosVistos', 0)) {
      h += '<div class="alert red">🚨<div class="grow">Alguien ha intentado entrar en tu hoja con una clave incorrecta (último intento: ' + esc(new Date(seguridad.ultimo).toLocaleString('es-ES')) + '). Si no fuiste tú, cambia la clave desde el menú Hucha de la hoja.' +
        '<div class="acts"><button class="btn small" data-act="fallos-ok" data-id="' + seguridad.ultimo + '">Fui yo / Entendido</button></div></div></div>';
    }
    if (modo() === 'online' && !caja) h += '<div class="alert">🔓<div class="grow">Este móvil aún no está protegido. <button class="link" data-act="proteger">Protegerlo ahora</button></div></div>';
    return h;
  }

  // ---------- Santander ----------
  function vistaSantander() {
    var t = hoy(), ci = C.cicloActual(V, t), mes = ci.mes, rp = C.resumenCiclo(V, t), ds = C.deudas(V), deben = C.totalMeDeben(V);
    var h = '<div class="title"><span>' + nombreMes(C.mesDe(t)) + '</span>' + pillHTML() + '</div>' + avisosGenerales();
    h += '<div class="hero"><span class="label">Santander · saldo real</span><span class="big amt">' + fmt(rp.saldo) + '</span>' +
      '<div class="sub"><span>Te quedaría</span><b class="amt">' + fmt(rp.quedaria) + '</b></div></div>';
    if (deben > 0) h += '<button class="debts" data-act="ir" data-id="deudas"><span>Te ' + (ds.length === 1 ? 'debe ' + esc(ds[0].persona) : 'deben ' + ds.length + ' personas') + '</span><b class="amt">' + fmt(deben) + '</b></button>';
    rp.lineas.filter(function (l) { return l.retrasado; }).forEach(function (l) {
      h += '<div class="alert">⏰<div class="grow"><b class="k">' + esc(l.concepto) + '</b> debía cobrarse el ' + fCorta(l.fecha) + ' y aún no está marcado.</div></div>';
    });

    var viejas = C.partidasSinPagar(V, mes);
    if (viejas.length) {
      h += '<div class="alert">📌<div class="grow">Tienes <b class="k">' + viejas.length + (viejas.length === 1 ? ' partida' : ' partidas') + '</b> de antes de la última nómina sin marcar (' +
        fmt(viejas.reduce(function (a, p) { return a + estadoPrev(p).restante; }, 0)) + '): ' + viejas.map(function (p) { return '<button class="link" style="padding:0" data-act="partida" data-id="' + esc(p.id) + '">' + esc(p.concepto) + '</button>'; }).join(', ') + '.' +
        '<div><button class="link" data-act="prev-mover">' + (viejas.length === 1 ? 'Pasarla' : 'Pasarlas') + ' a esta previsión</button> · <button class="link" data-act="prev-borrar-viejas">' + (viejas.length === 1 ? 'Borrarla' : 'Borrarlas') + '</button></div></div></div>';
    }
    var pend = rp.lineas.filter(function (l) { return !l.hecho; }), hechas = rp.lineas.filter(function (l) { return l.hecho; });
    h += '<div class="card"><h3>' + (ci.ini ? 'Previsión desde el ' + fCorta(ci.ini) : 'Previsión') + ' <span class="amt">' + (pend.length ? fmt(rp.pendiente) + ' pendientes' : 'todo pagado') + '</span></h3>';
    if (!rp.lineas.length) h += '<div class="empty">Añade lo que prevés gastar hasta la próxima nómina.</div>';
    h += pend.map(filaPrev).join('');
    if (hechas.length) {
      var totalH = hechas.reduce(function (a, l) { return a + l.gastado; }, 0);
      h += '<details class="done-list"><summary>Ya pagados (' + hechas.length + ') · ' + fmt(totalH) + '</summary>' + hechas.map(filaPrev).join('') + '</details>';
    }
    var futuras = (V.previsiones || []).filter(function (p) { return p.mes > mes; });
    if (futuras.length) h += '<details class="done-list"><summary>📅 Para después de la próxima nómina (' + futuras.length + ') · ' + fmt(futuras.reduce(function (a, p) { return a + estadoPrev(p).restante; }, 0)) + '</summary>' +
      futuras.map(filaPartida).join('') + '<button class="addrow" data-act="prev-adelantar">' + (futuras.length === 1 ? 'Pasarla' : 'Pasarlas todas') + ' a esta previsión</button></details>';
    if (C.cicloPendiente(V, t)) h += '<button class="addrow" data-act="ciclo">💶 Ya has cobrado: empezar la previsión nueva</button>';
    h += '<button class="addrow" data-act="partida-nueva">＋ Añadir partida</button></div>';

    var ult = V.movimientos.slice().sort(ordenMovs).slice(0, 5);
    h += '<div class="card"><h3>Últimos movimientos <button data-act="sub" data-id="movs">Ver todos</button></h3>' +
      (ult.length ? ult.map(filaMov).join('') : '<div class="empty">Aún no hay movimientos. Pulsa ＋ para apuntar el primero.</div>') + '</div>';
    h += '<div class="card"><div class="item tap" data-act="ir" data-id="ahorro"><div class="emo tr">🐷</div><div class="grow"><div class="t">Trade Republic</div></div><span class="amt"><b>' + fmt(C.saldo(V, TRADE)) + '</b></span><span class="chev">›</span></div></div>';
    return h;
  }

  /** Partida de otra previsión: se toca para editarla o moverla. */
  function filaPartida(p) {
    var e = estadoPrev(p);
    return '<div class="item tap" data-act="partida" data-id="' + esc(p.id) + '"><div class="emo">' + esc(icono(p.cat)) + '</div><div class="grow"><div class="t">' + esc(p.concepto) + '</div><small>' +
      (e.pagos.length ? 'Gastado ' + fmt0(e.gastado) + ' de ' + fmt0(p.importe) : 'Toca para editarla o moverla') + '</small></div><span class="amt">' + fmt(e.hecho ? e.gastado : e.restante) + '</span><span class="chev">›</span></div>';
  }
  function filaPrev(l) {
    var info;
    if (l.hecho) {
      info = (l.pagos.length > 1 ? l.pagos.length + ' compras' : 'Pagado el ' + fCorta(l.hecho.fecha)) + (Math.abs(l.gastado - l.importe) > 0.004 ? ' · previsto ' + fmt(l.importe) : '');
    } else if (l.pagos.length) info = 'Gastado ' + fmt0(l.gastado) + ' de ' + fmt0(l.importe);
    else if (l.esAhorro) info = (l.fecha ? 'Día ' + +l.fecha.slice(8) + ' · ' : '') + 'a Trade Republic · no se resta';
    else if (l.origen === 'prev') info = 'Añadido a mano';
    else if (!l.fecha) info = 'Sin día fijo';
    else info = (l.ref.frecuencia === 'dias' ? fCorta(l.fecha) : 'Día ' + +l.fecha.slice(8)) + (l.retrasado ? ' · con retraso' : '');
    var importe = l.hecho ? l.gastado : l.restante;
    var tap = l.origen === 'prev' ? ' tap" data-act="partida" data-id="' + esc(l.ref.id) : '';
    return '<div class="item' + (l.retrasado ? ' late' : '') + (l.hecho ? ' done' : '') + tap + '">' +
      '<div class="emo' + (l.esAhorro ? ' tr' : '') + '">' + esc(l.icono || (l.esAhorro ? '🐷' : icono(l.cat))) + '</div>' +
      '<div class="grow"><div class="t">' + esc(l.concepto) + '</div><small>' + info + '</small>' +
      (!l.hecho && l.pagos.length ? '<div class="bar"><i style="width:' + Math.min(100, l.gastado / l.importe * 100) + '%"></i></div>' : '') + '</div>' +
      '<span class="amt">' + fmt(importe) + '</span>' +
      sw(!!l.hecho, l.hecho ? 'desmarcar' : 'marcar', 'data-k="' + esc(l.clave) + '" aria-label="' + esc(l.concepto) + ' pagado"') + '</div>';
  }

  function filaMov(m) {
    var emo, cls = '', titulo, sub = [fCorta(m.fecha)], imp, signo;
    if (m.tipo === 'transferencia') {
      var aTR = m.destino === TRADE;
      emo = '<div class="emo tr">' + esc(iconoFijo(m) || '🐷') + '</div>'; titulo = m.concepto || (aTR ? 'Ahorro' : 'Desde Trade Republic');
      sub.push(aTR ? 'A Trade Republic' : 'De Trade Republic a Santander');
      imp = (aTR ? '−' : '+') + fmt(m.importe); cls = aTR ? '' : 'pos';
    } else if (m.tipo === 'ingreso') {
      emo = '<div class="emo">' + (m.pagaDeuda ? '💸' : icono(m.cat)) + '</div>';
      titulo = m.concepto || (m.pagaDeuda ? 'Pago de ' + m.pagaDeuda : m.sub || m.cat || 'Ingreso');
      sub.push(m.pagaDeuda ? 'Salda deuda de ' + esc(m.pagaDeuda) : esc(m.cat + (m.sub && m.sub !== m.cat ? ' › ' + m.sub : '')));
      imp = '+' + fmt(m.importe); cls = 'pos';
    } else {
      emo = '<div class="emo">' + esc(iconoFijo(m) || icono(m.cat)) + '</div>'; titulo = m.concepto || m.sub || m.cat || 'Gasto';
      sub.push(esc(m.cat + (m.sub ? ' › ' + m.sub : '')));
      if (m.miParte !== '' && m.miParte != null) sub.push('tu parte ' + fmt(m.miParte));
      var dev = C.devuelto(m);
      if (dev) sub.push('↩️ devuelto ' + fmt(dev) + ' de ' + fmt(m.importe));
      if (C.num(m.devolPend) > 0) sub.push('📦 esperando ' + fmt(m.devolPend));
      imp = '−' + fmt(C.neto(m)); cls = C.neto(m) > 0 ? 'neg' : 'mut';
    }
    signo = imp;
    return '<div class="item tap" data-act="editar" data-id="' + esc(m.id) + '">' + emo + '<div class="grow"><div class="t">' + esc(titulo) + '</div><small>' + sub.join(' · ') + '</small></div><span class="amt ' + cls + '">' + signo + '</span></div>';
  }

  // ---------- Movimientos (buscador) ----------
  function rangoFechas() {
    var t = hoy(), mes = C.mesDe(t);
    if (ui.rango === 'mes') return [mes + '-01', '9999-12-31'];
    if (ui.rango === '3m') return [C.mesAnt(C.mesAnt(mes)) + '-01', '9999-12-31'];
    if (ui.rango === 'anio') return [t.slice(0, 4) + '-01-01', '9999-12-31'];
    if (ui.rango === 'fechas') return [ui.desde || '0000-01-01', ui.hasta || '9999-12-31'];
    return ['0000-01-01', '9999-12-31'];
  }
  function vistaMovimientos() {
    var r = rangoFechas(), q = normal(ui.q).trim();
    var movs = V.movimientos.filter(function (m) {
      if (m.fecha < r[0] || m.fecha > r[1]) return false;
      if (!q) return true;
      return normal([m.concepto, m.cat, m.sub, m.pagaDeuda].join(' ')).indexOf(q) >= 0;
    }).sort(ordenMovs);
    var total = movs.reduce(function (a, m) { return a + C.efecto(m, SANT); }, 0);
    var h = '<button class="back" data-act="atras">‹ Santander</button><div class="title">Movimientos</div>' +
      '<label class="search">🔍<input id="f-q" type="search" placeholder="Buscar por concepto" value="' + esc(ui.q) + '" autocomplete="off"></label>' +
      '<div class="chips">' + [['mes', 'Este mes'], ['3m', 'Últimos 3 meses'], ['anio', 'Este año'], ['todo', 'Todo'], ['fechas', '📅 Fechas']].map(function (c) {
        return '<button class="chip' + (ui.rango === c[0] ? ' on' : '') + '" data-act="rango" data-id="' + c[0] + '">' + c[1] + '</button>';
      }).join('') + '</div>';
    if (ui.rango === 'fechas') h += '<div class="daterange"><input class="input" type="date" id="f-desde" value="' + esc(ui.desde) + '" aria-label="Desde"><span class="mut">a</span><input class="input" type="date" id="f-hasta" value="' + esc(ui.hasta) + '" aria-label="Hasta"></div>';
    h += '<div class="total"><span>' + movs.length + ' movimiento' + (movs.length === 1 ? '' : 's') + '</span><b class="amt ' + (total < 0 ? 'neg' : total > 0 ? 'pos' : '') + '">' + fmt(total, true) + '</b></div>';
    if (!movs.length) return h + '<div class="empty">No hay movimientos con ese filtro.</div>';
    var mesAct = null, grupo = [];
    function cerrar() {
      if (!grupo.length) return;
      var tm = grupo.reduce(function (a, m) { return a + C.efecto(m, SANT); }, 0);
      h += '<div class="month"><span>' + nombreMes(mesAct, true) + '</span><span class="amt">' + fmt(tm, true) + '</span></div><div class="card">' + grupo.map(filaMov).join('') + '</div>';
      grupo = [];
    }
    movs.slice(0, ui.limite).forEach(function (m) {
      var mm = C.mesDe(m.fecha);
      if (mm !== mesAct) { cerrar(); mesAct = mm; }
      grupo.push(m);
    });
    cerrar();
    if (movs.length > ui.limite) h += '<button class="btn block" data-act="mas-movs">Ver más (' + (movs.length - ui.limite) + ')</button>';
    return h;
  }

  // ---------- Ahorro (Trade Republic) ----------
  function vistaAhorro() {
    var t = hoy(), ra = C.resumenAhorro(V, t);
    var h = '<div class="title"><span>Ahorro</span>' + pillHTML() + '</div>';
    h += '<div class="hero tr"><span class="label">Trade Republic · total</span><span class="big amt">' + fmt(ra.total) + '</span>' +
      '<div class="pair"><div>Aportado<b class="amt">' + fmt(ra.aportado) + '</b></div><div>Intereses<b class="amt">' + fmt(ra.intereses) + '</b></div></div></div>';
    ra.meses.forEach(function (a) {
      if (a.estado || !a.aviso) return;
      var txt = a.retiradas.map(function (r) { return '<b class="k">' + fmt(r.importe) + '</b> el ' + fCorta(r.fecha); }).join(', ');
      h += '<div class="alert red">⚠️<div class="grow">Pasaste ' + txt + ' de Trade Republic a Santander' +
        (a.repuesto > 0 ? ' y has devuelto <b class="k">' + fmt(a.repuesto) + '</b>; faltan <b class="k">' + fmt(a.sinReponer) + '</b>' : '') +
        '. Revisa el ahorro de ' + C.nombreMes(a.mes) + '.</div></div>';
    });
    var porAnio = {};
    ra.meses.forEach(function (a) { (porAnio[a.mes.slice(0, 4)] = porAnio[a.mes.slice(0, 4)] || []).push(a); });
    Object.keys(porAnio).sort().reverse().forEach(function (y, i) {
      var ms = porAnio[y].slice().reverse(), ap = 0, int = 0, si = 0, ev = 0;
      ms.forEach(function (a) { ap += a.neto; if (a.interesesOk) int += a.intereses; if (a.estado) { ev++; if (a.estado === 'si') si++; } });
      var abierto = LS.get('anio.' + y, i === 0);
      h += '<details class="year" data-anio="' + y + '"' + (abierto ? ' open' : '') + '><summary><span>' + y + '</span><small class="amt">' + fmt0(ap) + ' · ' + fmt(int) + ' int.</small></summary>' +
        '<div class="ysum"><div>Aportado<b class="amt">' + fmt0(ap) + '</b></div><div>Intereses<b class="amt">' + fmt(int) + '</b></div><div>Cumplidos<b>' + si + ' de ' + ev + '</b></div></div>' +
        ms.map(filaAhorro).join('') + '</details>';
    });
    h += '<p class="note">Las aportaciones se apuntan solas al marcar el ahorro en Santander, o con ＋ → Transferencia. Los intereses de cada mes se pagan el día 1 del siguiente.</p>';
    return h;
  }

  function filaAhorro(a) {
    // Lo ahorrado de verdad: lo aportado menos lo que has sacado (lo devuelto ya está en lo aportado)
    var pct = a.objetivo > 0 ? Math.max(0, Math.min(100, a.neto / a.objetivo * 100)) : (a.neto > 0 ? 100 : 0);
    var h = '<div class="mrow"><div class="mtop"><span>' + nombreMes(a.mes) + '</span><button class="amt" data-act="objetivo" data-id="' + a.mes + '" aria-label="Cambiar objetivo de ' + C.nombreMes(a.mes) + '">' + fmt0(a.neto) + ' / ' + fmt0(a.objetivo) + '</button></div>' +
      '<div class="bar"><i class="' + (pct >= 100 ? 'ok' : '') + '" style="width:' + pct + '%"></i></div>';
    if (a.previo) {
      // Mes anterior a empezar con la app: solo cuenta el ahorro transferido después
    } else if (a.interesesOk) {
      h += '<div class="mline"><span class="k">Intereses <button class="amt" data-act="intereses" data-id="' + a.mes + '">' + fmt(a.intereses) + '</button></span>' + sw(true, 'int-off', 'data-id="' + a.mes + '" aria-label="Intereses recibidos"', 'green') + '</div>';
    } else if (a.mesTerminado) {
      h += '<div class="mline"><span class="k">Intereses (estimado) <b class="amt">' + fmt(a.interesEstimado || 0) + '</b></span>' + sw(false, 'int-on', 'data-id="' + a.mes + '" aria-label="Intereses recibidos"', 'green') + '</div>';
    } else {
      h += '<div class="mline"><span class="k">Intereses hasta hoy (est.) <b class="amt">' + fmt(a.interesEstimado || 0) + '</b></span><span class="small mut">se pagan el 1 ' + MESES[+C.mesSig(a.mes).slice(5) - 1] + '</span></div>';
    }
    h += '<div class="mline"><span class="k">Ahorro</span><div class="tri" role="radiogroup" aria-label="Ahorro de ' + C.nombreMes(a.mes) + '">' +
      [['', 'p', 'Pendiente'], ['si', 'y', '✓ Cumplido'], ['no', 'n', '✗ No']].map(function (o) {
        return '<button class="' + o[1] + (a.estado === o[0] ? ' on' : '') + '" role="radio" aria-checked="' + (a.estado === o[0]) + '" data-act="estado" data-id="' + a.mes + '" data-v="' + o[0] + '">' + o[2] + '</button>';
      }).join('') + '</div></div>';
    if (a.retiradas.length) {
      var sac = a.retiradas.map(function (r) { return 'Sacaste ' + fmt(r.importe) + ' el ' + fCorta(r.fecha); }).join(' · ');
      if (a.sinReponer < 0.005) h += '<div class="mwarn ok">↩️ ' + sac + ' · ya lo has devuelto</div>';
      else h += '<div class="mwarn">⚠️ ' + sac + (a.repuesto > 0 ? ' · devuelto ' + fmt(a.repuesto) : '') + '</div>';
    }
    return h + '</div>';
  }

  // ---------- Deudas ----------
  function vistaDeudas() {
    var ds = C.deudas(V), total = C.totalMeDeben(V);
    var h = '<div class="title"><span>Deudas</span>' + pillHTML() + '</div>';
    if (total > 0) h += '<div class="debts"><span>Te deben en total</span><b class="amt" style="font-size:20px">' + fmt(total) + '</b></div>';
    h += '<div class="card"><h3>Me deben <span>' + (ds.length ? 'Toca para ver el detalle' : '') + '</span></h3>' +
      (ds.length ? ds.map(function (d) {
        var p = d.items[0], resto = d.items.length - 1;
        var info = p ? esc(p.deuda.concepto || 'Gasto compartido') + ' · ' + fCorta(p.deuda.fecha) + (resto > 0 ? ' y ' + resto + ' más' : '') : '';
        if (d.pagado > 0) info += ' · pagado ' + fmt(d.pagado);
        return '<div class="item tap" data-act="persona" data-id="' + esc(d.persona) + '"><div class="emo">👤</div><div class="grow"><div class="t">' + esc(d.persona) + '</div><small>' + info + '</small></div><span class="amt neg">' + fmt(d.pendiente) + '</span><span class="chev">›</span></div>';
      }).join('') : '<div class="empty">Nadie te debe nada.</div>') + '</div>';
    h += '<p class="note">Cuando te paguen, pulsa ＋ → Ingreso y activa «Salda una deuda». Se descuenta sola.</p>';
    var pend = C.devolucionesPendientes(V);
    h += '<div class="card"><h3>Devoluciones pendientes <span class="amt">' + (pend.length ? fmt(C.totalDevolPend(V)) : '') + '</span></h3>' +
      (pend.length ? pend.map(function (m) {
        return '<div class="item tap" data-act="editar" data-id="' + esc(m.id) + '"><div class="emo">' + esc(iconoFijo(m) || icono(m.cat)) + '</div><div class="grow"><div class="t">' + esc(m.concepto || m.sub || m.cat || 'Compra') + '</div>' +
          '<small>Devuelto el ' + fCorta(m.fechaDevolPend || m.fecha) + '</small></div><span class="amt">' + fmt(m.devolPend) + '</span>' +
          sw(false, 'devol-ok', 'data-id="' + esc(m.id) + '" aria-label="Ya me han devuelto ' + esc(m.concepto || '') + '"', 'green') + '</div>';
      }).join('') : '<div class="empty">No esperas ninguna devolución. Actívala en el gasto con «📦 Lo he devuelto».</div>') + '</div>' + (pend.length ? avisoServidor() : '');
    var debo = (V.debo || []).slice().sort(function (a, b) { return a.fecha < b.fecha ? -1 : 1; });
    h += '<div class="card"><h3>Debo <span>Solo recordatorio</span></h3>' +
      debo.map(function (d) {
        return '<div class="item tap" data-act="debo" data-id="' + esc(d.id) + '"><div class="emo">🧾</div><div class="grow"><div class="t">A ' + esc(d.persona) + '</div><small>' + esc(d.concepto || fCorta(d.fecha)) + '</small></div>' +
          (d.importe !== '' && d.importe != null ? '<span class="amt">' + fmt(d.importe) + '</span>' : '') + sw(false, 'debo-ok', 'data-id="' + esc(d.id) + '" aria-label="Pagado a ' + esc(d.persona) + '"') + '</div>';
      }).join('') + '<button class="addrow" data-act="debo-nuevo">＋ Añadir recordatorio</button></div>';
    return h;
  }

  // ---------- Más ----------
  function vistaMas() {
    var activos = (V.fijos || []).filter(function (f) { return f.activo !== false; }).length;
    var met = caja ? ({ passkey: 'Face ID', 'passkey-local': 'Face ID', password: 'Contraseña' }[caja.metodo] || caja.metodo) + ' · bloqueo a los 30 s' : (modo() === 'demo' ? 'Modo demo' : 'Sin proteger');
    var e = estadoTexto();
    function fila(emo, t, s, act, id) { return '<div class="item tap" data-act="' + act + '" data-id="' + id + '"><div class="emo">' + emo + '</div><div class="grow"><div class="t">' + t + '</div>' + (s ? '<small>' + s + '</small>' : '') + '</div><span class="chev">›</span></div>'; }
    var h = '<div class="title"><span>Más</span>' + pillHTML() + '</div>' + avisosGenerales();
    h += '<div class="card">' + fila('📊', 'Estadísticas', '', 'sub', 'stats') + fila('📌', 'Gastos fijos', activos + ' activos', 'sub', 'fijos') +
      fila('🏷️', 'Categorías', cats('gasto').length + cats('ingreso').length + ' categorías', 'sub', 'cats') + fila('📅', 'Meses anteriores', 'Previsto frente a real', 'sub', 'meses') + '</div>';
    h += '<div class="card">' + fila('🔒', 'Seguridad', met, 'sub', 'seguridad') + fila('💾', 'Copia de seguridad', 'Descargar todos tus datos (JSON)', 'exportar', '') +
      (modo() === 'demo' ? '' : fila('🔗', 'Conexión con la hoja', e.txt + (sync.ultimo ? ' · ' + new Date(sync.ultimo).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : ''), 'sub', 'conexion')) +
      '<div class="item"><div class="emo">ℹ️</div><div class="grow"><div class="t">Versión de la app</div></div><b class="amt">' + VERSION + '</b></div></div>';
    if (modo() === 'demo') h += '<button class="btn block" data-act="salir-demo">Salir del modo de ejemplo</button>';
    return h;
  }
  function cabSub(t) { return '<button class="back" data-act="atras">‹ Más</button><div class="title">' + t + '</div>'; }

  function vistaFijos() {
    var fs = (V.fijos || []).slice().sort(function (a, b) { return (+a.orden || 0) - (+b.orden || 0); });
    var h = cabSub('Gastos fijos') + '<div class="card">' + fs.map(function (f) {
      var ahorro = f.tipo === 'ahorro';
      var frec = f.frecuencia === 'mensual' ? 'Día ' + f.dia : f.frecuencia === 'dias' ? 'Cada ' + f.cada + ' días' : 'Sin día fijo';
      if (ahorro) frec += ' · a Trade Republic';
      if (f.activo === false) frec += ' · pausado';
      return '<div class="item tap' + (f.activo === false ? ' done' : '') + '" data-act="fijo" data-id="' + esc(f.id) + '"><div class="emo' + (ahorro ? ' tr' : '') + '">' + esc(f.icono || (ahorro ? '🐷' : icono(f.cat))) + '</div><div class="grow"><div class="t">' + esc(f.concepto) + '</div><small>' + frec + '</small></div>' +
        '<span class="amt">' + (ahorro ? fmt(C.objetivoMes(V, C.mesDe(hoy()))) : fmt(f.importe)) + '</span><span class="chev">›</span></div>';
    }).join('') + '<button class="addrow" data-act="fijo-nuevo">＋ Añadir gasto fijo</button></div>' +
      '<p class="note">No se apuntan solos: cada mes aparecen en la previsión y tú los marcas cuando te los cobren.</p>';
    return h;
  }

  function vistaCategorias() {
    function lista(tipo, titulo) {
      return '<div class="card"><h3>' + titulo + '</h3>' + cats(tipo).map(function (c) {
        return '<div class="item tap" data-act="cat" data-id="' + esc(c.cat) + '"><div class="emo">' + esc(c.icono || '•') + '</div><div class="grow"><div class="t">' + esc(c.cat) + '</div><small>' + esc(subs(c.cat).join(', ') || 'Sin subcategorías') + '</small></div><span class="chev">›</span></div>';
      }).join('') + '<button class="addrow" data-act="cat-nueva" data-id="' + tipo + '">＋ Nueva categoría</button></div>';
    }
    return cabSub('Categorías') + lista('gasto', 'Gastos') + lista('ingreso', 'Ingresos');
  }

  function vistaMeses() {
    var t = hoy(), meses = C.rangoMeses(C.mesInicio(V, t), C.mesDe(t)).reverse();
    return cabSub('Meses anteriores') + '<div class="card">' + meses.map(function (m) {
      var r = C.resumenMes(V, m);
      return '<div class="item tap" data-act="mes" data-id="' + m + '"><div class="emo">📅</div><div class="grow"><div class="t">' + nombreMes(m, true) + '</div><small>Ingresos ' + fmt(r.ingresos) + ' · ahorro ' + fmt(r.ahorro) + '</small></div><span class="amt neg">−' + fmt(r.gastos) + '</span><span class="chev">›</span></div>';
    }).join('') + '</div>';
  }

  /** Gasto (tu parte) por subcategoría en esos meses: {cat: {sub: importe}}. Lo que no tiene subcategoría va en ''. */
  function gastoPorSub(meses) {
    var out = {};
    V.movimientos.forEach(function (m) {
      if (m.tipo !== 'gasto' || meses.indexOf(C.mesDe(m.fecha)) < 0) return;
      var c = m.cat || 'Sin categoría', s = m.sub || '', o = out[c] = out[c] || {};
      o[s] = C.r2((o[s] || 0) + C.parteMia(m));
    });
    return out;
  }
  /** Barras por categoría; al tocar una se despliegan sus subcategorías. */
  function hbars(porCat, meses) {
    var porSub = gastoPorSub(meses);
    var ks = Object.keys(porCat).filter(function (k) { return porCat[k] > 0; }).sort(function (a, b) { return porCat[b] - porCat[a]; });
    if (!ks.length) return '<div class="empty">Sin gastos en este periodo.</div>';
    var max = porCat[ks[0]];
    return ks.map(function (k) {
      var ss = porSub[k] || {};
      return '<details class="hcat" data-cat="' + esc(k) + '"' + (ui.statsCats[k] ? ' open' : '') + '><summary class="hbar"><span>' + icono(k) + '</span><div><div class="small" style="margin-bottom:3px">' + esc(k) + '</div><div class="track"><i style="width:' + Math.max(2, porCat[k] / max * 100) + '%"></i></div></div><span class="amt">' + fmt(porCat[k]) + '</span><span class="chev">›</span></summary>' +
        '<div class="hsubs">' + Object.keys(ss).filter(function (x) { return ss[x] > 0; }).sort(function (x, y) { return ss[y] - ss[x]; }).map(function (x) {
          return '<div class="mline"><span>' + (x ? esc(x) : 'Sin subcategoría') + ' <small class="mut">' + Math.round(ss[x] / porCat[k] * 100) + ' %</small></span><b class="amt">' + fmt(ss[x]) + '</b></div>';
        }).join('') + '</div></details>';
    }).join('') + '<div style="height:8px"></div>';
  }

  /**
   * Columnas de una gráfica: se tocan para ver sus cantidades debajo.
   * meses: [AAAA-MM]; barras(i) → html de las barras; texto(i) → cantidades; etiqueta(m) → nombre corto.
   */
  function columnas(id, meses, barras, texto, etiqueta, extra) {
    extra = extra || {}; // {cls, encima: html sobre las barras, vacio: texto si no hay nada elegido}
    var sel = meses.indexOf(ui.statsCol[id]);
    return '<div class="cols' + (extra.cls ? ' ' + extra.cls : '') + (sel >= 0 ? ' consel' : '') + '">' + meses.map(function (m, i) {
      return '<button class="col' + (i === sel ? ' on' : '') + '" data-act="stats-col" data-g="' + id + '" data-id="' + m + '" aria-pressed="' + (i === sel) + '" aria-label="' + nombreMes(m, true) + '">' + barras(i) + '</button>';
    }).join('') + (extra.encima || '') + '</div><div class="collabels' + (extra.cls ? ' ' + extra.cls : '') + '">' + meses.map(function (m, i) { return '<span' + (i === sel ? ' class="on"' : '') + '>' + etiqueta(m) + '</span>'; }).join('') + '</div>' +
      '<div class="colinfo" aria-live="polite">' + (sel >= 0 ? '<b>' + nombreMes(meses[sel], true) + '</b>' + texto(sel) : extra.vacio || '<span class="mut">Toca una barra para ver la cantidad.</span>') + '</div>';
  }

  /** Trade Republic en un año: barras con lo que hay y línea discontinua con lo que debería haber. */
  function tarjetaPlan(t) {
    var act = C.mesDe(t), y0 = C.resumenAhorro(V, t).meses[0].mes.slice(0, 4), y1 = t.slice(0, 4);
    var y = ui.statsAnio >= y0 && ui.statsAnio < y1 ? ui.statsAnio : y1;
    var ps = C.planAhorro(V, t, y), max = Math.max.apply(null, ps.map(function (p) { return Math.max(p.plan || 0, p.real || 0, 1); })) * 1.04;
    var pts = ps.map(function (p, i) { return p.plan === null ? '' : (i + 0.5) + ',' + (100 - Math.max(0, p.plan) / max * 100).toFixed(2); }).filter(Boolean);
    var dif = function (p) {
      var d = C.r2(p.real - p.plan);
      return Math.abs(d) < 0.005 ? '<span>Justo lo previsto ✓</span>' : '<span>' + (d > 0 ? 'Vas por delante' : 'Te faltan') + ' <b class="amt ' + (d > 0 ? 'pos' : 'neg') + '">' + fmt(Math.abs(d)) + '</b></span>';
    };
    // Cómo vas: hoy frente a fin de este mes o, en un año pasado, a fin de diciembre
    var con = ps.filter(function (p) { return p.real !== null; }), ult = con[con.length - 1], prev = C.planAhorro(V, t, C.mesAnt(ult.mes).slice(0, 4)).filter(function (p) { return p.mes === C.mesAnt(ult.mes); })[0];
    var alDia = ult.mes === act && ult.real < ult.plan - 0.004 && ult.real >= (prev && prev.plan !== null ? prev.plan : ult.plan - ult.objetivo) - 0.004;
    var resumen = '<span>A fin de ' + C.nombreMes(ult.mes) + (ult.mes === act ? ' deberías tener' : ' debías tener') + ' <b class="amt">' + fmt(ult.plan) + '</b></span>' + dif(ult) +
      (alDia ? '<span class="mut">Vas al día: solo falta completar ' + C.nombreMes(ult.mes) + '.</span>' : '');
    var nav = function (yy, txt, eti) { var ok = yy >= y0 && yy <= y1; return '<button data-act="stats-anio" data-id="' + yy + '" aria-label="' + eti + '"' + (ok ? '' : ' disabled') + '>' + txt + '</button>'; };
    return '<div class="card"><h3>Ahorro en Trade Republic ' + (y0 === y1 ? y : '') + ' <span class="amt">' + fmt(ult.real) + '</span></h3>' +
      (y0 === y1 ? '' : '<div class="mesnav" style="padding:0 16px">' + nav(String(+y - 1), '‹', 'Año anterior') + '<b>' + y + '</b>' + nav(String(+y + 1), '›', 'Año siguiente') + '</div>') +
      columnas('tr', ps.map(function (p) { return p.mes; }), function (i) {
        return ps[i].real === null ? '' : '<i class="c" style="height:' + Math.max(0, ps[i].real / max * 100) + '%"></i>';
      }, function (i) {
        var p = ps[i];
        if (p.plan === null) return '<span class="mut">Aún no usabas la app.</span>';
        return (p.real === null ? '' : '<span>' + (p.mes === act ? 'Tienes' : 'Tenías') + ' <b class="amt">' + fmt(p.real) + '</b></span>') +
          '<span>Previsto <b class="amt">' + fmt(p.plan) + '</b></span>' + (p.real === null ? '' : dif(p)) +
          '<span class="mut">Objetivo del mes ' + fmt0(p.objetivo) + (p.logrado === true ? ' · ✓ logrado' : p.logrado === false ? ' · ✗ no logrado' : '') + '</span>';
      }, function (m) {
        var p = ps[+m.slice(5) - 1];
        return cap(MESES[+m.slice(5) - 1]) + '<br><b class="' + (p.logrado ? 'pos' : 'neg') + '">' + (p.logrado === true ? '✓' : p.logrado === false ? '✗' : '&nbsp;') + '</b>';
      }, { cls: 'plan', vacio: resumen, encima: '<svg viewBox="0 0 12 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="' + pts.join(' ') + '"/></svg>' }) +
      '<div class="legend"><span><i style="background:var(--tr)"></i>Lo que tienes</span><span><i class="dash"></i>Lo que deberías tener</span><span>✓ ahorro del mes logrado</span></div>' +
      '<p class="note" style="margin:0;padding:0 16px 12px">Previsto para fin de ' + y + ': <b class="amt">' + fmt(ps[11].plan) + '</b>. Toca un mes para ver el detalle.</p></div>';
  }

  function vistaStats() {
    var t = hoy(), mes = C.mesDe(t), ini = C.mesInicio(V, t), todos = C.rangoMeses(ini, mes);
    // Mes que se mira: el elegido con las flechas o, si no hay (o ya no vale), el actual
    var i = ui.stats === 'mes' ? todos.indexOf(ui.statsMes) : -1, mv = i >= 0 ? todos[i] : mes, pasado = mv !== mes;
    if (i < 0) i = todos.length - 1;
    var sel = ui.stats === 'mes' ? [mv] : ui.stats === 'anio' ? todos.filter(function (m) { return m.slice(0, 4) === mes.slice(0, 4); }) : todos;
    var tot = { ingresos: 0, gastos: 0, ahorro: 0, porCategoria: {} };
    sel.forEach(function (m) {
      var r = C.resumenMes(V, m);
      tot.ingresos += r.ingresos; tot.gastos += r.gastos; tot.ahorro += r.ahorro;
      Object.keys(r.porCategoria).forEach(function (k) { tot.porCategoria[k] = (tot.porCategoria[k] || 0) + r.porCategoria[k]; });
    });
    var tasa = tot.ingresos > 0 ? Math.round(tot.ahorro / tot.ingresos * 100) + ' %' : '—';
    var h = cabSub('Estadísticas') + '<div class="seg">' + [['mes', 'Mes'], ['anio', 'Este año'], ['todo', 'Todo']].map(function (o) {
      return '<button class="' + (ui.stats === o[0] ? 'on' : '') + '" data-act="stats" data-id="' + o[0] + '">' + o[1] + '</button>';
    }).join('') + '</div>';
    if (ui.stats === 'mes') {
      var flecha = function (m, txt, eti) { return '<button data-act="stats-mes" data-id="' + (m || '') + '" aria-label="' + eti + '"' + (m ? '' : ' disabled') + '>' + txt + '</button>'; };
      h += '<div class="mesnav">' + flecha(todos[i - 1], '‹', 'Mes anterior') + '<b aria-live="polite">' + nombreMes(mv, true) + '</b>' + flecha(todos[i + 1], '›', 'Mes siguiente') + '</div>';
    }
    h += '<div class="card"><h3>Resumen</h3><div class="tiles">' +
      '<div class="tile"><div class="k">Ingresos</div><div class="v amt pos">' + fmt(tot.ingresos) + '</div></div>' +
      '<div class="tile"><div class="k">Gastos (tu parte)</div><div class="v amt neg">' + fmt(tot.gastos) + '</div></div>' +
      '<div class="tile"><div class="k">Ahorro</div><div class="v amt">' + fmt(tot.ahorro) + '</div></div>' +
      '<div class="tile"><div class="k">Tasa de ahorro</div><div class="v">' + tasa + '</div></div></div></div>';
    h += '<div class="card"><h3>Gasto por categoría <span class="amt">' + fmt(tot.gastos) + '</span></h3>' + hbars(tot.porCategoria, sel) + '</div>';

    var ult = todos.slice(-6), rs = ult.map(function (m) { return C.resumenMes(V, m); });
    var max = Math.max.apply(null, rs.map(function (r) { return Math.max(r.ingresos, r.gastos, 1); }));
    h += '<div class="card"><h3>Ingresos y gastos <span>Últimos meses</span></h3>' + columnas('ig', ult, function (i) {
      return '<i class="a" style="height:' + (rs[i].ingresos / max * 100) + '%"></i><i class="b" style="height:' + (rs[i].gastos / max * 100) + '%"></i>';
    }, function (i) {
      return '<span>Ingresos <b class="amt pos">' + fmt(rs[i].ingresos) + '</b></span><span>Gastos <b class="amt neg">' + fmt(rs[i].gastos) + '</b></span>';
    }, function (m) { return cap(MESES[+m.slice(5) - 1]); }) +
      '<div class="legend"><span><i style="background:var(--pos)"></i>Ingresos</span><span><i style="background:var(--acc2)"></i>Gastos</span></div></div>';

    // El ahorro a Trade no entra en estas cuentas (va en Ahorro), igual que en «Te quedaría».
    var rp = C.resumenPrevision(V, mv, t), realH = 0, prevH = 0;
    var gastosPrev = rp.lineas.filter(function (l) { return !l.esAhorro; }), ahorroL = rp.lineas.filter(function (l) { return l.esAhorro; })[0];
    gastosPrev.forEach(function (l) { realH += l.gastado; if (l.pagos.length) prevH += l.importe - l.restante; });
    var fueraMovs = V.movimientos.filter(function (m) { return m.tipo === 'gasto' && !m.previsto && C.mesDe(m.fecha) === mv && C.parteMia(m) > 0; })
      .sort(function (x, y) { return C.parteMia(y) - C.parteMia(x); });
    var fuera = C.resumenMes(V, mv).fueraPrevision, este = pasado ? 'ese' : 'este', pend = pasado ? 'Sin marcar' : 'Pendiente';
    var filaE = function (izq, sub, der, cls) { return '<div class="mline"><span>' + izq + (sub ? ' <small class="mut">' + sub + '</small>' : '') + '</span><b class="amt' + (cls ? ' ' + cls : '') + '">' + der + '</b></div>'; };
    var expl = '<details class="done-list"><summary>¿De dónde sale?</summary><div class="explica">' +
      '<p><b>Previsto en total</b> (' + fmt(rp.total) + '): lo que esperabas gastar ' + este + ' mes en tus gastos fijos y en las partidas que añadiste a la previsión.' +
      (ahorroL ? ' El ahorro a Trade (' + fmt(ahorroL.importe) + ') no se cuenta aquí: va en la pestaña Ahorro.' : '') + '</p>' +
      '<p><b>Pagado de lo previsto</b> (' + fmt(realH) + '): lo que de verdad pagaste en las partidas ya marcadas y las compras que apuntaste a las demás (solo tu parte). Entre paréntesis, lo que tenías previsto para esas mismas partidas, si no coincide.</p>' +
      '<p><b>' + pend + '</b> (' + fmt(rp.pendiente) + '): lo que ' + (pasado ? 'quedó sin gastar en las partidas que no marcaste' : 'queda por gastar en las partidas que aún no has marcado') + '.</p>' +
      gastosPrev.map(function (l) {
        return filaE(esc(l.concepto), l.hecho ? 'previsto ' + fmt(l.importe) : (l.pagos.length ? 'gastado ' + fmt(l.gastado) + ' de ' + fmt(l.importe) + ' · ' : '') + pend.toLowerCase(), fmt(l.hecho ? l.gastado : l.restante), l.hecho ? '' : 'mut');
      }).join('') +
      '<p><b>Gastos fuera de la previsión</b> (' + fmt(fuera) + '): lo que ' + (pasado ? 'gastaste' : 'has gastado') + ' ' + este + ' mes sin partida en la previsión (solo tu parte, y descontando devoluciones).</p>' +
      (fueraMovs.length ? fueraMovs.map(function (m) { return filaE(esc(m.concepto || m.sub || m.cat), fCorta(m.fecha), fmt(C.parteMia(m))); }).join('') : '<p class="mut">Ninguno.</p>') +
      '</div></details>';
    h += '<div class="card"><h3>Previsión de ' + C.nombreMes(mv) + '</h3><table class="data">' +
      '<tr><td>Previsto en total</td><td class="amt">' + fmt(rp.total) + '</td></tr>' +
      '<tr><td>Pagado de lo previsto</td><td class="amt">' + fmt(realH) + (Math.abs(realH - prevH) > 0.004 ? ' <span class="mut">(previsto ' + fmt(prevH) + ')</span>' : '') + '</td></tr>' +
      '<tr><td>' + pend + '</td><td class="amt">' + fmt(rp.pendiente) + '</td></tr>' +
      '<tr><td>Gastos fuera de la previsión</td><td class="amt">' + fmt(fuera) + '</td></tr></table>' + expl + '</div>';

    h += tarjetaPlan(t);

    var am = C.resumenAhorro(V, t).meses, cumplidos = am.filter(function (a) { return a.estado === 'si'; }).length, eval_ = am.filter(function (a) { return a.estado; }).length;
    h += '<div class="card"><h3>Meses de ahorro <span>' + cumplidos + ' de ' + eval_ + ' cumplidos</span></h3><div class="cal">' + am.map(function (a) {
      return '<div class="' + (a.estado === 'si' ? 'y' : a.estado === 'no' ? 'n' : '') + '" title="' + nombreMes(a.mes, true) + '">' + cap(MESES[+a.mes.slice(5) - 1]) + (a.mes.slice(0, 4) !== mes.slice(0, 4) ? " '" + a.mes.slice(2, 4) : '') + '</div>';
    }).join('') + '</div></div>';
    return h;
  }

  function vistaSeguridad() {
    var h = cabSub('Seguridad');
    if (modo() === 'demo') return h + '<p class="note">En el modo de ejemplo no se guarda nada protegido. Conecta tu hoja para activar Face ID.</p>';
    h += '<div class="card"><div class="pad" style="padding-top:12px">' + (caja
      ? '🔒 Los datos de este móvil están cifrados (AES-256). Se abren con ' + (caja.metodo === 'password' ? 'tu contraseña' : 'Face ID') + ' y se bloquean solos a los 30 s fuera de la app.'
      : '⚠️ Este móvil aún no está protegido.') + '</div></div>';
    if (caja) h += '<button class="btn block" data-act="bloquear">Bloquear ahora</button>';
    h += '<button class="btn block" data-act="proteger">' + (caja ? 'Cambiar Face ID / contraseña' : 'Proteger con Face ID') + '</button>';
    if (seguridad) h += '<p class="note">Intentos con clave incorrecta en los últimos 7 días: ' + (seguridad.fallos7d || 0) + '.</p>';
    return h;
  }

  function vistaConexion() {
    var e = estadoTexto();
    var h = cabSub('Conexión') + '<div class="field">' +
      '<div class="frow"><span class="k">URL</span><input id="a-url" value="' + esc(sesion.url) + '" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="frow"><span class="k">Clave secreta</span><input id="a-clave" type="password" value="' + esc(sesion.clave) + '" autocomplete="off"></div></div>' +
      '<button class="btn block" data-act="guardar-conexion">Guardar</button>' +
      '<div class="card"><div class="item"><div class="grow"><div class="t">Estado: ' + e.txt + '</div>' + (sync.error ? '<small class="neg">' + esc(sync.error) + '</small>' : '') +
      (sync.ultimo ? '<small>Última sincronización: ' + new Date(sync.ultimo).toLocaleString('es-ES') + '</small>' : '') + '</div><button class="btn small" data-act="sync">Sincronizar</button></div></div>';
    if (queue.length && sync.estado === 'err') h += '<button class="btn block danger" data-act="descartar-cola">Descartar ' + queue.length + ' cambio(s) sin enviar</button>';
    h += '<button class="btn block danger" data-act="reconectar">Reconectar desde cero</button>' +
      '<p class="note">«Reconectar desde cero» borra los datos de este móvil (tu hoja de Google no se toca) y vuelve a pedir la URL y la clave.</p>';
    return h;
  }

  // ---------------------------------------------------------------- hojas (ventanas inferiores)
  var hoja = null;
  /**
   * o: {titulo, html, guardar (texto del botón), onGuardar(), onClick(e), onInput(e), onMount(body), fija}
   */
  function abrirHoja(o) {
    cerrarHoja();
    hoja = document.createElement('div');
    hoja.className = 'overlay';
    if (o.fija) hoja.dataset.fija = '1';
    hoja.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + esc(o.titulo) + '"><div class="sheet-top"><div class="grab"></div><div class="sheet-head">' +
      (o.fija ? '<span style="min-width:70px"></span>' : '<button class="cancel" data-h="cancel">Cancelar</button>') + '<b>' + esc(o.titulo) + '</b>' +
      (o.guardar ? '<button class="save" data-h="save">' + esc(o.guardar) + '</button>' : '<span style="min-width:70px"></span>') +
      '</div></div><div class="sheet-body">' + (o.html || '') + '</div></div>';
    var el = hoja, body = $('.sheet-body', el);
    el._o = o;
    el.addEventListener('click', function (e) {
      if (e.target === el) { if (!o.fija) cerrarHoja(true); return; }
      var hb = e.target.closest('[data-h]');
      if (hb) { if (hb.dataset.h === 'cancel') cerrarHoja(true); else if (o.onGuardar) o.onGuardar(); return; }
      if (o.onClick) o.onClick(e);
    });
    if (o.onInput) { el.addEventListener('input', o.onInput); el.addEventListener('change', o.onInput); }
    if (!o.fija) deslizarParaCerrar(el);
    document.body.appendChild(el);
    document.body.style.overflow = 'hidden';
    if (o.onMount) o.onMount(body);
    return body;
  }
  function cerrarHoja(animado) {
    var el = hoja;
    if (el) {
      hoja = null;
      if (animado) {
        var sh = $('.sheet', el);
        sh.style.transition = 'transform .2s ease-in'; sh.style.transform = 'translateY(100%)';
        el.style.transition = 'opacity .2s'; el.style.opacity = '0';
        setTimeout(function () { el.remove(); }, 200);
      } else el.remove();
      render();
      if (el._o && el._o.alCerrar) el._o.alCerrar();
    }
    document.body.style.overflow = '';
  }
  /** Arrastrar la hoja hacia abajo (desde arriba del todo) la cierra. */
  function deslizarParaCerrar(ov) {
    var sh = $('.sheet', ov), y0 = 0, x0 = 0, t0 = 0, dy = 0, estado = 0;
    sh.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { estado = -1; return; }
      var enCabecera = !!e.target.closest('.sheet-top');
      estado = (sh.scrollTop <= 0 || enCabecera) && !e.target.closest('input,select,textarea') ? 1 : -1;
      y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; t0 = Date.now(); dy = 0;
    }, { passive: true });
    sh.addEventListener('touchmove', function (e) {
      if (estado <= 0) return;
      var y = e.touches[0].clientY - y0, x = e.touches[0].clientX - x0;
      if (estado === 1) {
        if (Math.abs(y) < 6 && Math.abs(x) < 6) return;
        if (y <= 0 || Math.abs(x) > Math.abs(y)) { estado = -1; return; }
        estado = 2; sh.style.transition = 'none';
      }
      dy = Math.max(0, y);
      sh.style.transform = 'translateY(' + dy + 'px)';
      ov.style.backgroundColor = 'rgba(0,0,0,' + (0.35 * Math.max(0, 1 - dy / 400)) + ')';
      e.preventDefault();
    }, { passive: false });
    function fin() {
      if (estado !== 2) { estado = 0; return; }
      estado = 0;
      var v = dy / Math.max(1, Date.now() - t0);
      if (dy > 110 || (dy > 40 && v > 0.6)) { cerrarHoja(true); return; }
      sh.style.transition = 'transform .2s ease-out'; sh.style.transform = '';
      ov.style.backgroundColor = '';
    }
    sh.addEventListener('touchend', fin);
    sh.addEventListener('touchcancel', fin);
  }
  /** Repinta el contenido de la hoja abierta conservando el desplazamiento. */
  function repintar(body, html) {
    var sh = body.parentNode, y = sh.scrollTop;
    body.innerHTML = html; sh.scrollTop = y;
  }
  function error(body, msg) { var e = $('.hint.bad', body) || $('[data-err]', body); if (e) { e.textContent = msg; e.className = 'hint bad'; } else toast(msg); }

  // ---------- Formulario de movimiento ----------
  function abrirMovimiento(m, preset) {
    var t = hoy(), f;
    if (m) {
      var ds = (V.deudas || []).filter(function (d) { return d.movId === m.id; });
      f = {
        id: m.id, tipo: m.tipo, cat: m.cat, sub: m.sub, concepto: m.concepto || '', importe: aInput(m.importe), fecha: m.fecha,
        compartido: m.tipo === 'gasto' && m.miParte !== '' && m.miParte != null, miParte: aInput(m.miParte),
        personas: ds.map(function (d) { return { nombre: d.persona, importe: aInput(d.importe) }; }),
        salda: m.pagaDeuda || '', dir: m.cuenta === TRADE ? 'ts' : 'st', previsto: m.previsto || '', prevImporte: m.prevImporte === undefined ? '' : m.prevImporte,
        devuelto: aInput(m.devuelto), fechaDevuelto: m.fechaDevuelto || '', 
        pendOn: C.num(m.devolPend) > 0, devolPend: aInput(m.devolPend), fechaDevolPend: m.fechaDevolPend || ''
      };
    } else {
      f = { id: '', tipo: 'gasto', cat: '', sub: '', concepto: '', importe: '', fecha: t, compartido: false, miParte: '', personas: [], salda: '', dir: 'st', previsto: '', prevImporte: '', devuelto: '', fechaDevuelto: '', pendOn: false, devolPend: '', fechaDevolPend: '' };
      for (var k in (preset || {})) f[k] = preset[k];
    }
    f.abreCiclo = !!(m && (C.marcaCiclo(m) || {}).abre);
    if (f.compartido && !f.personas.length) f.personas.push({ nombre: '', importe: '' });
    // Un pago que llevaba aparte lo que sobró («Redondeo de …»): se edita como un solo importe.
    var extraPrevio = f.id ? mov(f.id + '-extra') : null;
    if (extraPrevio) { f.importe = aInput(C.r2(C.num(f.importe) + C.num(extraPrevio.importe))); f.sobra = 'quedo'; }

    /** Partidas a las que se puede apuntar este gasto: las de la previsión actual y las que quedaron sin marcar de antes. */
    function opcionesPrev() {
      var viejas = C.partidasSinPagar(V, C.cicloActual(V, t).mes).map(function (p) { return { clave: 'prev:' + p.id, concepto: p.concepto, cat: p.cat, restante: estadoPrev(p).restante, vieja: true }; });
      var ls = C.previsionCiclo(V, t).concat(viejas).filter(function (l) { return !l.esAhorro && !l.hecho && l.clave !== f.previsto; });
      ls = ls.filter(function (l) { return f.cat && l.cat === f.cat; }).concat(ls.filter(function (l) { return !f.cat || l.cat !== f.cat; }));
      var h = '<option value="">Ninguna</option>', act = f.previsto ? lineaPrev(f.previsto) : null;
      if (f.previsto) h += '<option value="' + esc(f.previsto) + '" selected>' + esc(act ? act.concepto : 'Partida ya borrada') + (act && !act.hecho ? ' · quedan ' + fmt(act.restante) : '') + '</option>';
      return h + ls.map(function (l) {
        return '<option value="' + esc(l.clave) + '">' + esc(l.concepto) + (l.vieja ? ' (anterior)' : '') + ' · quedan ' + fmt(l.restante) + '</option>';
      }).join('');
    }
    function pintar() {
      var h = '<div class="seg">' + [['gasto', 'Gasto'], ['ingreso', 'Ingreso'], ['transferencia', 'Transferencia']].map(function (o) {
        return '<button class="' + (f.tipo === o[0] ? 'on' : '') + '" data-set="tipo" data-v="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>';
      if (f.tipo === 'transferencia') {
        h += '<div class="seg"><button class="' + (f.dir === 'st' ? 'on' : '') + '" data-set="dir" data-v="st">Santander → Trade</button><button class="' + (f.dir === 'ts' ? 'on' : '') + '" data-set="dir" data-v="ts">Trade → Santander</button></div>';
      }
      if (f.tipo === 'ingreso') {
        var ds = C.deudas(V), nombres = ds.map(function (d) { return d.persona; });
        if (f.salda && nombres.map(C.clavePersona).indexOf(C.clavePersona(f.salda)) < 0) nombres.unshift(f.salda);
        h += '<div class="field"><div class="frow"><span>Salda una deuda</span>' + sw(!!f.salda || f.saldaOn, 'toggle-salda') + '</div></div>';
        if (f.salda || f.saldaOn) {
          h += nombres.length ? '<div class="chips wrap">' + nombres.map(function (n) {
            var d = ds.filter(function (x) { return C.clavePersona(x.persona) === C.clavePersona(n); })[0];
            return '<button class="chip' + (C.clavePersona(f.salda) === C.clavePersona(n) ? ' on' : '') + '" data-set="salda" data-v="' + esc(n) + '">' + esc(n) + (d ? ' · ' + fmt(d.pendiente) : '') + '</button>';
          }).join('') + '</div>' : '<p class="hint">Nadie te debe nada ahora mismo.</p>';
          var ex = excesoPago();
          if (ex.sobra > 0) {
            h += '<div class="field"><div class="frow"><span>Sobran ' + fmt(ex.sobra / 100) + '</span></div><div class="seg" style="margin:0 10px 10px">' +
              [['quedo', 'Me lo quedo'], ['favor', 'A su favor']].map(function (o) {
                return '<button class="' + ((f.sobra || 'quedo') === o[0] ? 'on' : '') + '" data-set="sobra" data-v="' + o[0] + '">' + o[1] + '</button>';
              }).join('') + '</div></div>';
          }
        }
      }
      if ((f.tipo === 'gasto' || f.tipo === 'ingreso') && !(f.tipo === 'ingreso' && (f.salda || f.saldaOn))) {
        h += '<div class="cats">' + cats(f.tipo).map(function (c) {
          return '<button class="cat' + (f.cat === c.cat ? ' on' : '') + '" data-set="cat" data-v="' + esc(c.cat) + '"><span>' + esc(c.icono || '•') + '</span>' + esc(c.cat) + '</button>';
        }).join('') + '</div>';
        var ss = f.cat ? subs(f.cat) : [];
        if (ss.length) h += '<div class="chips">' + ss.map(function (s) { return '<button class="chip' + (f.sub === s ? ' on' : '') + '" data-set="sub" data-v="' + esc(s) + '">' + esc(s) + '</button>'; }).join('') + '</div>';
      }
      h += '<div class="field">' +
        ('<div class="frow"><span class="k">Concepto</span><input data-f="concepto" value="' + esc(f.concepto) + '" placeholder="' + esc(placeholderConcepto()) + '" maxlength="120" enterkeyhint="done"></div>') +
        '<div class="frow"><span class="k">Cantidad</span><input class="big amt" data-f="importe" inputmode="decimal" placeholder="0,00 €" value="' + esc(f.importe) + '" enterkeyhint="done"><button class="calcbtn" data-act="calc" data-t="importe" aria-label="Calculadora para la cantidad">🧮</button></div>' +
        '<div class="frow"><span class="k">Fecha</span><input type="date" data-f="fecha" value="' + esc(f.fecha) + '"></div></div>';
      if (f.tipo === 'gasto') {
        h += '<div class="field"><div class="frow"><span class="k">📌 Previsión</span><select data-prev aria-label="Partida de la previsión">' + opcionesPrev() + '</select></div></div>' +
          (f.previsto ? '<p class="note">' + (f.prevImporte !== '' ? 'Con este gasto la partida quedó pagada (previsto ' + fmt(f.prevImporte) + ').' : 'Se descuenta de esa partida; lo que sobre sigue pendiente.') + '</p>' : '');
        h += '<div class="field"><div class="frow"><span>Compartido</span>' + sw(f.compartido, 'toggle-comp') + '</div>';
        if (f.compartido) {
          h += '<div class="frow"><span class="k">Mi parte</span><b class="amt mia" data-mia>' + esc(textoMia()) + '</b></div>';
          f.personas.forEach(function (p, i) {
            h += '<div class="person"><span>👤</span><input class="name" data-p="' + i + '" data-pk="nombre" list="dl-personas" placeholder="Nombre" value="' + esc(p.nombre) + '" maxlength="40" autocapitalize="words">' +
              '<input class="imp amt" data-p="' + i + '" data-pk="importe" inputmode="decimal" placeholder="0,00 €" value="' + esc(p.importe) + '"><button class="calcbtn" data-act="calc" data-t="p' + i + '" aria-label="Calculadora para ' + esc(p.nombre || 'esta persona') + '">🧮</button><button class="x" data-act="quitar-persona" data-i="' + i + '" aria-label="Quitar">✕</button></div>';
          });
          h += '<div class="frow"><button class="link" data-act="add-persona">＋ Añadir persona</button><button class="link" data-act="repartir">Repartir a partes iguales</button></div>' +
            '<p class="note">Tu parte se calcula sola: la cantidad menos lo que te debe cada persona.</p>';
        }
        h += '</div>';
        if (f.id && C.num(f.devuelto) > 0) {
          h += '<div class="field"><div class="frow"><span class="k">↩️ Devuelto</span><input class="amt" data-f="devuelto" inputmode="decimal" value="' + esc(f.devuelto) + '"></div>' +
            '<div class="frow"><span class="k">Fecha devolución</span><input type="date" data-f="fechaDevuelto" value="' + esc(f.fechaDevuelto) + '"></div></div>';
        }
        h += '<div class="field"><div class="frow"><span>📦 Lo he devuelto, espero el dinero</span>' + sw(f.pendOn, 'toggle-pend') + '</div>';
        if (f.pendOn) {
          h += '<div class="frow"><span class="k">Me tienen que devolver</span><input class="amt" data-f="devolPend" inputmode="decimal" placeholder="0,00 €" value="' + esc(f.devolPend) + '"></div>' +
            '<div class="frow"><span class="k">Devuelto el</span><input type="date" data-f="fechaDevolPend" value="' + esc(f.fechaDevolPend) + '"></div>';
        }
        h += '</div>';
        if (f.pendOn) h += '<p class="note">Aparecerá en Deudas como recordatorio. Cuando llegue el dinero, márcalo allí y se descontará de este gasto.</p>' + avisoServidor();
        h += '<datalist id="dl-personas">' + C.personasConocidas(V).map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>';
      }
      if (m && C.esNomina(m) && f.tipo === 'ingreso' && f.cat === 'Nómina' && f.sub !== 'Paga extra' && cicloPropio().puede) {
        h += '<div class="field"><div class="frow"><span>Con ella empieza una previsión nueva</span>' + sw(f.abreCiclo, 'toggle-ciclo', 'aria-label="Con esta nómina empieza una previsión nueva"') + '</div></div>';
      }
      h += '<p class="hint" data-err>' + esc(pista()) + '</p>';
      if (f.deboId) h += '<p class="note">Al guardar, se quitará de tu lista «Debo». Si cancelas, se queda donde estaba.</p>';
      if (f.previsto && f.tipo === 'transferencia') h += '<p class="note">Viene de la previsión del mes' + (f.prevImporte !== '' ? ' (previsto ' + fmt(f.prevImporte) + ')' : '') + '.</p>';
      if (f.id) h += '<button class="btn block danger" data-act="borrar-mov">Borrar movimiento</button>';
      return h;
    }
    /** De una nómina ya guardada: {mes: ciclo que empieza o empezaría con ella, sin: ciclo que habría sin ella, puede: si cambiarlo afecta a la previsión actual}. */
    function cicloPropio() {
      var c = C.marcaCiclo(m), act = C.cicloActual(V, t).mes, abre = !!(c && c.abre), mes = abre ? c.mes : C.cicloDeNomina(m.fecha), sin = '';
      if (c && !abre) sin = c.mes;
      else V.movimientos.forEach(function (x) { var o = x.id !== m.id && C.marcaCiclo(x); if (o && o.mes > sin) sin = o.mes; });
      return { mes: mes, sin: sin || C.mesAnt(mes), puede: abre ? mes === act : mes > act };
    }
    function placeholderConcepto() {
      if (f.tipo === 'transferencia') return f.dir === 'st' ? 'Ahorro ' + C.nombreMes(C.mesDe(f.fecha || t)) : 'Traspaso a Santander';
      if (f.salda) return 'Bizum de ' + f.salda;
      return f.sub || f.cat || 'Ej.: Mercadona';
    }
    /** Céntimos enteros, para que las sumas no arrastren errores de coma flotante. */
    function cent(x) { return Math.round(C.num(x) * 100); }
    function centOtros() { return f.personas.reduce(function (a, p) { return a + cent(p.importe); }, 0); }
    /** Mi parte = la cantidad menos lo que te deben los demás (en céntimos exactos). */
    function centMia() { return cent(f.importe) - centOtros(); }
    function textoMia() { return f.importe === '' ? '—' : fmt(centMia() / 100); }
    /** Lo que te debía (sin contar este pago) y lo que sobra del pago, en céntimos. */
    function excesoPago() {
      if (f.tipo !== 'ingreso' || !f.salda) return { debia: 0, sobra: 0 };
      // Lo que debía en la fecha del pago: sin este pago ni las deudas o pagos posteriores.
      var fp = f.fecha || hoy();
      var sin = {
        deudas: (V.deudas || []).filter(function (d) { return (d.fecha || '') <= fp; }),
        movimientos: V.movimientos.filter(function (x) { return x.fecha <= fp && (!f.id || (x.id !== f.id && x.id !== f.id + '-extra')); })
      };
      var dp = C.deudas(sin).filter(function (x) { return C.clavePersona(x.persona) === C.clavePersona(f.salda); })[0];
      var debia = dp ? cent(dp.pendiente) : 0;
      return { debia: debia, sobra: Math.max(0, cent(f.importe) - debia) };
    }
    function pista() {
      if (f.tipo === 'transferencia' && f.dir === 'st') {
        var ma = C.mesAhorro({ previsto: f.previsto, concepto: (f.concepto || '').trim() || placeholderConcepto(), fecha: f.fecha || t });
        return 'Cuenta como ahorro de ' + C.nombreMes(ma) + (ma.slice(0, 4) !== (f.fecha || t).slice(0, 4) ? ' ' + ma.slice(0, 4) : '') +
          '. Para que cuente en otro mes, pon en el concepto «Ahorro» y el mes (p. ej. «Ahorro octubre»).';
      }
      if (f.tipo === 'ingreso' && f.salda && cent(f.importe)) {
        var ex = excesoPago();
        if (!ex.sobra) return '';
        return 'Te paga ' + fmt(ex.sobra / 100) + ' más de lo que te debía (' + fmt(ex.debia / 100) + '). ' +
          ((f.sobra || 'quedo') === 'quedo' ? 'Te lo quedas: se apunta como ingreso extra («Redondeo»).' : 'Queda a su favor: se descontará de lo próximo que te deba.');
      }
      if (f.tipo !== 'gasto' || !f.compartido || !cent(f.importe)) return '';
      var mia = centMia();
      if (mia < 0) return 'Lo que te deben supera la cantidad en ' + fmt(-mia / 100) + '.';
      return 'Te deben ' + fmt(centOtros() / 100) + ' en total.';
    }
    function actualizarPista() {
      var p = $('[data-err]', body); if (p) { p.textContent = pista(); p.className = centMia() < 0 && f.compartido ? 'hint bad' : 'hint'; }
      var m = $('[data-mia]', body); if (m) { m.textContent = textoMia(); m.classList.toggle('neg', f.compartido && centMia() < 0); }
    }

    var body = abrirHoja({
      titulo: f.id ? 'Editar' : 'Nuevo', guardar: 'Guardar', html: pintar(),
      onGuardar: guardar,
      onInput: function (e) {
        var el = e.target;
        if (el.dataset.prev !== undefined) {
          if (e.type !== 'change') return;
          f.previsto = el.value;
          f.prevImporte = m && m.previsto === f.previsto && m.prevImporte !== undefined ? m.prevImporte : ''; // vacío: compra parcial
          var lp = f.previsto && lineaPrev(f.previsto);
          if (lp && !f.cat && lp.cat) { f.cat = lp.cat; f.sub = lp.sub || ''; }
          repintar(body, pintar()); return;
        }
        if (el.dataset.f) {
          f[el.dataset.f] = el.value; actualizarPista();
          // Al terminar de escribir, muestra u oculta la elección de qué hacer con lo que sobra.
          if (e.type !== 'input' && f.tipo === 'ingreso' && f.salda && !!$('[data-set="sobra"]', body) !== excesoPago().sobra > 0) repintar(body, pintar());
        }
        else if (el.dataset.p !== undefined) { f.personas[+el.dataset.p][el.dataset.pk] = el.value; actualizarPista(); }
      },
      onClick: function (e) {
        var s = e.target.closest('[data-set]'), a = e.target.closest('[data-act]');
        if (s) {
          var k = s.dataset.set, v = s.dataset.v;
          if (k === 'tipo' && f.tipo !== v) { if (m && m.tipo !== 'gasto') { f.previsto = v === m.tipo ? m.previsto || '' : ''; f.prevImporte = f.previsto ? m.prevImporte : ''; } f.tipo = v; f.cat = ''; f.sub = ''; }
          else if (k === 'cat') { f.cat = v; f.sub = ''; }
          else if (k === 'sub') f.sub = f.sub === v ? '' : v;
          else if (k === 'salda') { f.salda = v; var d = C.deudas(V).filter(function (x) { return C.clavePersona(x.persona) === C.clavePersona(v); })[0]; if (d && !f.importe) f.importe = aInput(d.pendiente); }
          else f[k] = v;
          repintar(body, pintar()); return;
        }
        if (!a) return;
        var act = a.dataset.act;
        if (act === 'toggle-comp') { f.compartido = !f.compartido; if (f.compartido && !f.personas.length) f.personas.push({ nombre: '', importe: '' }); }
        else if (act === 'toggle-ciclo') { f.abreCiclo = !f.abreCiclo; f.cicloCambiado = true; }
        else if (act === 'toggle-salda') { if (f.salda || f.saldaOn) { f.salda = ''; f.saldaOn = false; } else f.saldaOn = true; }
        else if (act === 'toggle-pend') {
          f.pendOn = !f.pendOn;
          if (f.pendOn) { if (!f.devolPend) f.devolPend = aInput(C.r2(C.num(f.importe) - C.num(f.devuelto))); if (!f.fechaDevolPend) f.fechaDevolPend = hoy(); }
        }
        else if (act === 'calc') {
          var tg = a.dataset.t, esP = tg.charAt(0) === 'p', pi = esP ? +tg.slice(1) : -1;
          var titulo = tg === 'importe' ? 'Cantidad' : tg === 'miParte' ? 'Mi parte' : 'Debe ' + (f.personas[pi].nombre.trim() || 'esta persona');
          abrirCalc(titulo, esP ? f.personas[pi].importe : f[tg], function (total) {
            if (esP) f.personas[pi].importe = aInput(total); else f[tg] = aInput(total);
            repintar(body, pintar());
          });
          return;
        }
        else if (act === 'add-persona') f.personas.push({ nombre: '', importe: '' });
        else if (act === 'quitar-persona') f.personas.splice(+a.dataset.i, 1);
        else if (act === 'repartir') {
          // Entre tú y las personas, en céntimos exactos; si sobra algún céntimo, va a tu parte.
          var n = f.personas.length, total = cent(f.importe);
          if (n && total > 0) {
            var cada = Math.floor(total / (n + 1));
            f.personas.forEach(function (p) { p.importe = aInput(cada / 100); });
          }
        } else if (act === 'borrar-mov') { confirmarBorrado(f); return; }
        else return;
        repintar(body, pintar());
      }
    });

    function guardar() {
      var importe = C.r2(C.num(f.importe));
      if (!(importe > 0)) return error(body, 'Escribe la cantidad.');
      if (!f.fecha) return error(body, 'Elige la fecha.');
      if (f.tipo === 'ingreso' && f.saldaOn && !f.salda) return error(body, 'Elige quién te ha pagado.');
      if (f.tipo !== 'transferencia' && !f.salda && !f.cat) return error(body, 'Elige una categoría.');
      var m2 = {
        id: f.id || C.uid(), fecha: f.fecha, tipo: f.tipo, importe: importe, cuenta: SANT, destino: '',
        cat: f.cat, sub: f.sub, concepto: (f.concepto || '').trim() || placeholderConcepto().replace(/^Ej\.: .*/, ''),
        miParte: '', pagaDeuda: '', previsto: f.previsto || '', prevImporte: f.prevImporte, devuelto: '', fechaDevuelto: '',
        act: f.id && mov(f.id) ? +mov(f.id).act || 0 : Date.now() // al editar, conserva su sitio en la lista
      };
      if (f.tipo === 'gasto' && C.num(f.devuelto) > 0) {
        m2.devuelto = C.r2(C.num(f.devuelto)); m2.fechaDevuelto = f.fechaDevuelto || f.fecha;
        if (m2.devuelto > importe) return error(body, 'Lo devuelto no puede ser más que lo que pagaste.');
      }
      // Un ingreso no gasta previsión, y al cambiar un gasto a transferencia (o al revés) deja de valer la que tenía
      if (f.tipo === 'ingreso' || (f.tipo === 'transferencia' && !(m && m.tipo === 'transferencia'))) { m2.previsto = ''; m2.prevImporte = ''; }
      // La nómina recuerda qué ciclo de previsión empieza con ella (o en cuál se queda, si es nueva y aún no se ha decidido)
      var esNom = C.esNomina(m2), nominaNueva = esNom && !(m && C.esNomina(m));
      if (nominaNueva) m2.previsto = 'prev:sigue-' + C.cicloActual(V, t).mes;
      else if (esNom) m2.previsto = f.cicloCambiado ? (f.abreCiclo ? 'prev:ciclo-' + cicloPropio().mes : 'prev:sigue-' + cicloPropio().sin) : m.previsto || '';
      if (!m2.concepto) m2.concepto = f.sub || f.cat;
      if (f.tipo === 'gasto' && f.pendOn) {
        var pend = C.r2(C.num(f.devolPend));
        if (!(pend > 0)) return error(body, 'Escribe cuánto te tienen que devolver.');
        if (pend > C.r2(importe - C.num(m2.devuelto)) + 0.005) return error(body, 'No te pueden devolver más de lo que pagaste.');
        m2.devolPend = pend; m2.fechaDevolPend = f.fechaDevolPend || hoy();
      } else { m2.devolPend = ''; m2.fechaDevolPend = ''; }
      var ops = [];
      if (f.tipo === 'transferencia') {
        m2.cuenta = f.dir === 'st' ? SANT : TRADE; m2.destino = f.dir === 'st' ? TRADE : SANT; m2.cat = 'Ahorro'; m2.sub = 'Trade Republic';
      } else if (f.tipo === 'ingreso' && f.salda) { m2.cat = ''; m2.sub = ''; m2.pagaDeuda = f.salda.trim(); }
      // Pago mayor que la deuda (redondeo, propina…): o te lo quedas como ingreso extra, o queda a su favor.
      var extra = null;
      if (f.tipo === 'ingreso' && f.salda && (f.sobra || 'quedo') === 'quedo') {
        var ex = excesoPago();
        if (ex.sobra > 0) {
          if (ex.debia > 0) {
            m2.importe = ex.debia / 100;
            extra = { id: m2.id + '-extra', fecha: m2.fecha, tipo: 'ingreso', importe: ex.sobra / 100, cuenta: SANT, destino: '', cat: 'Otros ingresos', sub: 'Otros',
              concepto: 'Redondeo de ' + m2.pagaDeuda, miParte: '', pagaDeuda: '', previsto: '', prevImporte: '', devuelto: '', fechaDevuelto: '', act: m2.act };
          } else { m2.pagaDeuda = ''; m2.cat = 'Otros ingresos'; m2.sub = 'Otros'; if (!f.concepto.trim()) m2.concepto = 'De ' + f.salda.trim(); }
        }
      }
      var lista = [];
      if (f.tipo === 'gasto' && f.compartido) {
        var ps = f.personas.filter(function (p) { return p.nombre.trim() || C.num(p.importe); });
        if (!ps.length) return error(body, 'Añade quién te debe su parte.');
        for (var i = 0; i < ps.length; i++) {
          if (!ps[i].nombre.trim()) return error(body, 'Falta el nombre de una persona.');
          if (!(C.num(ps[i].importe) > 0)) return error(body, 'Falta lo que debe ' + ps[i].nombre.trim() + '.');
        }
        var mia = cent(importe) - ps.reduce(function (a, p) { return a + cent(p.importe); }, 0);
        if (mia < 0) return error(body, 'Lo que te deben no puede ser más que la cantidad (' + fmt(importe) + ').');
        m2.miParte = mia / 100;
        lista = ps.map(function (p) { return { id: C.uid(), movId: m2.id, fecha: m2.fecha, persona: p.nombre.trim(), importe: cent(p.importe) / 100, concepto: m2.concepto }; });
      }
      ops.push({ op: 'mov', mov: m2 });
      if (extra) ops.push({ op: 'mov', mov: extra });
      else if (f.id && mov(f.id + '-extra')) ops.push({ op: 'borrar', id: f.id + '-extra' });
      var teniaDeudas = f.id && (V.deudas || []).some(function (d) { return d.movId === f.id; });
      if (lista.length || teniaDeudas) ops.push({ op: 'deudas', movId: m2.id, lista: lista });
      if (f.deboId) ops.push({ op: 'borrarDebo', id: f.deboId }); // pagada una deuda de «Debo»: sale de la lista
      var nuevo = !f.id;
      cerrarHoja(true);
      commit(ops);
      toast(f.deboId ? 'Apuntado y quitado de «Debo»' : nuevo ? 'Apuntado' : 'Guardado');
      if (nominaNueva) setTimeout(function () {
        var cp = V && !hoja ? C.cicloPendiente(V, hoy()) : null;
        if (cp && cp.mov.id === m2.id) abrirCiclo(cp, preguntarAhorro); else preguntarAhorro();
      }, 400);
    }
  }

  // ---------- Empezar la previsión de un ciclo nuevo (al cobrar) ----------
  function preguntarAhorro() {
    if (!V || hoja) return;
    var ah = C.previsionCiclo(V, hoy()).filter(function (l) { return l.esAhorro && !l.hecho; }).pop();
    if (ah) abrirMarcar(ah, '¿Transfieres ya el ahorro a Trade Republic?');
  }
  /** cp: {mov: nómina, mes: ciclo que empieza}. `despues` se llama al cerrar, se acepte o no. */
  function abrirCiclo(cp, despues) {
    var t = hoy(), nom = clone(cp.mov); nom.previsto = 'prev:ciclo-' + cp.mes; nom.prevImporte = '';
    var op = { op: 'mov', mov: nom }, W = C.aplicarOps(clone(V), [op]);
    var nuevas = C.previsionCiclo(W, t).filter(function (l) { return !l.esAhorro && !l.hecho; }), claves = nuevas.map(function (l) { return l.clave; });
    var fuera = C.previsionCiclo(V, t).filter(function (l) { return !l.esAhorro && !l.hecho && l.origen === 'fijo' && claves.indexOf(l.clave) < 0; });
    var viejas = C.partidasSinPagar(W, cp.mes);
    var lista = function (ls) { return ls.map(function (l) { return '<div class="mline" style="padding:4px 0"><span>' + esc(l.concepto) + (l.fecha ? ' <small class="mut">' + fCorta(l.fecha) + '</small>' : '') + '</span><b class="amt">' + fmt(l.restante) + '</b></div>'; }).join(''); };
    abrirHoja({
      titulo: 'Previsión nueva', guardar: '',
      html: '<p>Has cobrado. ¿Pongo ya las previsiones hasta la próxima nómina?</p>' +
        (nuevas.length ? '<div class="card"><div class="pad" style="padding-top:10px">' + lista(nuevas) + '<div class="mline" style="padding:8px 0 0"><b>Total</b><b class="amt">' + fmt(nuevas.reduce(function (a, l) { return a + l.restante; }, 0)) + '</b></div></div></div>' : '') +
        (fuera.length ? '<div class="alert">⏰<div class="grow"><b class="k">Sin marcar de la anterior</b>: ' + fuera.map(function (l) { return esc(l.concepto) + ' (' + fmt(l.restante) + ')'; }).join(', ') + '. Dejarán de salir. Si ya los has pagado, pulsa «Ahora no» y márcalos antes.</div></div>' : '') +
        (viejas.length ? '<p class="note" style="margin:0">También quedan sin marcar: ' + viejas.map(function (p) { return esc(p.concepto); }).join(', ') + '. Después podrás pasarlas a la nueva o borrarlas.</p>' : '') +
        '<button class="btn primary block" data-act="si">Sí, empezar la previsión nueva</button><button class="btn block" data-act="no">Ahora no</button>' +
        '<p class="note" style="margin:0">Si lo dejas para luego, tendrás el botón en Santander, debajo de la previsión.</p>',
      onClick: function (e) {
        var b = e.target.closest('[data-act]'); if (!b) return;
        cerrarHoja(true);
        if (b.dataset.act === 'si') { commit([op]); toast('Previsión nueva lista'); }
      },
      alCerrar: despues ? function () { setTimeout(despues, 400); } : null
    });
  }

  // ---------- Calculadora para sumar varias cantidades ----------
  function abrirCalc(titulo, inicial, alUsar) {
    if (document.activeElement) document.activeElement.blur();
    var expr = inicial ? String(inicial).replace(/\./g, ',') : '';
    var ov = document.createElement('div');
    ov.className = 'calc-ov';
    ov.innerHTML = '<div class="calc" role="dialog" aria-modal="true" aria-label="Calculadora: ' + esc(titulo) + '">' +
      '<div class="calc-head"><b>' + esc(titulo) + '</b><button class="link" data-k="cerrar">Cancelar</button></div>' +
      '<div class="calc-expr" aria-live="polite"></div><div class="calc-total amt"></div><div class="calc-keys">' +
      ['7', '8', '9', '⌫', '4', '5', '6', '+', '1', '2', '3', '−', 'C', '0', ',', 'ok'].map(function (k) {
        return '<button data-k="' + k + '" class="' + (k === 'ok' ? 'ok' : /[+−⌫C]/.test(k) ? 'op' : '') + '">' + (k === 'ok' ? 'Usar' : k) + '</button>';
      }).join('') + '</div></div>';
    document.body.appendChild(ov);
    function total() {
      var t = 0, partes = expr.match(/[+−]?[^+−]+/g) || [];
      partes.forEach(function (p) { var neg = p.charAt(0) === '−'; var n = C.num(p.replace(/^[+−]/, '')); t += neg ? -n : n; });
      return C.r2(t);
    }
    function pintar() {
      $('.calc-expr', ov).textContent = expr ? expr.replace(/([+−])/g, ' $1 ') : 'Suma las cantidades con +';
      $('.calc-total', ov).textContent = fmt(total());
    }
    function cerrar() { ov.remove(); }
    ov.addEventListener('click', function (e) {
      if (e.target === ov) { cerrar(); return; }
      var b = e.target.closest('[data-k]'); if (!b) return;
      var k = b.dataset.k, ult = expr.slice(-1);
      if (k === 'cerrar') return cerrar();
      if (k === 'ok') { var t = total(); if (t < 0) return; cerrar(); alUsar(t); return; }
      if (k === 'C') expr = '';
      else if (k === '⌫') expr = expr.slice(0, -1);
      else if (k === '+' || k === '−') { if (!expr || /[+−,]/.test(ult)) { if (expr && /[+−]/.test(ult)) expr = expr.slice(0, -1) + k; } else expr += k; }
      else if (k === ',') { var trozo = expr.split(/[+−]/).pop(); if (trozo.indexOf(',') < 0) expr += (trozo ? '' : '0') + ','; }
      else { var tr = expr.split(/[+−]/).pop(), dec = tr.split(',')[1]; if (!(dec && dec.length >= 2)) expr += k; }
      pintar();
    });
    pintar();
  }

  function confirmarBorrado(f) {
    var mc = C.marcaCiclo(mov(f.id));
    abrirHoja({
      titulo: 'Borrar movimiento', html: '<p>Se borrará «' + esc(f.concepto || 'movimiento') + '» de ' + fmt(C.num(f.importe)) + (mc ? (mc.abre ? ' y la previsión volverá a la que había antes de esta nómina' : '') : f.previsto ? ' y ese dinero volverá a estar pendiente en la previsión' : '') + '.</p><button class="btn block danger" data-act="si">Borrar</button>',
      onClick: function (e) {
        if (!e.target.closest('[data-act="si"]')) return;
        var ops = [{ op: 'borrar', id: f.id }];
        if (mov(f.id + '-extra')) ops.push({ op: 'borrar', id: f.id + '-extra' }); // su «Redondeo» va con él
        cerrarHoja(true); commit(ops); toast('Borrado');
      }
    });
  }

  // ---------- Marcar / desmarcar partidas y fijos ----------
  function abrirMarcar(l, mensaje) {
    var s = { importe: aInput(l.restante || l.importe), fecha: hoy() }, parcial = !l.esAhorro;
    var html = (mensaje ? '<p class="note" style="margin:0">' + esc(mensaje) + '</p>' : '') +
      (l.pagos.length ? '<p class="note" style="margin:0">Llevas ' + fmt(l.gastado) + ' de ' + fmt(l.importe) + '. Quedan ' + fmt(l.restante) + '.</p>' : '') +
      '<div class="field"><div class="frow"><span class="k">Cantidad</span><input class="big amt" data-f="importe" inputmode="decimal" value="' + esc(s.importe) + '"></div>' +
      '<div class="frow"><span class="k">Fecha</span><input type="date" data-f="fecha" value="' + s.fecha + '"></div></div>' +
      '<p class="hint" data-err>' + (l.esAhorro ? 'Se apuntará como transferencia de Santander a Trade Republic.' : 'Se apuntará como gasto en ' + esc(l.cat || 'su categoría') + '. Corrige la cantidad si no coincide.') + '</p>' +
      '<button class="btn primary block" data-act="ok">Marcar como pagado</button>' +
      (parcial ? '<button class="btn block" data-act="parte">Es solo una parte: dejar el resto pendiente</button>' : '') +
      (l.pagos.length ? '<button class="btn block" data-act="cerrar">No voy a gastar más: cerrar partida</button>' : '');
    var body = abrirHoja({
      titulo: l.concepto, guardar: '', html: html,
      onInput: function (e) { if (e.target.dataset.f) s[e.target.dataset.f] = e.target.value; },
      onClick: function (e) {
        var b = e.target.closest('[data-act]'); if (!b) return;
        if (b.dataset.act === 'ok') ok(false);
        else if (b.dataset.act === 'parte') ok(true);
        else if (b.dataset.act === 'cerrar') { cerrarHoja(true); commit([opCerrarPartida(l.pagos, l.importe)]); toast('✓ ' + l.concepto); }
      }
    });
    function ok(esParte) {
      var imp = C.r2(C.num(s.importe));
      if (!(imp > 0)) return error(body, 'Escribe la cantidad.');
      if (!s.fecha) return error(body, 'Elige la fecha.');
      var m = {
        id: C.uid(), fecha: s.fecha, tipo: l.esAhorro ? 'transferencia' : 'gasto', importe: imp, cuenta: SANT, destino: l.esAhorro ? TRADE : '',
        cat: l.cat || '', sub: l.sub || '', concepto: l.concepto, miParte: '', pagaDeuda: '', previsto: l.clave, prevImporte: esParte ? '' : C.r2(l.importe), act: Date.now()
      };
      cerrarHoja(true);
      commit([{ op: 'mov', mov: m }]);
      var queda = C.r2(l.restante - imp);
      toast(esParte && queda > 0 ? 'Apuntado · quedan ' + fmt(queda) : '✓ ' + l.concepto);
    }
  }
  /** Ha llegado una devolución pendiente: rebaja el gasto original y la quita de la lista. */
  function abrirDevolRecibida(m) {
    var s = { importe: aInput(m.devolPend), fecha: hoy() };
    var body = abrirHoja({
      titulo: 'Devolución recibida', guardar: '',
      html: '<p class="note" style="margin:0">' + esc(m.concepto || m.cat) + ' · compra del ' + fCorta(m.fecha) + ' por ' + fmt(m.importe) + '</p>' +
        '<div class="field"><div class="frow"><span class="k">Te han devuelto</span><input class="big amt" data-f="importe" inputmode="decimal" value="' + esc(s.importe) + '"></div>' +
        '<div class="frow"><span class="k">Fecha</span><input type="date" data-f="fecha" value="' + s.fecha + '"></div></div>' +
        '<p class="hint" data-err>No se apunta como ingreso: se descuenta de la compra original. Corrige la cantidad si no coincide.</p>' +
        '<button class="btn primary block" data-act="ok">Marcar como devuelto</button>',
      onInput: function (e) { if (e.target.dataset.f) s[e.target.dataset.f] = e.target.value; },
      onClick: function (e) { if (e.target.closest('[data-act="ok"]')) ok(); }
    });
    function ok() {
      var imp = C.r2(C.num(s.importe)), resto = C.neto(m);
      if (!(imp > 0)) return error(body, 'Escribe la cantidad.');
      if (!s.fecha) return error(body, 'Elige la fecha.');
      if (imp > resto + 0.005) return error(body, 'De esa compra solo quedan ' + fmt(resto) + ' por devolver.');
      var m2 = clone(m);
      m2.devuelto = C.r2(C.devuelto(m) + imp); m2.fechaDevuelto = s.fecha; m2.devolPend = ''; m2.fechaDevolPend = '';
      cerrarHoja(true); commit([{ op: 'mov', mov: m2 }]);
      toast('↩️ «' + (m.concepto || m.cat) + '» ahora te cuesta ' + fmt(C.neto(m2)));
    }
  }
  /** Aviso si el Apps Script aún no sabe guardar las devoluciones pendientes. */
  function avisoServidor() {
    return modo() === 'online' && sync.version && sync.version < 4 ? '<p class="hint bad">Para que se guarde, actualiza el Apps Script (Code.gs y Core.gs) y publica una versión nueva.</p>' : '';
  }
  // ---------- Copia de seguridad ----------
  /** Todos los datos (con lo pendiente de sincronizar) en un JSON legible, para guardarlo o llevarlo a otra app. */
  function abrirExportar() {
    var n = (V.movimientos || []).length;
    abrirHoja({
      titulo: 'Copia de seguridad', guardar: '',
      html: '<p>Descarga un archivo <b>JSON</b> con todos tus datos: ' + n + ' movimientos, deudas, previsiones, gastos fijos, categorías, ahorro, «Debo» y la configuración.</p>' +
        '<p class="hint bad">⚠️ El archivo va <b>sin cifrar</b>. Guárdalo en un sitio seguro (por ejemplo, Archivos → iCloud Drive) y bórralo cuando no lo necesites.</p>' +
        '<p class="note" style="margin:0">No incluye la URL ni la clave secreta de tu hoja.</p>' +
        '<button class="btn primary block" data-act="descargar">Descargar copia</button>',
      onClick: function (e) { if (e.target.closest('[data-act="descargar"]')) { cerrarHoja(); exportar(); } }
    });
  }
  function exportar() {
    var datos = { app: 'Hucha', formato: 1, exportado: new Date().toISOString(), hoy: hoy(), datos: clone(V) };
    var nombre = 'hucha-' + hoy() + '.json', texto = JSON.stringify(datos, null, 2);
    var blob = new Blob([texto], { type: 'application/json' });
    // En el iPhone, la hoja de compartir permite «Guardar en Archivos»; si no, descarga normal.
    try {
      var file = new File([blob], nombre, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: nombre }).catch(function (e) { if (e && e.name !== 'AbortError') descargar(); });
        return;
      }
    } catch (e) {}
    descargar();
    function descargar() {
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      toast('💾 Copia descargada');
    }
  }

  function abrirDesmarcar(l) {
    var m = l.hecho, resto = C.r2(l.importe - l.gastado), varias = l.pagos.length > 1, reabrir = !l.esAhorro && resto > 0.004;
    abrirHoja({
      titulo: 'Desmarcar', html: (varias
        ? '<p>«' + esc(l.concepto) + '» tiene ' + l.pagos.length + ' compras. Toca una para corregirla o borrarla.</p>' + listaPagos(l.pagos)
        : '<p>«' + esc(l.concepto) + '»: ' + fmt(m.importe) + ' el ' + fCorta(m.fecha) + '.</p>') +
        (reabrir ? '<button class="btn block" data-act="reabrir">Mantener lo gastado y dejar ' + fmt(resto) + ' pendientes</button>' : '') +
        (varias ? '' : '<button class="btn block danger" data-act="si">Desmarcar y borrar el movimiento</button>'),
      onClick: function (e) {
        var b = e.target.closest('[data-act]'); if (!b) return;
        if (b.dataset.act === 'si') { cerrarHoja(true); commit([{ op: 'borrar', id: m.id }]); }
        else if (b.dataset.act === 'reabrir') {
          cerrarHoja(true);
          commit(l.pagos.filter(C.cierraPartida).map(function (x) { var q = clone(x); q.prevImporte = ''; return { op: 'mov', mov: q }; }));
          toast('Quedan ' + fmt(resto));
        } else if (b.dataset.act === 'editar') abrirMovimiento(mov(b.dataset.id));
      }
    });
  }
  function listaPagos(pagos) { return '<div class="card">' + pagos.map(filaMov).join('') + '</div>'; }

  // ---------- Partida de previsión ----------
  function opcionesCat(tipo, sel, vacio) {
    return (vacio ? '<option value="">' + vacio + '</option>' : '') + cats(tipo).map(function (c) { return '<option value="' + esc(c.cat) + '"' + (c.cat === sel ? ' selected' : '') + '>' + esc((c.icono ? c.icono + ' ' : '') + c.cat) + '</option>'; }).join('');
  }
  function opcionesSub(cat, sel) {
    return '<option value="">—</option>' + subs(cat).map(function (s) { return '<option' + (s === sel ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('');
  }
  function abrirPartida(p) {
    var s = p ? clone(p) : { id: '', mes: C.cicloActual(V, hoy()).mes, concepto: '', importe: '', cat: '', sub: '' };
    s.importe = aInput(s.importe);
    var ep = p ? estadoPrev(p) : null;
    // Al editar se puede cambiar de previsión; las nuevas van siempre a la actual.
    var cic = C.cicloActual(V, hoy()).mes, destinos = [[cic, 'Esta previsión'], [C.mesSig(cic), 'La siguiente']];
    if (p && p.mes < cic) destinos.unshift([p.mes, 'Anterior (' + MESES[+p.mes.slice(5) - 1] + ')']);
    else if (p && p.mes > C.mesSig(cic)) destinos.push([p.mes, nombreMes(p.mes)]);
    function pintar() {
      return (p ? '<div class="seg" role="group" aria-label="Previsión a la que pertenece">' + destinos.map(function (d) {
          return '<button class="' + (s.mes === d[0] ? 'on' : '') + '" data-mes="' + d[0] + '" aria-pressed="' + (s.mes === d[0]) + '">' + d[1] + '</button>';
        }).join('') + '</div>' : '') +
        '<div class="field"><div class="frow"><span class="k">Concepto</span><input data-f="concepto" value="' + esc(s.concepto) + '" placeholder="Ej.: Cena cumpleaños" maxlength="80"></div>' +
        '<div class="frow"><span class="k">Importe previsto</span><input class="big amt" data-f="importe" inputmode="decimal" placeholder="0,00 €" value="' + esc(s.importe) + '"></div>' +
        '<div class="frow"><span class="k">Categoría</span><select data-f="cat">' + opcionesCat('gasto', s.cat, 'Elegir…') + '</select></div>' +
        (s.cat && subs(s.cat).length ? '<div class="frow"><span class="k">Subcategoría</span><select data-f="sub">' + opcionesSub(s.cat, s.sub) + '</select></div>' : '') + '</div>' +
        '<p class="hint" data-err>Cuando ocurra, marca el interruptor y corrige el importe real. Si lo gastas poco a poco, apunta cada compra con ＋ y elige esta partida en «Previsión».</p>' +
        (ep && ep.pagos.length ? '<h3 class="label" style="margin:0 6px">Llevas ' + fmt(ep.gastado) + (ep.hecho ? '' : ' · quedan ' + fmt(ep.restante)) + '</h3>' + listaPagos(ep.pagos) : '') +
        (s.id ? '<button class="btn block danger" data-act="borrar">Borrar partida</button>' : '');
    }
    var body = abrirHoja({
      titulo: s.id ? 'Partida' : 'Nueva partida', guardar: 'Guardar', html: pintar(),
      onInput: function (e) {
        var k = e.target.dataset.f; if (!k) return;
        s[k] = e.target.value;
        if (k === 'cat' && e.type === 'change') { s.sub = ''; repintar(body, pintar()); }
      },
      onClick: function (e) {
        var bm = e.target.closest('[data-mes]');
        if (bm) { s.mes = bm.dataset.mes; repintar(body, pintar()); return; }
        var be = e.target.closest('[data-act="editar"]');
        if (be) { abrirMovimiento(mov(be.dataset.id)); return; }
        if (e.target.closest('[data-act="borrar"]')) { cerrarHoja(true); commit(opsBorrarPartida(p)); toast('Partida borrada'); }
      },
      onGuardar: function () {
        var imp = C.r2(C.num(s.importe));
        if (!s.concepto.trim()) return error(body, 'Escribe el concepto.');
        if (!(imp > 0)) return error(body, 'Escribe el importe previsto.');
        cerrarHoja(true);
        commit([{ op: 'prev', prev: { id: s.id || C.uid(), mes: s.mes, concepto: s.concepto.trim(), importe: imp, cat: s.cat, sub: s.sub } }]);
        toast(p && p.mes !== s.mes ? 'Movida a ' + (s.mes === cic ? 'esta previsión' : s.mes === C.mesSig(cic) ? 'la siguiente' : C.nombreMes(s.mes)) : 'Partida guardada');
      }
    });
  }

  // ---------- Ahorro: objetivo e intereses ----------
  function abrirObjetivo(mes) {
    var a = C.ahorroMes(V, mes, hoy()), s = { v: aInput(a.objetivo) };
    var body = abrirHoja({
      titulo: 'Objetivo de ' + C.nombreMes(mes), html:
        '<div class="field"><div class="frow"><span class="k">Objetivo</span><input class="big amt" data-f="v" inputmode="decimal" value="' + esc(s.v) + '"></div></div>' +
        '<p class="hint" data-err>Lo que quieres meter en Trade Republic ese mes.</p>' +
        '<button class="btn primary block" data-act="solo">Solo para ' + C.nombreMes(mes) + '</button>' +
        (C.esMesExtra(mes) ? '<p class="note" style="margin:0">Junio y diciembre llevan su propio objetivo, por la paga extra.</p>'
          : '<button class="btn block" data-act="siempre">Para ' + C.nombreMes(mes) + ' y los meses siguientes</button><p class="note" style="margin:0">Junio y diciembre no cambian: llevan su propio objetivo, por la paga extra.</p>'),
      onInput: function (e) { if (e.target.dataset.f) s.v = e.target.value; },
      onClick: function (e) {
        var b = e.target.closest('[data-act]'); if (!b) return;
        var v = C.r2(C.num(s.v));
        if (!(v >= 0)) return error(body, 'Escribe un importe.');
        var ops = [];
        if (b.dataset.act === 'solo') ops.push({ op: 'ahorro', mes: mes, objetivo: v });
        else {
          // Los meses anteriores conservan el objetivo que tenían.
          var viejo = C.num(C.cfg(V, 'objetivoAhorro', 0));
          C.rangoMeses(C.mesInicio(V, hoy()), C.mesAnt(mes)).forEach(function (m) {
            var fila = C.filaAhorro(V, m);
            if (!C.esMesExtra(m) && (!fila || fila.objetivo === '' || fila.objetivo == null)) ops.push({ op: 'ahorro', mes: m, objetivo: viejo });
          });
          ops.push({ op: 'config', clave: 'objetivoAhorro', valor: v });
          ops.push({ op: 'ahorro', mes: mes, objetivo: '' });
          (V.ahorro || []).forEach(function (f) { if (f.mes > mes && !C.esMesExtra(f.mes) && f.objetivo !== '' && f.objetivo != null) ops.push({ op: 'ahorro', mes: f.mes, objetivo: '' }); });
        }
        cerrarHoja(true); commit(ops); toast('Objetivo guardado');
      }
    });
  }
  function abrirIntereses(mes) {
    var a = C.ahorroMes(V, mes, hoy()), s = { v: aInput(a.interesesOk ? a.intereses : (a.interesEstimado || 0)) };
    var body = abrirHoja({
      titulo: 'Intereses de ' + C.nombreMes(mes), guardar: 'Guardar', html:
        '<div class="field"><div class="frow"><span class="k">Recibido (neto)</span><input class="big amt" data-f="v" inputmode="decimal" value="' + esc(s.v) + '"></div></div>' +
        '<p class="hint" data-err>Estimado: ' + fmt(a.interesEstimado || 0) + ' netos. Se pagan el 1 de ' + C.nombreMes(C.mesSig(mes)) + '. Si no coincide, escribe lo que ha llegado.</p>',
      onInput: function (e) { if (e.target.dataset.f) s.v = e.target.value; },
      onGuardar: function () {
        var v = C.r2(C.num(s.v));
        if (!(v >= 0)) return error(body, 'Escribe el importe.');
        cerrarHoja(true); commit([{ op: 'ahorro', mes: mes, intereses: v, interesesOk: true }]); toast('Intereses confirmados');
      }
    });
  }

  // ---------- Deudas ----------
  function abrirPersona(nombre) {
    var d = C.deudas(V).filter(function (x) { return C.clavePersona(x.persona) === C.clavePersona(nombre); })[0];
    if (!d) return;
    // Deudas ya saldadas de esta persona, para poder revisarlas (y corregir un céntimo arrastrado).
    var abiertas = d.items.map(function (it) { return it.deuda.id; });
    var saldadas = (V.deudas || []).filter(function (x) { return C.clavePersona(x.persona) === C.clavePersona(nombre) && abiertas.indexOf(x.id) < 0; })
      .sort(function (a, b) { return a.fecha < b.fecha ? 1 : -1; });
    var arrastre = d.items.length && d.items[0].pagado > 0;
    abrirHoja({
      titulo: d.persona, html:
        '<div class="debts"><span>Te debe</span><b class="amt" style="font-size:20px">' + fmt(d.pendiente) + '</b></div>' +
        '<div class="card">' + d.items.map(function (it) {
          return '<div class="item"><div class="emo">' + icono((mov(it.deuda.movId) || {}).cat) + '</div><div class="grow"><div class="t">' + esc(it.deuda.concepto || 'Gasto compartido') + '</div><small>' + fCorta(it.deuda.fecha) + ' · ' + fmt(it.deuda.importe) + (it.pagado > 0 ? ' · pagado ' + fmt(it.pagado) : '') + '</small></div><span class="amt neg">' + fmt(it.restante) + '</span></div>';
        }).join('') + '</div>' +
        (d.pagado > 0 ? '<p class="hint">Te ha pagado ' + fmt(d.pagado) + ' hasta ahora. Los pagos se descuentan de la deuda más antigua' +
          (arrastre ? '; si uno fue mayor que la deuda, lo que sobró se ha descontado de la siguiente (por eso una aparece como «pagado»).' : '.') + '</p>' : '') +
        (saldadas.length ? '<details class="done-list"><summary>Ya saldadas (' + saldadas.length + ')</summary><div class="card">' + saldadas.map(function (x) {
          return '<div class="item tap" data-mov="' + esc(x.movId) + '"><div class="emo">' + icono((mov(x.movId) || {}).cat) + '</div><div class="grow"><div class="t">' + esc(x.concepto || 'Gasto compartido') + '</div><small>' + fCorta(x.fecha) + '</small></div><span class="amt">' + fmt(x.importe) + '</span><span class="chev">›</span></div>';
        }).join('') + '</div></details>' : '') +
        '<button class="btn primary block" data-act="pago">Registrar un pago (Bizum)</button>',
      onClick: function (e) {
        var g = e.target.closest('[data-mov]');
        if (g) { var gm = mov(g.dataset.mov); if (gm) { cerrarHoja(); abrirMovimiento(gm); } return; }
        if (!e.target.closest('[data-act="pago"]')) return;
        cerrarHoja();
        abrirMovimiento(null, { tipo: 'ingreso', salda: d.persona, importe: aInput(d.pendiente) });
      }
    });
  }
  function abrirDebo(d) {
    var s = d ? clone(d) : { id: '', persona: '', concepto: '', importe: '', fecha: hoy() };
    s.importe = aInput(s.importe);
    var body = abrirHoja({
      titulo: s.id ? 'Recordatorio' : 'Nuevo recordatorio', guardar: 'Guardar', html:
        '<div class="field"><div class="frow"><span class="k">A quién</span><input data-f="persona" value="' + esc(s.persona) + '" placeholder="Nombre" maxlength="40" autocapitalize="words"></div>' +
        '<div class="frow"><span class="k">Por qué</span><input data-f="concepto" value="' + esc(s.concepto) + '" placeholder="Ej.: Regalo de Paula" maxlength="120"></div>' +
        '<div class="frow"><span class="k">Cantidad</span><input class="amt" data-f="importe" inputmode="decimal" placeholder="Opcional" value="' + esc(s.importe) + '"></div></div>' +
        '<p class="hint" data-err>Solo es un recordatorio: no cambia tu saldo. Cuando pagues, activa su interruptor y se abrirá el gasto ya relleno para que lo revises y lo guardes.</p>' +
        (s.id ? '<button class="btn block danger" data-act="borrar">Quitar de la lista</button>' : ''),
      onInput: function (e) { if (e.target.dataset.f) s[e.target.dataset.f] = e.target.value; },
      onClick: function (e) { if (e.target.closest('[data-act="borrar"]')) { cerrarHoja(true); commit([{ op: 'borrarDebo', id: s.id }]); } },
      onGuardar: function () {
        if (!s.persona.trim()) return error(body, 'Escribe a quién se lo debes.');
        cerrarHoja(true);
        commit([{ op: 'debo', debo: { id: s.id || C.uid(), persona: s.persona.trim(), concepto: s.concepto.trim(), importe: s.importe === '' ? '' : C.r2(C.num(s.importe)), fecha: s.fecha } }]);
      }
    });
  }

  // ---------- Gastos fijos ----------
  function abrirFijo(fj) {
    var s = fj ? clone(fj) : { id: '', concepto: '', tipo: 'gasto', importe: '', cat: '', sub: '', frecuencia: 'mensual', dia: '', cada: '', desde: '', activo: true, orden: '', icono: '' };
    s.icono = s.icono || '';
    s.importe = aInput(s.importe); s.dia = s.dia === '' ? '' : String(s.dia); s.cada = s.cada === '' ? '' : String(s.cada);
    function pintar() {
      var h = '<div class="seg"><button class="' + (s.tipo === 'gasto' ? 'on' : '') + '" data-set="tipo" data-v="gasto">Gasto</button><button class="' + (s.tipo === 'ahorro' ? 'on' : '') + '" data-set="tipo" data-v="ahorro">Ahorro a Trade Republic</button></div>' +
        '<div class="field"><div class="frow"><span class="k">Emoji</span><input data-f="icono" value="' + esc(s.icono) + '" placeholder="' + esc(s.tipo === 'ahorro' ? '🐷' : (s.cat ? icono(s.cat) : '😀')) + ' (el de la categoría)" maxlength="16" aria-label="Emoji del gasto fijo"></div>' +
        '<div class="frow"><span class="k">Concepto</span><input data-f="concepto" value="' + esc(s.concepto) + '" placeholder="Ej.: Seguro médico" maxlength="80"></div>';
      if (s.tipo === 'gasto') {
        h += '<div class="frow"><span class="k">Importe</span><input class="big amt" data-f="importe" inputmode="decimal" placeholder="0,00 €" value="' + esc(s.importe) + '"></div>' +
          '<div class="frow"><span class="k">Categoría</span><select data-f="cat">' + opcionesCat('gasto', s.cat, 'Elegir…') + '</select></div>' +
          (s.cat && subs(s.cat).length ? '<div class="frow"><span class="k">Subcategoría</span><select data-f="sub">' + opcionesSub(s.cat, s.sub) + '</select></div>' : '');
      }
      h += '</div>';
      if (s.tipo === 'ahorro') h += '<p class="hint">El importe es el objetivo de cada mes (' + fmt(C.objetivoMes(V, C.mesDe(hoy()))) + ' este mes). Se cambia en Ahorro, tocando la cifra del mes. Aparece en la previsión cuando apuntas la nómina.</p>';
      h += '<div class="seg">' + [['mensual', 'Día del mes'], ['dias', 'Cada X días'], ['sin', 'Sin día fijo']].map(function (o) {
        return '<button class="' + (s.frecuencia === o[0] ? 'on' : '') + '" data-set="frecuencia" data-v="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div><div class="field">';
      if (s.frecuencia === 'mensual') h += '<div class="frow"><span class="k">Día</span><input data-f="dia" inputmode="numeric" placeholder="1–31" value="' + esc(s.dia) + '"></div>';
      if (s.frecuencia === 'dias') h += '<div class="frow"><span class="k">Cada (días)</span><input data-f="cada" inputmode="numeric" placeholder="28" value="' + esc(s.cada) + '"></div>' +
        '<div class="frow"><span class="k">Último pago</span><input type="date" data-f="desde" value="' + esc(s.desde) + '"></div>';
      h += '<div class="frow"><span>Activo</span>' + sw(s.activo !== false, 'toggle-activo') + '</div></div>' +
        (modo() === 'online' && sync.version && sync.version < 2 ? '<p class="hint bad">Para que el emoji se guarde, actualiza el Apps Script (Code.gs y Core.gs) y publica una versión nueva.</p>' : '') +
        '<p class="hint" data-err>' + (s.frecuencia === 'sin' ? 'Aparecerá en cada previsión, de nómina a nómina, sin aviso de retraso.' : 'Si pasan 2 días del día previsto sin marcarlo, verás un aviso.') + ' Desactívalo para pausarlo.</p>' +
        (s.id ? '<button class="btn block danger" data-act="borrar">Borrar gasto fijo</button>' : '');
      return h;
    }
    var body = abrirHoja({
      titulo: s.id ? 'Gasto fijo' : 'Nuevo gasto fijo', guardar: 'Guardar', html: pintar(),
      onInput: function (e) {
        var k = e.target.dataset.f; if (!k) return;
        s[k] = e.target.value;
        if (k === 'cat' && e.type === 'change') { s.sub = ''; repintar(body, pintar()); }
      },
      onClick: function (e) {
        var st = e.target.closest('[data-set]'), a = e.target.closest('[data-act]');
        if (st) { s[st.dataset.set] = st.dataset.v; if (st.dataset.set === 'tipo' && s.tipo === 'ahorro' && !s.concepto) s.concepto = 'Ahorro'; repintar(body, pintar()); return; }
        if (!a) return;
        if (a.dataset.act === 'toggle-activo') { s.activo = s.activo === false; repintar(body, pintar()); }
        else if (a.dataset.act === 'borrar') { cerrarHoja(true); commit([{ op: 'borrarFijo', id: s.id }]); toast('Gasto fijo borrado'); }
      },
      onGuardar: function () {
        if (!s.concepto.trim()) return error(body, 'Escribe el concepto.');
        var f = { id: s.id || C.uid(), concepto: s.concepto.trim(), tipo: s.tipo, importe: '', cat: '', sub: '', frecuencia: s.frecuencia, dia: '', cada: '', desde: '', activo: s.activo !== false, orden: s.orden, icono: (s.icono || '').trim() };
        if (s.tipo === 'gasto') {
          f.importe = C.r2(C.num(s.importe));
          if (!(f.importe > 0)) return error(body, 'Escribe el importe.');
          if (!s.cat) return error(body, 'Elige una categoría.');
          f.cat = s.cat; f.sub = s.sub;
        } else { f.cat = 'Ahorro'; f.sub = 'Trade Republic'; }
        if (s.frecuencia === 'mensual') { f.dia = +s.dia; if (!(f.dia >= 1 && f.dia <= 31 && f.dia % 1 === 0)) return error(body, 'El día tiene que estar entre 1 y 31.'); }
        if (s.frecuencia === 'dias') {
          f.cada = +s.cada; f.desde = s.desde;
          if (!(f.cada >= 1 && f.cada <= 366 && f.cada % 1 === 0)) return error(body, 'Indica cada cuántos días.');
          if (!f.desde) return error(body, 'Indica la fecha del último pago.');
        }
        if (f.orden === '' || f.orden == null) f.orden = (V.fijos || []).reduce(function (a, x) { return Math.max(a, +x.orden || 0); }, 0) + 1;
        cerrarHoja(true); commit([{ op: 'fijo', fijo: f }]); toast('Gasto fijo guardado');
      }
    });
  }

  // ---------- Categorías ----------
  function abrirCategoria(nombre, tipoNuevo) {
    var base = nombre ? (V.categorias || []).filter(function (c) { return c.cat === nombre && !c.sub; })[0] : null;
    var s = { cat: nombre || '', icono: base ? base.icono : '', tipo: base ? base.tipo : (tipoNuevo || 'gasto'), subs: nombre ? subs(nombre).join('\n') : '' };
    var body = abrirHoja({
      titulo: nombre ? 'Categoría' : 'Nueva categoría', guardar: 'Guardar', html:
        '<div class="field"><div class="frow"><span class="k">Emoji</span><input data-f="icono" value="' + esc(s.icono) + '" placeholder="🛒" maxlength="8"></div>' +
        '<div class="frow"><span class="k">Nombre</span><input data-f="cat" value="' + esc(s.cat) + '" maxlength="60"></div></div>' +
        '<label class="hint" for="c-subs">Subcategorías (una por línea)</label><textarea class="input" id="c-subs" data-f="subs" rows="6">' + esc(s.subs) + '</textarea>' +
        '<p class="hint" data-err>' + (nombre ? 'Si cambias el nombre, los movimientos ya apuntados conservan el antiguo.' : '') + '</p>' +
        (nombre ? '<button class="btn block danger" data-act="borrar">Borrar categoría</button>' : ''),
      onInput: function (e) { if (e.target.dataset.f) s[e.target.dataset.f] = e.target.value; },
      onClick: function (e) {
        if (!e.target.closest('[data-act="borrar"]')) return;
        cerrarHoja(true);
        commit([{ op: 'cats', lista: (V.categorias || []).filter(function (c) { return c.cat !== nombre; }) }]);
        toast('Categoría borrada');
      },
      onGuardar: function () {
        var cat = s.cat.trim();
        if (!cat) return error(body, 'Escribe el nombre.');
        if (cat !== nombre && (V.categorias || []).some(function (c) { return c.cat === cat; })) return error(body, 'Ya existe una categoría con ese nombre.');
        var lista = (V.categorias || []).filter(function (c) { return c.cat !== nombre; });
        var nuevas = [{ cat: cat, sub: '', tipo: s.tipo, icono: s.icono.trim() }];
        s.subs.split(/\n|,/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (sb) {
          if (!nuevas.some(function (n) { return n.sub === sb; })) nuevas.push({ cat: cat, sub: sb, tipo: s.tipo, icono: '' });
        });
        // Se mantiene en su sitio si ya existía
        var pos = (V.categorias || []).map(function (c) { return c.cat; }).indexOf(nombre);
        if (nombre && pos >= 0) { var antes = (V.categorias || []).slice(0, pos).filter(function (c) { return c.cat !== nombre; }).length; lista.splice.apply(lista, [antes, 0].concat(nuevas)); }
        else lista = lista.concat(nuevas);
        cerrarHoja(true); commit([{ op: 'cats', lista: lista }]); toast('Categoría guardada');
      }
    });
  }

  // ---------- Meses anteriores ----------
  function abrirMes(mes) {
    var t = hoy(), r = C.resumenMes(V, mes), ls = C.prevision(V, mes, t), prev = 0, real = 0;
    ls.forEach(function (l) { prev += l.importe; real += l.gastado; });
    var a = C.ahorroMes(V, mes, t);
    abrirHoja({
      titulo: nombreMes(mes, true), html:
        '<div class="card"><div class="tiles" style="padding-top:12px">' +
        '<div class="tile"><div class="k">Ingresos</div><div class="v amt pos">' + fmt(r.ingresos) + '</div></div>' +
        '<div class="tile"><div class="k">Gastos (tu parte)</div><div class="v amt neg">' + fmt(r.gastos) + '</div></div>' +
        '<div class="tile"><div class="k">Ahorro</div><div class="v amt">' + fmt(r.ahorro) + '</div></div>' +
        '<div class="tile"><div class="k">Ahorro cumplido</div><div class="v">' + (a.estado === 'si' ? '✓ Sí' : a.estado === 'no' ? '✗ No' : 'Pendiente') + '</div></div></div></div>' +
        '<div class="card"><h3>Previsto frente a real</h3><table class="data">' + ls.map(function (l) {
          return '<tr' + (l.origen === 'prev' ? ' data-act="partida" data-id="' + esc(l.ref.id) + '" style="cursor:pointer"' : '') + '><td>' + esc(l.concepto) + (l.origen === 'prev' ? ' <span class="chev">›</span>' : '') + '<br><span class="small mut">previsto ' + fmt(l.importe) + '</span></td><td class="amt">' + (l.pagos.length ? fmt(l.gastado) : '<span class="mut">sin marcar</span>') + '</td></tr>';
        }).join('') +
        '<tr><td><b>Total</b><br><span class="small mut">previsto ' + fmt(prev) + '</span></td><td class="amt"><b>' + fmt(real) + '</b></td></tr>' +
        '<tr><td>Gastos fuera de la previsión</td><td class="amt">' + fmt(r.fueraPrevision) + '</td></tr></table><div style="height:6px"></div></div>' +
        '<div class="card"><h3>Gasto por categoría</h3>' + hbars(r.porCategoria, [mes]) + '</div>',
      onClick: function (e) {
        var b = e.target.closest('[data-act="partida"]'), p = b && V.previsiones.filter(function (x) { return x.id === b.dataset.id; })[0];
        if (p) abrirPartida(p);
      }
    });
  }

  // ---------------------------------------------------------------- caja fuerte (cifrado local)
  function vistaBloqueo() {
    var pk = caja.metodo.indexOf('passkey') === 0;
    return '<div class="view welcome"><img class="logo" src="icons/icon-192.png" alt=""><h1>Hucha</h1><p class="lead">🔒 Bloqueada</p>' +
      (pk ? '<button class="btn primary block" data-act="desbloquear">🙂 Desbloquear con Face ID</button>'
        : '<div class="field"><div class="frow"><span class="k">Contraseña</span><input id="l-pass" type="password" autocomplete="current-password" enterkeyhint="go"></div></div><button class="btn primary block" data-act="desbloquear">Desbloquear</button>') +
      '<p class="err" id="l-err"></p>' +
      '<button class="link" data-act="reconectar">¿No puedes entrar? Reconectar desde cero</button></div>';
  }

  var abriendo = false;
  function desbloquear(silencioso) {
    if (abriendo || !caja) return;
    abriendo = true;
    var campo = $('#l-pass'), pass = campo ? campo.value : null;
    HuchaVault.abrir(caja, pass, function () { return DB.get('llaveLocal'); }).then(function (k) {
      return HuchaVault.descifrar(k, caja).then(function (d) {
        llave = k; sesion = { url: d.url, clave: d.clave }; snapshot = d.snapshot; queue = d.queue || []; sync.ultimo = d.ultimoSync || 0;
        recompute(); render(); hacerSync();
      });
    }).catch(function (e) {
      var err = $('#l-err');
      if (err && silencioso !== true) err.textContent = e.message === 'CLAVE_INCORRECTA' ? 'Contraseña incorrecta.' : e.message === 'SIN_LLAVE' ? 'No se encuentra la llave en este móvil. Pulsa «Reconectar desde cero».' : (e.name === 'NotAllowedError' ? 'Cancelado. Vuelve a intentarlo.' : 'No se pudo desbloquear: ' + e.message);
    }).then(function () { abriendo = false; });
  }

  function bloquear() {
    if (!caja || !llave) return;
    if (hoja) { hoja.remove(); hoja = null; document.body.style.overflow = ''; }
    llave = null; snapshot = null; queue = []; V = null; sesion = { url: '', clave: '' }; seguridad = null;
    render();
  }

  function abrirProteccion(obligatorio) {
    var pk = HuchaVault.soportaPasskey(), pendiente = null;
    var html = '<p>Lo que Hucha guarda en este móvil se cifrará (AES-256) y solo se abrirá contigo.</p>' +
      (pk ? '<button class="btn primary block" data-x="pk">🙂 Usar Face ID</button><p class="hint">Recomendado. Se crea una passkey «Hucha» en tu llavero de iCloud.</p>' : '') +
      '<div class="field"><div class="frow"><span class="k">' + (pk ? 'O una contraseña' : 'Contraseña') + '</span><input type="password" id="p-1" autocomplete="new-password" placeholder="Mínimo 8 caracteres"></div>' +
      '<div class="frow"><span class="k">Repítela</span><input type="password" id="p-2" autocomplete="new-password"></div></div>' +
      '<button class="btn block" data-x="pw">Usar contraseña</button>' +
      '<p class="hint bad" id="p-err"></p>';
    abrirHoja({
      titulo: 'Protege tus datos', fija: obligatorio, html: html,
      onClick: function (e) {
        var x = e.target.closest('[data-x]'); if (!x) return;
        var err = $('#p-err'), p;
        if (x.dataset.x === 'pk') p = HuchaVault.configurarPasskey();
        else if (x.dataset.x === 'pk2') p = HuchaVault.completarPasskey(pendiente.credId, pendiente.salt);
        else {
          var a = $('#p-1').value, b = $('#p-2').value;
          if (a.length < 8) { err.textContent = 'Mínimo 8 caracteres.'; return; }
          if (a !== b) { err.textContent = 'Las contraseñas no coinciden.'; return; }
          p = HuchaVault.configurarPassword(a);
        }
        x.disabled = true; err.textContent = '';
        p.then(function (r) {
          if (r.pendiente) {
            // Passkey creada; Safari exige un segundo toque para obtener la llave.
            pendiente = r;
            x.outerHTML = '<button class="btn primary block" data-x="pk2">Último paso: confirmar con Face ID</button>';
            return;
          }
          caja = r.meta; llave = r.clave;
          DB.set('llaveLocal', r.llaveLocal || null);
          persist();
          cerrarHoja(); toast('🔒 Datos protegidos');
        }).catch(function (e2) {
          x.disabled = false;
          err.textContent = e2.message === 'NO_PRF'
            ? 'Este móvil no permite cifrar con Face ID (necesita iOS 18 o posterior y Contraseñas de iCloud). De momento, usa una contraseña.'
            : (e2.name === 'NotAllowedError' ? 'Cancelado o no permitido. Vuelve a pulsar.' : 'Error: ' + (e2.name || '') + ' ' + e2.message);
        });
      }
    });
  }

  function borrarTodo() {
    ['demo'].forEach(LS.del);
    snapshot = null; queue = []; V = null; llave = null; caja = null; seguridad = null; sesion = { url: '', clave: '' };
    DB.set('vault', null); DB.set('llaveLocal', null); DB.set('demo.snapshot', null); DB.set('demo.queue', []);
    if (hoja) { hoja.remove(); hoja = null; document.body.style.overflow = ''; }
    ui.tab = 'santander'; ui.sub = null;
    render();
  }

  function confirmar(titulo, texto, boton, accion) {
    abrirHoja({
      titulo: titulo, html: '<p>' + texto + '</p><button class="btn block danger" data-act="si">' + boton + '</button>',
      onClick: function (e) { if (e.target.closest('[data-act="si"]')) { cerrarHoja(); accion(); } }
    });
  }

  // ---------------------------------------------------------------- eventos
  function irA(tab) { ui.tab = tab; ui.sub = null; ui.limite = 200; render(); window.scrollTo(0, 0); }

  document.addEventListener('click', function (e) {
    if (hoja && hoja.contains(e.target)) return;
    var tab = e.target.closest('.tab');
    if (tab) { if (tab.dataset.tab === 'nuevo') abrirMovimiento(null); else irA(tab.dataset.tab); return; }
    var y = e.target.closest('.year > summary');
    if (y) { var d = y.parentNode; setTimeout(function () { LS.set('anio.' + d.dataset.anio, d.open); }, 0); return; }
    var a = e.target.closest('[data-act]');
    if (!a) return;
    var act = a.dataset.act, id = a.dataset.id;
    if (act === 'sync') { if (modo() === 'online') hacerSync(); else toast('Modo de ejemplo: no se sincroniza'); }
    else if (act === 'conectar') conectar($('#w-url').value, $('#w-clave').value);
    else if (act === 'demo') entrarDemo();
    else if (act === 'ir') irA(id);
    else if (act === 'exportar') abrirExportar();
    else if (act === 'sub') { ui.sub = id; if (id === 'stats') { ui.statsMes = ''; ui.statsCats = {}; ui.statsCol = {}; ui.statsAnio = ''; } render(); window.scrollTo(0, 0); }
    else if (act === 'atras') { ui.sub = null; render(); window.scrollTo(0, 0); }
    else if (act === 'editar') { var m = mov(id); if (m) abrirMovimiento(m); }
    else if (act === 'marcar') { var l = lineaPrev(a.dataset.k); if (l) abrirMarcar(l); }
    else if (act === 'desmarcar') { var l2 = lineaPrev(a.dataset.k); if (l2 && l2.hecho) abrirDesmarcar(l2); }
    else if (act === 'partida') { var p = (V.previsiones || []).filter(function (x) { return x.id === id; })[0]; if (p) abrirPartida(p); }
    else if (act === 'ciclo') { var cp = C.cicloPendiente(V, hoy()); if (cp) abrirCiclo(cp, preguntarAhorro); }
    else if (act === 'partida-nueva') abrirPartida(null);
    else if (act === 'prev-mover' || act === 'prev-adelantar') {
      var mAct = C.cicloActual(V, hoy()).mes, vs = act === 'prev-mover' ? C.partidasSinPagar(V, mAct) : V.previsiones.filter(function (p) { return p.mes > mAct; });
      commit(vs.map(function (p) { var q = clone(p); q.mes = mAct; return { op: 'prev', prev: q }; }));
      toast(vs.length + (vs.length === 1 ? ' partida pasada' : ' partidas pasadas') + ' a esta previsión');
    }
    else if (act === 'prev-borrar-viejas') {
      var vb = C.partidasSinPagar(V, C.cicloActual(V, hoy()).mes);
      abrirHoja({
        titulo: 'Borrar partidas', html: '<p>Se quitarán ' + vb.length + (vb.length === 1 ? ' partida' : ' partidas') + ' sin marcar de antes de la última nómina: ' + vb.map(function (p) { return esc(p.concepto); }).join(', ') + '. Las compras que ya apuntaste no se borran.</p><button class="btn block danger" data-act="si">Borrar</button>',
        onClick: function (e) { if (e.target.closest('[data-act="si"]')) { cerrarHoja(true); commit(vb.map(function (p) { var ev = estadoPrev(p); return ev.pagos.length ? opCerrarPartida(ev.pagos, p.importe) : { op: 'borrarPrev', id: p.id }; })); toast('Borradas'); } }
      });
    }
    else if (act === 'rango') { ui.rango = id; ui.limite = 200; render(); }
    else if (act === 'mas-movs') { ui.limite += 200; render(); }
    else if (act === 'objetivo') abrirObjetivo(id);
    else if (act === 'intereses' || act === 'int-on') abrirIntereses(id);
    else if (act === 'int-off') commit([{ op: 'ahorro', mes: id, interesesOk: false }]);
    else if (act === 'estado') commit([{ op: 'ahorro', mes: id, estado: a.dataset.v }]);
    else if (act === 'persona') abrirPersona(id);
    else if (act === 'debo') { var dd = (V.debo || []).filter(function (x) { return x.id === id; })[0]; if (dd) abrirDebo(dd); }
    else if (act === 'debo-nuevo') abrirDebo(null);
    else if (act === 'devol-ok') { var mp = mov(id); if (mp) abrirDevolRecibida(mp); }
    else if (act === 'debo-ok') {
      // Abre el movimiento ya relleno; solo se apunta (y se quita de la lista) si lo guardas.
      var db = (V.debo || []).filter(function (x) { return x.id === id; })[0];
      if (db) abrirMovimiento(null, { tipo: 'gasto', concepto: 'A ' + db.persona + (db.concepto ? ' · ' + db.concepto : ''), importe: db.importe !== '' && db.importe != null ? aInput(db.importe) : '', deboId: db.id });
    }
    else if (act === 'fijo') { var fj = (V.fijos || []).filter(function (x) { return x.id === id; })[0]; if (fj) abrirFijo(fj); }
    else if (act === 'fijo-nuevo') abrirFijo(null);
    else if (act === 'cat') abrirCategoria(id);
    else if (act === 'cat-nueva') abrirCategoria(null, id);
    else if (act === 'mes') abrirMes(id);
    else if (act === 'stats-col') { var g = a.dataset.g; ui.statsCol[g] = ui.statsCol[g] === id ? '' : id; render(); }
    else if (act === 'stats-anio') { ui.statsAnio = id; ui.statsCol.tr = ''; render(); }
    else if (act === 'stats-mes') { ui.statsMes = id; render(); }
    else if (act === 'stats') { ui.stats = id; render(); }
    else if (act === 'fallos-ok') { LS.set('fallosVistos', +id); render(); }
    else if (act === 'guardar-conexion') {
      var u = $('#a-url').value.trim(), c = $('#a-clave').value.trim();
      if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(u)) { toast('La URL debe acabar en /exec'); return; }
      sesion = { url: u, clave: c }; persist(); toast('Guardado'); hacerSync();
    }
    else if (act === 'descartar-cola') confirmar('Descartar cambios', 'Se descartarán ' + queue.length + ' cambio(s) que la hoja no ha aceptado.', 'Descartar', function () { queue = []; sync.estado = 'idle'; sync.error = ''; persist(); recompute(); render(); hacerSync(); });
    else if (act === 'desbloquear') desbloquear(false);
    else if (act === 'bloquear') bloquear();
    else if (act === 'proteger') abrirProteccion(false);
    else if (act === 'reconectar') confirmar('Reconectar desde cero', 'Se borrarán los datos guardados en este móvil (tu hoja de Google no se toca) y tendrás que volver a poner la URL y la clave secreta.' + (queue.length ? ' Hay ' + queue.length + ' cambio(s) sin enviar que se perderán.' : ''), 'Borrar y reconectar', borrarTodo);
    else if (act === 'salir-demo') { LS.del('demo'); snapshot = null; V = null; queue = []; ui.tab = 'santander'; ui.sub = null; render(); }
  });

  var qTimer = null;
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (hoja && hoja.contains(t)) return;
    if (t.id === 'f-q') {
      ui.q = t.value; clearTimeout(qTimer);
      qTimer = setTimeout(function () { var pos = t.selectionStart; render(); var n = $('#f-q'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (er) {} } }, 250);
    }
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (hoja && hoja.contains(t)) return;
    if (t.id === 'f-desde') { ui.desde = t.value; render(); }
    else if (t.id === 'f-hasta') { ui.hasta = t.value; render(); }
  });

  // Recuerda las categorías desplegadas en Estadísticas aunque se repinte la vista («toggle» no burbujea)
  document.addEventListener('toggle', function (e) {
    var d = e.target;
    if (d.classList && d.classList.contains('hcat') && d.closest('#app')) ui.statsCats[d.dataset.cat] = d.open;
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.target.id === 'l-pass' && e.key === 'Enter') { desbloquear(); return; }
    if (e.target.id === 'w-clave' && e.key === 'Enter') { conectar($('#w-url').value, $('#w-clave').value); return; }
    if (!hoja) return;
    if (e.key === 'Escape' && !hoja.dataset.fija) { cerrarHoja(); return; }
    if (e.key === 'Enter' && (e.target.tagName || '').toLowerCase() === 'input' && !e.target.closest('.person') && hoja._o && hoja._o.onGuardar) { e.preventDefault(); e.target.blur(); hoja._o.onGuardar(); }
  });

  // Sin zoom: Safari ignora user-scalable=no, así que se bloquean los gestos de pellizco.
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (ev) { document.addEventListener(ev, function (e) { e.preventDefault(); }, { passive: false }); });

  var ocultoDesde = 0;
  document.addEventListener('visibilitychange', function () {
    document.body.classList.toggle('oculto', document.hidden && modo() === 'online');
    if (document.hidden) { ocultoDesde = Date.now(); return; }
    if (ocultoDesde && Date.now() - ocultoDesde > 30000 && caja && llave) { bloquear(); return; }
    if (V && modo() === 'online') hacerSync();
    if (V && !hoja) render();
  });
  window.addEventListener('online', function () { programarSync(100); });
  window.addEventListener('offline', function () { sync.estado = 'off'; pintarEstado(); });

  // ---------------------------------------------------------------- acciones
  function conectar(url, clave) {
    url = (url || '').trim(); clave = (clave || '').trim();
    var err = $('#w-err');
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) { err.textContent = 'La URL debe empezar por https://script.google.com y acabar en /exec.'; return; }
    if (!clave) { err.textContent = 'Falta la clave secreta.'; return; }
    sesion = { url: url, clave: clave }; LS.del('demo');
    queue = []; snapshot = null; err.textContent = 'Conectando…';
    hacerSync().then(function () {
      if (!snapshot) { sesion = { url: '', clave: '' }; render(); var e2 = $('#w-err'); if (e2) e2.textContent = sync.error || 'No se pudo conectar.'; return; }
      toast('¡Conectada!');
      abrirProteccion(true);
    });
  }

  function entrarDemo() {
    LS.set('demo', true);
    DB.get('demo.snapshot').then(function (s) {
      snapshot = s || C.estadoEjemplo(hoy()); queue = [];
      persist(); recompute(); render();
    });
  }

  // ---------------------------------------------------------------- arranque
  function iniciar() {
    DB.open().then(function () {
      if (LS.get('demo', false)) {
        return DB.get('demo.snapshot').then(function (s) {
          snapshot = s || C.estadoEjemplo(hoy()); queue = [];
          recompute(); render();
        });
      }
      return DB.get('vault').then(function (v) {
        caja = v && v.metodo && v.ct ? v : null;
        render();
        if (caja && caja.metodo.indexOf('passkey') === 0) setTimeout(function () { desbloquear(true); }, 150);
      });
    });
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
    setInterval(function () { if (V && modo() === 'online' && !document.hidden && !hoja) hacerSync(); }, 5 * 60000);
  }
  iniciar();
})();
