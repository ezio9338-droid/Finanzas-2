/* Hucha · service worker: la app funciona sin conexión */
var PREFIJO = 'hucha-cati-';
var CACHE = PREFIJO + 'v30';
var ARCHIVOS = [
  './', 'index.html', 'css/app.css?v=30', 'js/core.js?v=30', 'js/vault.js?v=30', 'js/app.js?v=30',
  'manifest.webmanifest', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png'
];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ARCHIVOS.map(function (u) { return new Request(u, { cache: 'reload' }); })); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  // Solo borra cachés antiguas de ESTA app (otras apps del mismo dominio tienen las suyas).
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k.indexOf(PREFIJO) === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // Red primero (para recibir actualizaciones), caché si no hay conexión.
  // La página se pide siempre revalidando: GitHub Pages deja guardarla 10 minutos y saldría la versión anterior.
  var red = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (r) { return r.redirected ? fetch(req) : r; }) : fetch(req);
  e.respondWith(red.then(function (res) {
    var copia = res.clone();
    caches.open(CACHE).then(function (c) { c.put(req, copia); });
    return res;
  }).catch(function () {
    return caches.open(CACHE).then(function (c) {
      return c.match(req).then(function (r) { return r || c.match('index.html'); });
    });
  }));
});
