/* The offline copy, switched off: scripts/build-offline.mjs puts this at /sw.js when OFFLINE_COPY=off. A phone that has
   the worker asks for /sw.js each time it opens the guide, gets this one, and is left with no copy and no worker. Picks
   aren't touched: they were never in either. */
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('vg-')) await caches.delete(name);
    await self.registration.unregister();
  })());
});
