// DO NOT DELETE THIS FILE.
//
// The site has no offline helper any more, but phones that opened it before still have the old one installed, with its
// saved pages and files. Browsers keep checking exactly this address (/sw.js, served with Cache-Control: no-cache, see
// scripts/build.mjs) to update a worker they already hold. This version has no fetch handler, so it never touches a
// request: once installed it takes over from the old one at once, deletes the caches the old one left (caches belong to
// this site only) and unregisters itself. Without this file those phones would keep the old helper, and what it saved,
// for good. The page does the same thing quietly after the first vehicles are drawn (public/offline.mjs).
self.addEventListener("install", () => { self.skipWaiting(); });

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try { for (const name of await caches.keys()) await caches.delete(name); } catch { /* nothing to delete */ }
    try { await self.registration.unregister(); } catch { /* already gone */ }
  })());
});
