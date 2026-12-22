// The site has no offline helper (service worker) any more. This file only does two small jobs:
//
//  - retireOldWorker(): a phone that opened the site before may still hold the old helper and its caches. Remove them,
//    quietly, after the first vehicles are drawn: no reload, nothing on screen changes. (/sw.js does the same from the
//    worker's side for browsers that recheck it; see that file.)
//  - updateNow(): a page that can no longer read the relay (another schema version) asks the server whether there is
//    another build and reloads onto it, at most once a minute.

const RELOAD_KEY = "rtd-sw-reloaded-at"; // the name an earlier version used for the same once-a-minute note
// The caches the old helper kept (the worker's own file, /sw.js, deletes every cache of this site).
const OLD_CACHES = /^(assets|tiles|pages-|route-status)/;
const LEFTOVER_KEYS = ["rtd-sw-off", "rtd-sw-on", "rtd-sw-reloaded-at"];

let present = false; // an old helper was found and not yet removed
/** For Copy debug info: "none", or "old one still present" until it has been removed. */
export const offlineHelperState = () => (present ? "old one still present" : "none");

let started = false;
/** Remove an old helper and its caches, if this phone has them. Never throws. Safe to call more than once. */
export async function retireOldWorker() {
  if (started) return;
  started = true;
  try {
    if (!("serviceWorker" in navigator)) return;
    const registrations = await navigator.serviceWorker.getRegistrations();
    const names = (await caches.keys()).filter((name) => OLD_CACHES.test(name));
    present = registrations.length > 0 || names.length > 0;
    for (const registration of registrations) await registration.unregister();
    for (const name of names) await caches.delete(name);
    present = false;
    try { for (const key of LEFTOVER_KEYS) if (key !== RELOAD_KEY) localStorage.removeItem(key); } catch { /* storage unavailable */ }
  } catch { /* nothing to remove, or the browser refused: the next open tries again */ }
}

/** Runs once, after the first vehicles are drawn (or after 15 s if there are none to draw: a quiet night). */
export function retireOldWorkerWhenIdle() {
  try { present = !!navigator.serviceWorker?.controller; } catch { present = false; }
  const go = () => { retireOldWorker(); };
  try {
    if (performance.getEntriesByName("first-vehicles").length) { setTimeout(go, 0); return; }
  } catch { /* no performance entries: the timer covers it */ }
  try {
    const observer = new PerformanceObserver((list) => { if (list.getEntries().some((e) => e.name === "first-vehicles")) { observer.disconnect(); setTimeout(go, 0); } });
    observer.observe({ type: "mark", buffered: true });
  } catch { /* no observer: the timer below covers it */ }
  setTimeout(go, 15_000);
}

/** Switch to the newest page now, if the server has another build (at most once a minute). */
export async function updateNow() {
  try {
    const meta = document.querySelector('meta[name="build-info"]');
    const commit = (meta?.content || "").split(";")[0];
    if (!commit || commit === "dev") return;
    if (Date.now() - Number(sessionStorage.getItem(RELOAD_KEY) || 0) < 60_000) return;
    const res = await fetch("/", { cache: "no-store" });
    if (!res.ok || (await res.text()).includes(commit)) return; // already the newest
    sessionStorage.setItem(RELOAD_KEY, String(Date.now())); // without the note it could reload forever
    location.reload();
  } catch { /* offline or storage unavailable: stay on this page */ }
}
