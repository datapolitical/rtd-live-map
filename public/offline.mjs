// The page's side of the offline helper (sw.js). The page opens from the network first (static routing, see
// sw.js) and the phone's saved copy is only the fallback. A browser without static routing gets no helper, unless
// the rider turned the saved copy on (ON_KEY), which registers it as /sw.js?saved=1 and opens slower. Here: a page whose build is over 24 hours old, or
// one that can no longer read the relay (updateNow), asks the server whether there is another build and
// reloads onto it, at most once a minute.
//
// Kill switch: /sw-off existing on the site, or ?sw=off in the address (remembered; ?sw=on undoes it),
// unregisters the helper and empties its caches.

const STALE_MS = 24 * 3600 * 1000;
const OFF_KEY = "rtd-sw-off";
const ON_KEY = "rtd-sw-on"; // the rider turned the saved copy on (the gear menu or ?sw=on)
const RELOAD_KEY = "rtd-sw-reloaded-at";

export async function stopOffline() {
  try {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
    for (const name of await caches.keys()) await caches.delete(name);
  } catch { /* nothing to remove */ }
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
    if (flag === "off") localStorage.setItem(OFF_KEY, "1");
    if (flag === "on") { localStorage.removeItem(OFF_KEY); localStorage.setItem(ON_KEY, "1"); }
    if (localStorage.getItem(OFF_KEY)) { stopOffline(); return; }
  } catch { /* storage unavailable: carry on */ }

  // ?cold=1: a measurement load. Register nothing; an installed helper passes this load straight to the network (sw.js).
  if (new URLSearchParams(location.search).has("cold")) return;

  const stale = Number.isFinite(builtAt) && Date.now() - builtAt > STALE_MS && !!navigator.serviceWorker.controller;
  let recentlyReloaded = false;
  try { recentlyReloaded = Date.now() - Number(sessionStorage.getItem(RELOAD_KEY) || 0) < 60_000; } catch { /* ignore */ }

  const start = async () => {
    if (await killFileExists()) { stopOffline(); return; }
    if (!offlineOn()) return; // switched off in the gear menu while this was waiting
    // This browser said it cannot route by itself (sw.js left that note): no helper, unless it was asked for.
    const status = await routeStatus();
    if (status && status.registered === false && !explicitOn()) { await removeHelper(); return; }
    await registerHelper();
    if (stale && !recentlyReloaded) await reloadIfNewer();
  };
  if (stale && !recentlyReloaded) start().catch(() => {}); // old build: do not wait for the tiles
  else whenIdle(() => start().catch(() => {}));
}

const explicitOn = () => { try { return !!localStorage.getItem(ON_KEY); } catch { return false; } };
const registerHelper = () => navigator.serviceWorker.register(explicitOn() ? "/sw.js?saved=1" : "/sw.js");
async function removeHelper() {
  try { for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister(); } catch { /* nothing to remove */ }
}

/** What the helper's last install found out about static routing: { addRoutes, urlPattern, registered, error?, explicit, commit }, or null (never installed). */
export async function routeStatus() {
  try {
    const res = await (await caches.open("route-status")).match("/route-status");
    return res ? await res.json() : null;
  } catch { return null; }
}

/** Whether the saved copy is on: left on, and either routed by the browser or asked for. A browser without routing starts with it off. */
export async function savedCopyOn() {
  if (!offlineOn()) return false;
  const status = await routeStatus();
  return !(status && status.registered === false) || explicitOn();
}

/** Whether this browser can run the helper, and whether the rider has left it on (the checkbox in the gear menu). */
export const offlineSupported = () => "serviceWorker" in navigator;
export function offlineOn() {
  try { return !localStorage.getItem(OFF_KEY); } catch { return true; }
}

/** The gear menu's switch: remembered on this phone, the same setting as ?sw=off and ?sw=on. */
export async function setOffline(on) {
  try {
    if (on) localStorage.removeItem(OFF_KEY); else localStorage.setItem(OFF_KEY, "1");
  } catch { /* storage unavailable: applies to this visit only */ }
  if (!on) { try { localStorage.removeItem(ON_KEY); } catch { /* ignore */ } await stopOffline(); return; }
  try { localStorage.setItem(ON_KEY, "1"); } catch { /* applies to this visit only */ }
  if (await killFileExists()) return;
  await registerHelper().catch(() => {});
}

/** Switch to the newest page now, if the server has another build (the same path an over-24-hour-old build takes at start). */
export function updateNow() {
  startOffline({ builtAt: 0 });
}
