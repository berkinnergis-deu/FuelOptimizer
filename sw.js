/* Keeps the app usable without a connection. Prices are never cached here. */
const NAME = 'fueloptimizer-v3';
const FILES = ['./', 'index.html', 'style.css', 'i18n.js', 'core.js', 'app.js', 'manifest.webmanifest', 'font-latin.woff2', 'font-latin-ext.woff2', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('fueloptimizer-') && n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(NAME).then(x => x.put(e.request, c))); } return r; })
    .catch(() => caches.open(NAME).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || Response.error())));
});
