/*
 * Hucha · lógica compartida
 * La usan la app (navegador) y el Apps Script (apps-script/Core.gs es una copia exacta:
 * tools/sync-core.sh la regenera). Solo funciones puras: no toca el DOM ni las hojas.
 *
 * Cuentas: 'santander' (cuenta del día a día) y 'trade' (remunerada de Trade Republic).
 * Ciclo: el mes natural ('AAAA-MM').
 */
var HuchaCore = (function () {
  'use strict';

  var SANT = 'santander', TRADE = 'trade';

  // ---------- Fechas (siempre texto 'AAAA-MM-DD' o 'AAAA-MM') ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toISO(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function parseISO(s) { var p = String(s).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +(p[2] || 1))); }
  function addDays(s, n) { var d = parseISO(s); d.setUTCDate(d.getUTCDate() + n); return toISO(d); }
  function diffDays(a, b) { return Math.round((parseISO(b) - parseISO(a)) / 86400000); }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }
  function mesDe(f) { return String(f).slice(0, 7); }
  function mesSig(m) { var y = +m.slice(0, 4), mm = +m.slice(5, 7) + 1; if (mm > 12) { mm = 1; y++; } return y + '-' + pad(mm); }
  function mesAnt(m) { var y = +m.slice(0, 4), mm = +m.slice(5, 7) - 1; if (mm < 1) { mm = 12; y--; } return y + '-' + pad(mm); }
  function finDeMes(m) { return m + '-' + pad(daysInMonth(+m.slice(0, 4), +m.slice(5, 7) - 1)); }
  /** Meses de `desde` a `hasta`, ambos incluidos, en orden. */
  function rangoMeses(desde, hasta) {
    var out = [], m = desde;
    for (var i = 0; m <= hasta && i < 600; i++) { out.push(m); m = mesSig(m); }
    return out;
  }

  // ---------- Números ----------
  function r2(x) { return Math.round((+x || 0) * 100) / 100; }
  function num(x) {
    if (typeof x === 'number') return isFinite(x) ? x : 0;
    if (x === '' || x == null) return 0;
    var s = String(x).trim().replace(/\s|€/g, '');
    if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
    var n = parseFloat(s);
    return isNaN(n) ? 0 : n;
  }
  /** 1234.5 → "1.234,50 €" (con signo − si es negativo; con + si signo=true y es positivo). */
  function fmt(x, signo) {
    var n = r2(x), neg = n < 0, p = Math.abs(n).toFixed(2).split('.');
    var ent = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (neg ? '−' : (signo && n > 0 ? '+' : '')) + ent + ',' + p[1] + ' €';
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  function cfg(st, k, def) {
    var v = (st.config || {})[k];
    return v === undefined || v === null || v === '' ? def : v;
  }

  // ---------- Movimientos ----------
  /** Lo que de verdad te ha costado un gasto (tu parte si es compartido). */
  function parteMia(m) {
    var base = m.miParte !== '' && m.miParte != null ? num(m.miParte) : num(m.importe);
    return r2(Math.max(0, base - devuelto(m)));
  }
  /** Lo que te han devuelto de una compra (devoluciones). */
  function devuelto(m) { return m.tipo === 'gasto' ? num(m.devuelto) : 0; }
  /** Importe neto de un movimiento: en un gasto, lo pagado menos lo devuelto. */
  function neto(m) { return r2(num(m.importe) - devuelto(m)); }

  /** Efecto neto de un movimiento en una cuenta (una compra devuelta cuenta por lo que te costó). */
  function efecto(m, cuenta) {
    var imp = num(m.importe);
    if (m.tipo === 'gasto') return m.cuenta === cuenta ? -(imp - devuelto(m)) : 0;
    if (m.tipo === 'ingreso') return m.cuenta === cuenta ? imp : 0;
    if (m.tipo === 'transferencia') return (m.cuenta === cuenta ? -imp : 0) + (m.destino === cuenta ? imp : 0);
    return 0;
  }

  /**
   * Saldo de una cuenta: saldo inicial + movimientos. Los movimientos anteriores a la fecha del
   * saldo inicial no lo cambian (ya estaban incluidos), pero sí cuentan en previsión y estadísticas.
   * En Trade Republic se suman además los intereses confirmados (el día 1 del mes siguiente).
   */
  function saldo(st, cuenta, hasta) {
    var desde = cfg(st, 'fechaSaldo', '');
    var s = num(cfg(st, cuenta === SANT ? 'saldoInicialSantander' : 'saldoInicialTrade', 0));
    var movs = st.movimientos || [];
    for (var i = 0; i < movs.length; i++) {
      var m = movs[i];
      var dev = devuelto(m);
      if (dev && m.cuenta === cuenta) {
        // La compra resta el día que se pagó y la devolución suma el día que llegó.
        var fd = m.fechaDevuelto || m.fecha;
        if ((!hasta || fd <= hasta) && (!desde || fd >= desde)) s += dev;
      }
      if (hasta && m.fecha > hasta) continue;
      if (desde && m.fecha < desde) continue;
      s += m.tipo === 'gasto' ? (m.cuenta === cuenta ? -num(m.importe) : 0) : efecto(m, cuenta);
    }
    if (cuenta === TRADE) {
      (st.ahorro || []).forEach(function (a) {
        if (!a.interesesOk || a.intereses === '' || a.intereses == null) return;
        var f = mesSig(a.mes) + '-01';
        if (hasta && f > hasta) return;
        if (desde && f < desde) return;
        s += num(a.intereses);
      });
    }
    return r2(s);
  }

  // ---------- Categorías ----------
  function categoriasBase() {
    var def = [
      ['Alimentación', '🛒', 'gasto', ['Supermercado', 'Panadería y mercado', 'Comida a domicilio']],
      ['Vivienda', '🏠', 'gasto', ['Garaje', 'Suministros', 'Hogar', 'Muebles y decoración']],
      ['Transporte', '🚌', 'gasto', ['Transporte público', 'Taxi y VTC', 'Parking', 'Peajes']],
      ['Coche', '🚗', 'gasto', ['Cuota del coche', 'Gasolina', 'Mantenimiento', 'Seguro', 'Lavado']],
      ['Salud y deporte', '🏋️', 'gasto', ['Gimnasio', 'Seguro médico', 'Farmacia', 'Médico', 'Material deportivo']],
      ['Ocio y restaurantes', '🍽️', 'gasto', ['Restaurantes', 'Copas', 'Cafés', 'Cine y conciertos', 'Planes']],
      ['Viajes', '✈️', 'gasto', ['Transporte', 'Alojamiento', 'Comidas', 'Actividades']],
      ['Suscripciones', '📱', 'gasto', ['iCloud', 'Streaming', 'Música', 'Apps']],
      ['Gastos personales', '💅', 'gasto', ['Uñas', 'Depilación', 'Peluquería', 'Ropa', 'Cosmética', 'Regalos']],
      ['Nómina', '💼', 'ingreso', ['Nómina', 'Paga extra']],
      ['Otros ingresos', '💶', 'ingreso', ['Otros']],
      ['Ahorro', '🐷', 'ahorro', ['Trade Republic']]
    ];
    var out = [];
    def.forEach(function (d) {
      out.push({ cat: d[0], sub: '', tipo: d[2], icono: d[1] });
      d[3].forEach(function (s) { out.push({ cat: d[0], sub: s, tipo: d[2], icono: '' }); });
    });
    return out;
  }
  function icono(st, cat) {
    var c = (st.categorias || []).filter(function (x) { return x.cat === cat && !x.sub; })[0];
    return c && c.icono ? c.icono : (cat === 'Ahorro' ? '🐷' : '•');
  }

  // ---------- Gastos fijos y previsión ----------
  function objetivoMes(st, mes) {
    var a = filaAhorro(st, mes);
    if (a && a.objetivo !== '' && a.objetivo != null) return num(a.objetivo);
    return num(esMesExtra(mes) ? cfg(st, 'objetivoExtra', 2500) : cfg(st, 'objetivoAhorro', 0));
  }
  /** Junio y diciembre tienen su propio objetivo de ahorro, por la paga extra (`objetivoExtra` en la pestaña Config; 2500 si no está). */
  function esMesExtra(mes) { return mes.slice(5) === '06' || mes.slice(5) === '12'; }
  function nombreMes(mes) {
    return ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'][+mes.slice(5, 7) - 1];
  }

  /** Veces que un fijo toca en un mes: [{clave, fecha ('' si no tiene día)}]. */
  function ocurrencias(f, mes) {
    if (f.activo === false) return [];
    var ini = mes + '-01', fin = finDeMes(mes), out = [];
    if (f.frecuencia === 'dias') {
      var cada = +f.cada, desde = f.desde;
      if (!cada || !desde) return [];
      // `desde` es el último pago conocido: los siguientes son desde + k·cada (k ≥ 1)
      var k = Math.max(1, Math.ceil(diffDays(desde, ini) / cada));
      for (var d = addDays(desde, k * cada), i = 0; d <= fin && i < 40; d = addDays(d, cada), i++) {
        if (d >= ini) out.push({ clave: 'fijo:' + f.id + ':' + d, fecha: d });
      }
      return out;
    }
    if (f.frecuencia === 'mensual' && f.dia) {
      var y = +mes.slice(0, 4), m = +mes.slice(5, 7) - 1;
      return [{ clave: 'fijo:' + f.id + ':' + mes, fecha: mes + '-' + pad(Math.min(+f.dia, daysInMonth(y, m))) }];
    }
    return [{ clave: 'fijo:' + f.id + ':' + mes, fecha: '' }];
  }

  /** Movimientos apuntados a cada partida o fijo, por clave y en orden de fecha. */
  function pagosPrevistos(st) {
    var h = {};
    (st.movimientos || []).forEach(function (m) { if (m.previsto) (h[m.previsto] = h[m.previsto] || []).push(m); });
    Object.keys(h).forEach(function (k) { h[k].sort(function (a, b) { return a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : (a.act || 0) - (b.act || 0); }); });
    return h;
  }
  /** ¿Este movimiento cierra su partida? Las compras parciales van con `prevImporte` vacío. */
  function cierraPartida(m) { return m.prevImporte !== '' && m.prevImporte != null; }
  /**
   * Cómo va una partida: {pagos, gastado (tu parte), restante, hecho (último mov, o null si aún queda por gastar)}.
   * Está hecha si un movimiento la cierra (aunque costara menos) o si las compras parciales ya suman lo previsto.
   */
  function estadoPartida(pagos, importe, esAhorro) {
    pagos = pagos || [];
    var gastado = r2(pagos.reduce(function (a, m) { return a + (m.tipo === 'gasto' ? parteMia(m) : num(m.importe)); }, 0));
    var restante = r2(Math.max(0, num(importe) - gastado));
    var fin = pagos.length > 0 && (esAhorro || restante < 0.005 || pagos.some(cierraPartida));
    return { pagos: pagos, gastado: gastado, restante: fin ? 0 : restante, hecho: fin ? pagos[pagos.length - 1] : null };
  }

  // ---------- Ciclos de la previsión (de nómina a nómina) ----------
  // Cada ciclo se identifica con un mes («2027-01» = el que empieza con la nómina de finales de diciembre).
  // Lo decide la propia nómina, en su campo `previsto`: «prev:ciclo-AAAA-MM» si con ella empieza ese ciclo,
  // o «prev:sigue-AAAA-MM» si se apuntó pero se sigue en el que había. Sin ninguna marca, el ciclo es el mes natural.
  /** Una nómina que puede empezar un ciclo (la paga extra no). */
  function esNomina(m) { return m.tipo === 'ingreso' && m.cat === 'Nómina' && m.sub !== 'Paga extra' && !m.pagaDeuda; }
  function marcaCiclo(m) {
    var x = esNomina(m) && /^prev:(ciclo|sigue)-(\d{4}-\d{2})$/.exec(String(m.previsto || ''));
    return x ? { abre: x[1] === 'ciclo', mes: x[2] } : null;
  }
  /** Ciclo que abriría una nómina: el mes siguiente si se cobra en la segunda mitad del mes; si no, el suyo. */
  function cicloDeNomina(fecha) { return +fecha.slice(8, 10) >= 15 ? mesSig(mesDe(fecha)) : mesDe(fecha); }
  /** {mes, ini (fecha de la nómina que lo abrió, o '' si va por mes natural), fin (primer día que ya no entra)} */
  function cicloActual(st, hoy) {
    var mes = '', ini = '';
    (st.movimientos || []).forEach(function (m) { var c = marcaCiclo(m); if (c && c.mes > mes) mes = c.mes; });
    if (!mes) return { mes: mesDe(hoy), ini: '', fin: '' };
    st.movimientos.forEach(function (m) { var c = marcaCiclo(m); if (c && c.abre && c.mes === mes && (!ini || m.fecha < ini)) ini = m.fecha; });
    if (!ini) return { mes: mes, ini: '', fin: '' };
    // La próxima nómina se espera al mes; si se retrasa, el ciclo se alarga hasta hoy.
    var sig = mesSig(mesDe(ini)), fin = sig + '-' + pad(Math.min(+ini.slice(8), +finDeMes(sig).slice(8))), man = addDays(hoy, 1);
    return { mes: mes, ini: ini, fin: fin > man ? fin : man };
  }
  /** Nómina ya apuntada que podría empezar un ciclo nuevo: {mov, mes}, o null. */
  function cicloPendiente(st, hoy) {
    var act = cicloActual(st, hoy).mes, out = null;
    (st.movimientos || []).forEach(function (m) {
      if (!esNomina(m) || m.fecha > hoy) return;
      var c = cicloDeNomina(m.fecha);
      if (c > act && (!out || c > out.mes || (c === out.mes && m.fecha > out.mov.fecha))) out = { mov: m, mes: c };
    });
    return out;
  }
  /** Veces que toca un fijo dentro de un ciclo abierto por una nómina. */
  function ocurrenciasCiclo(st, f, ciclo) {
    if (f.tipo === 'ahorro') { // el ahorro va con el mes de la nómina, sea cual sea su día
      var ms = [];
      st.movimientos.forEach(function (m) { var x = mesDe(m.fecha); if (esNomina(m) && m.fecha >= ciclo.ini && ms.indexOf(x) < 0) ms.push(x); });
      return ms.sort().reduce(function (a, x) { return a.concat(ocurrencias(f, x).slice(0, 1).map(function (o) { return { clave: o.clave, fecha: o.fecha, mes: x }; })); }, []);
    }
    if (f.frecuencia !== 'dias' && !(f.frecuencia === 'mensual' && f.dia)) return ocurrencias(f, ciclo.mes);
    return rangoMeses(mesDe(ciclo.ini), mesDe(ciclo.fin)).reduce(function (a, x) { return a.concat(ocurrencias(f, x)); }, [])
      .filter(function (o) { return o.fecha >= ciclo.ini && o.fecha < ciclo.fin; });
  }

  /**
   * Previsión de un mes (o, si se pasa `ciclo`, de ese ciclo entre nóminas): fijos que tocan + partidas manuales.
   * Cada línea: {clave, origen ('fijo'|'prev'), ref, concepto, importe, cat, sub, fecha, esAhorro, retrasado} y lo de estadoPartida: pagos, gastado, restante, hecho (mov|null)
   */
  function prevision(st, mes, hoy, ciclo) {
    var h = pagosPrevistos(st), out = [];
    function poner(l) { var e = estadoPartida(h[l.clave], l.importe, l.esAhorro); for (var k in e) l[k] = e[k]; out.push(l); return l; }
    // El ahorro solo aparece cuando ya se ha apuntado la nómina del mes (o si ya está hecho).
    var hayNomina = (st.movimientos || []).some(function (m) { return m.tipo === 'ingreso' && m.cat === 'Nómina' && mesDe(m.fecha) === mes; }), porNomina = ciclo && ciclo.ini;
    (st.fijos || []).slice().sort(function (a, b) { return (+a.orden || 0) - (+b.orden || 0); }).forEach(function (f) {
      (porNomina ? ocurrenciasCiclo(st, f, ciclo) : ocurrencias(f, mes)).forEach(function (o) {
        var esAhorro = f.tipo === 'ahorro', mesA = o.mes || mes;
        if (esAhorro && !h[o.clave] && !hayNomina && !porNomina) return;
        var l = poner({
          clave: o.clave, origen: 'fijo', ref: f, icono: f.icono || '', concepto: esAhorro ? 'Ahorro ' + nombreMes(mesA) : f.concepto,
          importe: esAhorro ? objetivoMes(st, mesA) : num(f.importe), cat: esAhorro ? 'Ahorro' : f.cat, sub: esAhorro ? 'Trade Republic' : f.sub,
          fecha: o.fecha, esAhorro: esAhorro
        });
        l.retrasado = !esAhorro && !l.hecho && !!o.fecha && !!hoy && diffDays(o.fecha, hoy) >= 2;
      });
    });
    (st.previsiones || []).forEach(function (p) {
      if (p.mes !== mes) return;
      poner({ clave: 'prev:' + p.id, origen: 'prev', ref: p, icono: '', concepto: p.concepto, importe: num(p.importe), cat: p.cat, sub: p.sub, fecha: '', esAhorro: false, retrasado: false });
    });
    out.sort(function (a, b) {
      if (!!a.hecho !== !!b.hecho) return a.hecho ? 1 : -1;
      var fa = a.fecha || '9999', fb = b.fecha || '9999';
      return fa < fb ? -1 : fa > fb ? 1 : 0;
    });
    return out;
  }

  /** Partidas de la previsión de ciclos anteriores que no llegaste a marcar (para pasarlas al actual). */
  function partidasSinPagar(st, mes) {
    var h = pagosPrevistos(st);
    return (st.previsiones || []).filter(function (p) { return p.mes < mes && !estadoPartida(h['prev:' + p.id], p.importe).hecho; })
      .sort(function (a, b) { return a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : 0; });
  }

  /** Previsión del ciclo en curso, la que se ve en Santander. */
  function previsionCiclo(st, hoy) { var c = cicloActual(st, hoy); return prevision(st, c.mes, hoy, c); }
  function resumenCiclo(st, hoy) { var c = cicloActual(st, hoy); return resumenPrevision(st, c.mes, hoy, c); }

  function resumenPrevision(st, mes, hoy, ciclo) {
    var lineas = prevision(st, mes, hoy, ciclo), pendiente = 0, total = 0;
    // El ahorro a Trade Republic aparece en la lista para marcarlo, pero no se resta de «Te quedaría».
    lineas.forEach(function (l) { if (l.esAhorro) return; total += l.importe; pendiente += l.restante; });
    var s = saldo(st, SANT);
    return { lineas: lineas, pendiente: r2(pendiente), total: r2(total), saldo: s, quedaria: r2(s - pendiente) };
  }

  // ---------- Deudas (me deben) ----------
  function clavePersona(n) { return String(n || '').trim().toLowerCase(); }

  /** Por persona: {persona, total, pagado, pendiente, items:[{deuda, restante}]}; solo las que deben algo. */
  function deudas(st) {
    var por = {};
    (st.deudas || []).forEach(function (d) {
      var k = clavePersona(d.persona); if (!k) return;
      (por[k] = por[k] || { persona: String(d.persona).trim(), deudas: [], pagado: 0 }).deudas.push(d);
    });
    (st.movimientos || []).forEach(function (m) {
      if (m.tipo !== 'ingreso' || !m.pagaDeuda) return;
      var k = clavePersona(m.pagaDeuda);
      (por[k] = por[k] || { persona: String(m.pagaDeuda).trim(), deudas: [], pagado: 0 }).pagado += num(m.importe);
    });
    var out = [];
    Object.keys(por).forEach(function (k) {
      var p = por[k], resto = p.pagado, total = 0, items = [];
      p.deudas.sort(function (a, b) { return a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0; }).forEach(function (d) {
        var imp = num(d.importe), usa = Math.min(imp, Math.max(0, resto));
        resto -= usa; total += imp;
        if (imp - usa > 0.004) items.push({ deuda: d, restante: r2(imp - usa), pagado: r2(usa) });
      });
      var pendiente = r2(total - p.pagado);
      if (pendiente > 0.004) out.push({ persona: p.persona, total: r2(total), pagado: r2(p.pagado), pendiente: pendiente, items: items });
    });
    return out.sort(function (a, b) { return b.pendiente - a.pendiente; });
  }
  /** Gastos con una devolución pedida que aún no ha llegado (la más antigua primero). */
  function devolucionesPendientes(st) {
    return (st.movimientos || []).filter(function (m) { return m.tipo === 'gasto' && num(m.devolPend) > 0; })
      .sort(function (a, b) { var x = a.fechaDevolPend || a.fecha, y = b.fechaDevolPend || b.fecha; return x < y ? -1 : x > y ? 1 : 0; });
  }
  function totalDevolPend(st) { return r2(devolucionesPendientes(st).reduce(function (a, m) { return a + num(m.devolPend); }, 0)); }
  function totalMeDeben(st) { return r2(deudas(st).reduce(function (a, d) { return a + d.pendiente; }, 0)); }
  function personasConocidas(st) {
    var vistos = {}, out = [];
    (st.deudas || []).concat((st.debo || [])).forEach(function (d) {
      var k = clavePersona(d.persona); if (k && !vistos[k]) { vistos[k] = 1; out.push(String(d.persona).trim()); }
    });
    return out.sort();
  }

  // ---------- Trade Republic ----------
  function filaAhorro(st, mes) { return (st.ahorro || []).filter(function (a) { return a.mes === mes; })[0] || null; }
  function tasaDiaria(tae) { return Math.pow(1 + num(tae) / 100, 1 / 365) - 1; }

  /**
   * Tramos de TAE vigentes en una fecha. Desde `fechaCambioTae` se usan `tae1Nueva`,
   * `tae2Nueva` y `limiteTaeNuevo`; si alguno está vacío, se mantiene el valor anterior.
   */
  function tramosTae(st, fecha) {
    var t = { t1: cfg(st, 'tae1', 3), t2: cfg(st, 'tae2', 2.25), lim: cfg(st, 'limiteTae', 50000) };
    var cambio = cfg(st, 'fechaCambioTae', '');
    if (cambio && fecha >= String(cambio).slice(0, 10)) {
      t = { t1: cfg(st, 'tae1Nueva', t.t1), t2: cfg(st, 'tae2Nueva', t.t2), lim: cfg(st, 'limiteTaeNuevo', t.lim) };
    }
    return { t1: tasaDiaria(t.t1), t2: tasaDiaria(t.t2), lim: num(t.lim) };
  }

  /**
   * Intereses netos estimados de un mes (se pagan el día 1 del siguiente).
   * TAE por tramos: tae1 hasta `limiteTae`, tae2 por encima (con el cambio de `fechaCambioTae`).
   * Se descuenta la retención. Si el mes no ha terminado, calcula hasta ayer.
   * Devuelve null si el mes aún no ha empezado.
   */
  function interesEstimado(st, mes, hoy) {
    var ini = mes + '-01', fin = finDeMes(mes);
    if (hoy && ini >= hoy) return null;
    var hasta = hoy && hoy <= fin ? addDays(hoy, -1) : fin;
    var ret = num(cfg(st, 'retencion', 19));
    var total = 0;
    for (var d = ini, i = 0; d <= hasta && i < 31; d = addDays(d, 1), i++) {
      var b = saldo(st, TRADE, d);
      if (b > 0) { var t = tramosTae(st, d); total += Math.min(b, t.lim) * t.t1 + Math.max(0, b - t.lim) * t.t2; }
    }
    return r2(total * (1 - ret / 100));
  }

  function mesInicio(st, hoy) { return mesDe(cfg(st, 'fechaInicio', hoy)); }

  /**
   * ¿Es la aportación del mes? La que se marca desde la previsión, o una transferencia a Trade de al menos
   * la mitad del objetivo. Las más pequeñas se tratan como reposición de lo que hayas sacado.
   */
  function esAporteMensual(st, m) {
    if (m.destino !== TRADE) return false;
    if (String(m.previsto || '').indexOf('fijo:ahorro:') === 0) return true;
    return num(m.importe) >= objetivoMes(st, mesDe(m.fecha)) / 2;
  }
  /**
   * Mes al que cuenta una transferencia a Trade como ahorro: el de la previsión que marcaste
   * («fijo:ahorro:AAAA-MM»), el que diga el concepto («Ahorro octubre», si es ese mes o hasta dos antes)
   * o, si no, el de su fecha. Así el ahorro de octubre transferido el 2 de noviembre cuenta en octubre.
   */
  function mesAhorro(m) {
    var p = /^fijo:ahorro:(\d{4}-\d{2})$/.exec(String(m.previsto || ''));
    if (p) return p[1];
    var mc = mesDe(m.fecha), c = /^\s*ahorro\s+(?:de\s+)?([a-záéíóú]+)/i.exec(String(m.concepto || ''));
    if (c) {
      var nombre = c[1].toLowerCase(), cand = mc;
      for (var k = 0; k < 3; k++, cand = mesAnt(cand)) if (nombreMes(cand) === nombre) return cand;
    }
    return mc;
  }

  /** Por cada retirada de Trade, cuánto se ha vuelto a reponer después (en orden: lo primero que sacas, lo primero que repones). */
  function repuestoPorRetirada(st) {
    var cola = [], rep = {};
    (st.movimientos || []).filter(function (m) { return m.tipo === 'transferencia' && (m.cuenta === TRADE || m.destino === TRADE); })
      .sort(function (a, b) { return a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : (a.act || 0) - (b.act || 0); })
      .forEach(function (m) {
        if (m.cuenta === TRADE) { rep[m.id] = 0; cola.push({ id: m.id, pend: num(m.importe) }); return; }
        if (esAporteMensual(st, m)) return;
        var resto = num(m.importe);
        while (resto > 0.004 && cola.length) {
          var r = cola[0], u = Math.min(r.pend, resto);
          r.pend -= u; resto -= u; rep[r.id] += u;
          if (r.pend < 0.005) cola.shift();
        }
      });
    return rep;
  }

  /** Datos de un mes de ahorro. */
  function ahorroMes(st, mes, hoy) {
    var fila = filaAhorro(st, mes) || {}, aportado = 0, retirado = 0;
    var movs = (st.movimientos || []).filter(function (m) { return m.tipo === 'transferencia'; });
    movs.forEach(function (m) { if (m.destino === TRADE && mesAhorro(m) === mes) aportado += num(m.importe); });
    // Cada retirada cuenta en el mes en que la haces
    var retiradas = movs.filter(function (m) { return m.cuenta === TRADE && mesDe(m.fecha) === mes; });
    retiradas.forEach(function (m) { retirado += num(m.importe); });
    var rep = repuestoPorRetirada(st), repuesto = 0, sinReponer = 0;
    retiradas.forEach(function (m) { var u = rep[m.id] || 0; repuesto += u; sinReponer += num(m.importe) - u; });
    sinReponer = r2(sinReponer);
    var confirmado = !!fila.interesesOk && fila.intereses !== '' && fila.intereses != null;
    var previo = mes < mesInicio(st, hoy); // antes de empezar a usar la app: sin intereses que estimar
    return {
      mes: mes, objetivo: objetivoMes(st, mes), objetivoPropio: fila.objetivo !== undefined && fila.objetivo !== '' && fila.objetivo != null,
      aportado: r2(aportado), retirado: r2(retirado), neto: r2(aportado - retirado),
      interesesOk: confirmado, intereses: confirmado ? num(fila.intereses) : null,
      interesEstimado: previo ? null : interesEstimado(st, mes, hoy), previo: previo, mesTerminado: !!hoy && finDeMes(mes) < hoy,
      // Un mes anterior a empezar con la app no tiene más cuentas que su ahorro: si llega al objetivo, cuenta como cumplido.
      estado: fila.estado === 'si' || fila.estado === 'no' ? fila.estado
        : previo && objetivoMes(st, mes) > 0 && r2(aportado - retirado) >= objetivoMes(st, mes) - 0.004 ? 'si' : '',
      retiradas: retiradas, repuesto: r2(repuesto), sinReponer: sinReponer,
      aviso: sinReponer > 0.004 // queda algo por reponer
    };
  }

  function resumenAhorro(st, hoy) {
    // Empieza antes del inicio si hay ahorro de un mes anterior transferido después (p. ej. «Ahorro octubre» el 2 nov)
    var ini = mesInicio(st, hoy);
    (st.movimientos || []).forEach(function (m) {
      if (m.tipo === 'transferencia' && m.destino === TRADE && m.fecha >= ini + '-01') { var ma = mesAhorro(m); if (ma < ini) ini = ma; }
    });
    var meses = rangoMeses(ini, mesDe(hoy)).map(function (m) { return ahorroMes(st, m, hoy); });
    var aportado = num(cfg(st, 'saldoInicialTrade', 0)), intereses = 0;
    meses.forEach(function (a) { aportado += a.neto; if (a.interesesOk) intereses += a.intereses; });
    return { meses: meses, aportado: r2(aportado), intereses: r2(intereses), total: saldo(st, TRADE) };
  }

  /**
   * Un año de ahorro, de enero a diciembre: [{mes, plan, real, objetivo, logrado}].
   * plan: lo que debería haber en Trade a fin de mes (saldo de partida + objetivos acumulados desde el primer mes de ahorro).
   * real: saldo a fin de mes (o de hoy). logrado: true/false, o null si el mes no ha acabado. Fuera de rango, null.
   */
  function planAhorro(st, hoy, anio) {
    var ini = resumenAhorro(st, hoy).meses[0].mes, act = mesDe(hoy), desde = cfg(st, 'fechaSaldo', '');
    var plan = num(cfg(st, 'saldoInicialTrade', 0));
    // Lo ahorrado en esos meses antes de la fecha del saldo inicial ya está dentro de él: no se cuenta dos veces.
    (st.movimientos || []).forEach(function (m) {
      if (m.tipo === 'transferencia' && desde && m.fecha < desde && (m.destino === TRADE ? mesAhorro(m) : mesDe(m.fecha)) >= ini) plan -= efecto(m, TRADE);
    });
    var out = [];
    rangoMeses(ini < anio + '-01' ? ini : anio + '-01', anio + '-12').forEach(function (mes) {
      var o = { mes: mes, plan: null, real: null, objetivo: objetivoMes(st, mes), logrado: null };
      if (mes >= ini) {
        plan += o.objetivo; o.plan = r2(plan);
        if (mes <= act) {
          var a = ahorroMes(st, mes, hoy), fin = finDeMes(mes), llega = a.neto >= o.objetivo - 0.004;
          o.real = saldo(st, TRADE, fin > hoy ? hoy : fin);
          o.logrado = a.estado ? a.estado === 'si' : llega ? true : a.mesTerminado ? false : null;
        }
      }
      if (mes.slice(0, 4) === anio) out.push(o);
    });
    return out;
  }

  // ---------- Estadísticas ----------
  function resumenMes(st, mes) {
    var r = { mes: mes, ingresos: 0, nomina: 0, gastos: 0, ahorro: 0, porCategoria: {}, fueraPrevision: 0, movimientos: 0 };
    (st.movimientos || []).forEach(function (m) {
      // El ahorro cuenta en el mes al que corresponde; lo demás, en el de su fecha
      if ((m.tipo === 'transferencia' && m.destino === TRADE ? mesAhorro(m) : mesDe(m.fecha)) !== mes) return;
      r.movimientos++;
      if (m.tipo === 'ingreso' && !m.pagaDeuda) { r.ingresos += num(m.importe); if (m.cat === 'Nómina') r.nomina += num(m.importe); }
      else if (m.tipo === 'gasto') {
        var p = parteMia(m); r.gastos += p;
        var c = m.cat || 'Sin categoría'; r.porCategoria[c] = (r.porCategoria[c] || 0) + p;
        if (!m.previsto) r.fueraPrevision += p;
      } else if (m.tipo === 'transferencia') {
        if (m.destino === TRADE) r.ahorro += num(m.importe);
        else if (m.cuenta === TRADE) r.ahorro -= num(m.importe);
      }
    });
    ['ingresos', 'nomina', 'gastos', 'ahorro', 'fueraPrevision'].forEach(function (k) { r[k] = r2(r[k]); });
    Object.keys(r.porCategoria).forEach(function (k) { r.porCategoria[k] = r2(r.porCategoria[k]); });
    r.tasaAhorro = r.ingresos > 0 ? r.ahorro / r.ingresos : null;
    return r;
  }

  // ---------- Operaciones (la app las encola; el servidor las aplica) ----------
  function indexBy(arr, k, v) { for (var i = 0; i < arr.length; i++) if (arr[i][k] === v) return i; return -1; }
  function upsert(arr, obj, k) { k = k || 'id'; var i = indexBy(arr, k, obj[k]); if (i >= 0) arr[i] = obj; else arr.push(obj); }

  function aplicarOps(st, ops) {
    ['movimientos', 'deudas', 'previsiones', 'fijos', 'categorias', 'ahorro', 'debo'].forEach(function (k) { st[k] = st[k] || []; });
    st.config = st.config || {};
    (ops || []).forEach(function (op) {
      switch (op.op) {
        case 'mov': upsert(st.movimientos, op.mov); break;
        case 'borrar':
          st.movimientos = st.movimientos.filter(function (m) { return m.id !== op.id; });
          st.deudas = st.deudas.filter(function (d) { return d.movId !== op.id; });
          break;
        case 'deudas':
          st.deudas = st.deudas.filter(function (d) { return d.movId !== op.movId; }).concat(op.lista || []);
          break;
        case 'prev': upsert(st.previsiones, op.prev); break;
        case 'borrarPrev': st.previsiones = st.previsiones.filter(function (p) { return p.id !== op.id; }); break;
        case 'fijo': upsert(st.fijos, op.fijo); break;
        case 'borrarFijo': st.fijos = st.fijos.filter(function (f) { return f.id !== op.id; }); break;
        case 'cats': st.categorias = op.lista || []; break;
        case 'debo': upsert(st.debo, op.debo); break;
        case 'borrarDebo': st.debo = st.debo.filter(function (d) { return d.id !== op.id; }); break;
        case 'ahorro':
          var i = indexBy(st.ahorro, 'mes', op.mes), fila = i >= 0 ? st.ahorro[i] : { mes: op.mes, objetivo: '', intereses: '', interesesOk: false, estado: '' };
          ['objetivo', 'intereses', 'interesesOk', 'estado'].forEach(function (k) { if (op[k] !== undefined) fila[k] = op[k]; });
          if (i < 0) st.ahorro.push(fila);
          break;
        case 'config': st.config[op.clave] = op.valor; break;
      }
    });
    return st;
  }

  // ---------- Datos de ejemplo (modo demo) ----------
  function estadoEjemplo(hoy) {
    var mes = mesDe(hoy), ant = mesAnt(mes), ant2 = mesAnt(ant);
    var st = {
      config: { fechaInicio: ant2 + '-01', fechaSaldo: ant2 + '-01', saldoInicialSantander: 1850, saldoInicialTrade: 0, objetivoAhorro: 1450, tae1: 3, tae2: 2.25, limiteTae: 50000, retencion: 19 },
      categorias: categoriasBase(), movimientos: [], deudas: [], previsiones: [], ahorro: [], debo: [],
      fijos: [
        { id: 'garaje', concepto: 'Garaje', tipo: 'gasto', importe: 85, cat: 'Vivienda', sub: 'Garaje', frecuencia: 'mensual', dia: 1, cada: '', desde: '', activo: true, orden: 1 },
        { id: 'icloud', concepto: 'iCloud', tipo: 'gasto', importe: 2.99, cat: 'Suscripciones', sub: 'iCloud', frecuencia: 'mensual', dia: 5, cada: '', desde: '', activo: true, orden: 2 },
        { id: 'gym', concepto: 'Gimnasio', tipo: 'gasto', importe: 27, cat: 'Salud y deporte', sub: 'Gimnasio', frecuencia: 'dias', dia: '', cada: 28, desde: addDays(ant2 + '-01', -10), activo: true, orden: 3 },
        { id: 'peluqueria', concepto: 'Peluquería', tipo: 'gasto', importe: 30, cat: 'Gastos personales', sub: 'Peluquería', frecuencia: 'sin', dia: '', cada: '', desde: '', activo: true, orden: 4 },
        { id: 'ahorro', concepto: 'Ahorro', tipo: 'ahorro', importe: '', cat: 'Ahorro', sub: 'Trade Republic', frecuencia: 'mensual', dia: 26, cada: '', desde: '', activo: true, orden: 9 }
      ]
    };
    var n = 0;
    function mov(fecha, tipo, importe, cat, sub, concepto, extra) {
      var m = { id: 'ej' + (++n), fecha: fecha, tipo: tipo, importe: importe, cuenta: SANT, destino: '', cat: cat, sub: sub, concepto: concepto, miParte: '', pagaDeuda: '', previsto: '', prevImporte: '', act: n };
      for (var k in extra) m[k] = extra[k];
      if (fecha <= hoy) st.movimientos.push(m);
      return m;
    }
    [ant2, ant].forEach(function (m) {
      mov(m + '-01', 'gasto', 85, 'Vivienda', 'Garaje', 'Garaje', { previsto: 'fijo:garaje:' + m, prevImporte: 85 });
      mov(m + '-05', 'gasto', 2.99, 'Suscripciones', 'iCloud', 'iCloud', { previsto: 'fijo:icloud:' + m, prevImporte: 2.99 });
      mov(m + '-09', 'gasto', 64.2, 'Alimentación', 'Supermercado', 'Mercadona');
      mov(m + '-15', 'gasto', 48.5, 'Coche', 'Gasolina', 'Repsol');
      mov(m + '-19', 'gasto', 38.9, 'Ocio y restaurantes', 'Restaurantes', 'Comida con amigas');
      mov(m + '-22', 'gasto', 52.3, 'Alimentación', 'Supermercado', 'Mercadona');
      mov(m + '-26', 'ingreso', 2150, 'Nómina', 'Nómina', 'Nómina ' + nombreMes(m));
      mov(m + '-26', 'transferencia', 1450, 'Ahorro', 'Trade Republic', 'Ahorro ' + nombreMes(m), { destino: TRADE, previsto: 'fijo:ahorro:' + m, prevImporte: 1450 });
    });
    st.ahorro.push({ mes: ant2, objetivo: '', intereses: 0.95, interesesOk: true, estado: 'si' });
    st.ahorro.push({ mes: ant, objetivo: '', intereses: '', interesesOk: false, estado: '' });
    mov(mes + '-01', 'gasto', 85, 'Vivienda', 'Garaje', 'Garaje', { previsto: 'fijo:garaje:' + mes, prevImporte: 85 });
    var cena = mov(mes + '-02', 'gasto', 120, 'Ocio y restaurantes', 'Restaurantes', 'Cena con Ana y Luis', { miParte: 40 });
    if (cena.fecha <= hoy) {
      st.deudas.push({ id: 'd1', movId: cena.id, fecha: cena.fecha, persona: 'Ana', importe: 40, concepto: cena.concepto });
      st.deudas.push({ id: 'd2', movId: cena.id, fecha: cena.fecha, persona: 'Luis', importe: 40, concepto: cena.concepto });
      mov(mes + '-03', 'ingreso', 40, '', '', 'Bizum de Ana', { pagaDeuda: 'Ana' });
    }
    mov(mes + '-02', 'gasto', 41.75, 'Alimentación', 'Supermercado', 'Mercadona');
    st.previsiones.push({ id: 'p1', mes: mes, concepto: 'Regalo cumpleaños', importe: 50, cat: 'Gastos personales', sub: 'Regalos' });
    st.debo.push({ id: 'b1', persona: 'Marta', concepto: 'Entradas del concierto', importe: 35, fecha: mes + '-01' });
    return st;
  }

  return {
    SANT: SANT, TRADE: TRADE,
    pad: pad, toISO: toISO, parseISO: parseISO, addDays: addDays, diffDays: diffDays, mesDe: mesDe, mesSig: mesSig, mesAnt: mesAnt,
    finDeMes: finDeMes, rangoMeses: rangoMeses, nombreMes: nombreMes,
    r2: r2, num: num, fmt: fmt, uid: uid, cfg: cfg,
    parteMia: parteMia, devuelto: devuelto, neto: neto, efecto: efecto, saldo: saldo,
    categoriasBase: categoriasBase, icono: icono,
    ocurrencias: ocurrencias, prevision: prevision, previsionCiclo: previsionCiclo, resumenCiclo: resumenCiclo, cicloActual: cicloActual, cicloPendiente: cicloPendiente, cicloDeNomina: cicloDeNomina, marcaCiclo: marcaCiclo, esNomina: esNomina, pagosPrevistos: pagosPrevistos, estadoPartida: estadoPartida, cierraPartida: cierraPartida, resumenPrevision: resumenPrevision, objetivoMes: objetivoMes, esMesExtra: esMesExtra, planAhorro: planAhorro,
    deudas: deudas, totalMeDeben: totalMeDeben, devolucionesPendientes: devolucionesPendientes, mesAhorro: mesAhorro, partidasSinPagar: partidasSinPagar, totalDevolPend: totalDevolPend, personasConocidas: personasConocidas, clavePersona: clavePersona,
    filaAhorro: filaAhorro, interesEstimado: interesEstimado, ahorroMes: ahorroMes, resumenAhorro: resumenAhorro, mesInicio: mesInicio,
    resumenMes: resumenMes, aplicarOps: aplicarOps, estadoEjemplo: estadoEjemplo
  };
})();
