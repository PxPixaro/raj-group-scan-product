/* Offline app shell. Bump VERSION when shipping new files. Large engines (vendor/, models/) are cached the first time they are used,
   or all at once via Settings -> "Prepare offline use". Nothing is uploaded anywhere. */
const VERSION = 'rg-scan-v10';
const SHELL = ['./', 'index.html', 'manifest.json', 'css/app.css', 'js/core.js', 'js/db.js', 'js/exporter.js', 'js/detector.js', 'js/ocr.js', 'js/camera.js', 'js/training.js', 'js/app.js', 'assets/raj-group-logo.png', 'assets/icons/icon-192.png', 'vendor/exceljs.min.js', 'templates/product-master-template.csv'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  const heavy = /\/(vendor|models)\//.test(u.pathname);
  e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(r, { ignoreSearch: true });
    if (heavy && hit) return hit;                                   // cache-first for big engines
    try { const res = await fetch(r); if (res.ok) c.put(r, res.clone()); return res; }   // network-first for app files, so updates show up immediately
    catch (e) { if (hit) return hit; throw e; }                                   // offline: fall back to cache
  }));
});
