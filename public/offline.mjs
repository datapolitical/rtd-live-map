// The page's side of the offline helper (sw.js). The helper is OFF unless the person turned it on (the gear
// menu's "Keep a copy on this device", or ?sw=on). Switched on, it opens the page from the server every time and
// falls back to the phone's saved copy without a connection. Switched off (the default), the page removes any
// helper an earlier visit left, with its caches, and registers nothing. Here: a page whose build is over 24 hours old, or
// one that can no longer read the relay (updateNow), asks the server whether there is another build and
// reloads onto it, at most once a minute.
//
// Kill switch: /sw-off existing on the site, or ?sw=off in the address (?sw=on turns it on and remembers that),
// unregisters the helper and empties its caches.

const STALE_MS = 24 * 3600 * 1000;
// Set only when the person turns the saved copy on. The old setting (rtd-sw-off) was only ever written for "off", so
// "never chose" and "chose on" looked the same; it is not read any more.
const ON_KEY = "rtd-sw-on";
const HELPER_CACHE = /^(assets|tiles|pages-)/;
const RELOAD_KEY = "rtd-sw-reloaded-at";

export async function stopOffline() {
  try {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
    for (const name of await caches.keys()) await caches.delete(name);
  } catch { /* nothing to remove */ }
}

// An earlier visit may have left the helper (it used to be on for everybody): remove it, only if there is one.
async function removeLeftovers() {
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    const names = await caches.keys();
    if (!registrations.length && !names.some((n) => HELPER_CACHE.test(n))) return;
  } catch { return; }
  await stopOffline();
}

// A real /sw-off file is not an HTML page (a host that answers every unknown path with the page does not count).
async function killFileExists() {
  try {
    const res = await fetch("/sw-off", { cache: "no-store" });
    return res.ok && !/text\/html/i.test(res.headers.get("content-type") || "");
  } catch { return false; }
}

function whenIdle(fn) {
  // After the first tiles are in, so the helper's own fetches never share the link with the first draw.
  let done = false;
  const go = () => { if (!done) { done = true; fn(); } };
  if (performance.getEntriesByName("tiles-loaded").length) { go(); return; }
  try {
    const observer = new PerformanceObserver((list) => { if (list.getEntries().some((e) => e.name === "tiles-loaded")) { observer.disconnect(); go(); } });
    observer.observe({ type: "mark", buffered: true });
  } catch { /* no observer: the timer below covers it */ }
  setTimeout(go, 10_000);
}

let commit = null; // the build this page is

async function reloadIfNewer() {
  if (!commit) return;
  const res = await fetch("/", { cache: "no-store" });
  if (!res.ok || (await res.text()).includes(commit)) return; // already the newest
  try { sessionStorage.setItem(RELOAD_KEY, String(Date.now())); } catch { return; } // without the note it could reload forever
  location.reload();
}

export function startOffline({ builtAt, commit: build } = {}) {
  if (build) commit = build;
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost") return;
  const flag = new URLSearchParams(location.search).get("sw");
  try {
    if (flag === "off") { localStorage.removeItem(ON_KEY); stopOffline(); return; }
    if (flag === "on") localStorage.setItem(ON_KEY, "1");
  } catch { /* storage unavailable: the helper stays off */ }
  if (!offlineOn()) { whenIdle(() => removeLeftovers()); return; } // not chosen: no helper, and none left from before

  // ?cold=1: a measurement load. Register nothing; an installed helper passes this load straight to the network (sw.js).
  if (new URLSearchParams(location.search).has("cold")) return;

  const stale = Number.isFinite(builtAt) && Date.now() - builtAt > STALE_MS && !!navigator.serviceWorker.controller;
  let recentlyReloaded = false;
  try { recentlyReloaded = Date.now() - Number(sessionStorage.getItem(RELOAD_KEY) || 0) < 60_000; } catch { /* ignore */ }

  const start = async () => {
    if (await killFileExists()) { stopOffline(); return; }
    if (!offlineOn()) return; // switched off in the gear menu while this was waiting
    await navigator.serviceWorker.register("/sw.js");
    if (stale && !recentlyReloaded) await reloadIfNewer();
  };
  if (stale && !recentlyReloaded) start().catch(() => {}); // old build: do not wait for the tiles
  else whenIdle(() => start().catch(() => {}));
}

/** Whether this browser can run the helper, and whether the rider has turned it on (the checkbox in the gear menu). */
export const offlineSupported = () => "serviceWorker" in navigator;
export function offlineOn() {
  try { return localStorage.getItem(ON_KEY) === "1"; } catch { return false; }
}

/** The gear menu's switch: remembered on this phone, the same setting as ?sw=off and ?sw=on. */
export async function setOffline(on) {
  try {
    if (on) localStorage.setItem(ON_KEY, "1"); else localStorage.removeItem(ON_KEY);
  } catch { /* storage unavailable: applies to this visit only */ }
  if (!on) { await stopOffline(); return; }
  if (await killFileExists()) return;
  await navigator.serviceWorker.register("/sw.js").catch(() => {});
}

/** Switch to the newest page now, if the server has another build (the same path an over-24-hour-old build takes at start). */
export function updateNow() {
  startOffline({ builtAt: 0 });
}
