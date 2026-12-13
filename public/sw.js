// Service worker : met en cache le mode hors connexion, les fiches réflexes et la dernière liste d'évacuation consultée.
'use strict';
const CACHE = 'hu-v1';
const PRECACHE = ['/static/app.css', '/static/app.js', '/static/hors-ligne.html', '/static/hors-ligne.js', '/static/logo.png', '/static/mention-information.html', '/static/imprimer.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE))); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/evenements')) return;
  // Pages consultables hors connexion : réseau d'abord, cache en secours.
  const aGarder = url.pathname.startsWith('/static/') || /\/pc\/\d+\/(evacuation|fiches)$/.test(url.pathname) || /\/api\/dispositif\/\d+\/contexte$/.test(url.pathname);
  if (!aGarder) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copie = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copie)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: url.pathname === '/static/hors-ligne.html' })));
});
