// Offline support: try the network first (so updates arrive), fall back to the cached copy when offline.
// This only caches the app's own files. Your writing lives in the device database, not here.
const CACHE = 'draftstar-app-v21';
const SHELL = ['./', 'js/docx-import.js', 'js/sprint.js', 'js/claude-plan.js', 'index.html', 'css/app.css', 'js/app.js', 'js/db.js', 'js/model.js', 'js/util.js', 'js/ui.js', 'js/export.js', 'js/import.js', 'js/sync.js', 'js/config.js', 'js/backup.js', 'js/calendar.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // never touch Google/Drive requests
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
