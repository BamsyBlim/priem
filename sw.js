'use strict';
// Service worker: кэширует файлы приложения, чтобы оно открывалось без интернета.
// Сначала сеть (чтобы приходили обновления), при ошибке берём из кэша.
const CACHE = 'priem-v6';
const FILES = ['./', 'index.html', 'style.css', 'db.js', 'backup.js', 'app.js', 'lock.js', 'manifest.webmanifest', 'icon.png'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))));

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const fresh = await fetch(e.request, { cache: 'no-cache' }); // не брать устаревшую копию
      if (fresh.ok) await cache.put(e.request, fresh.clone());
      return fresh;
    } catch {
      return (await cache.match(e.request)) ?? Response.error();
    }
  })());
});
