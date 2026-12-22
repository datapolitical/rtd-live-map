// The page's side of the offline helper (sw.js). The helper opens the page from the phone's cache, fetches
// the next version in the background, and the new version takes over on the next open. One exception, here:
// a page whose build is over 24 hours old, opened from the cache, fetches the new version at once and
// reloads onto it right at the start, before anyone has touched anything.
//
// Kill switch: /sw-off existing on the site, or ?sw=off in the address (remembered; ?sw=on undoes it),
// unregisters the helper and empties its caches.

// Test addresses compare two ways of opening the page: "direct" (A: no service worker at all) and
// "routes" (B: a service worker whose static routes answer the page and its files without starting it).
export const OPEN_TEST = "routes";
export const OPEN_LABEL = OPEN_TEST === "routes" ? "B" : "A";

const STALE_MS = 24 * 3600 * 1000;
const OFF_KEY = "rtd-sw-off";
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

// B opens with the worker asleep, so nothing starts it (or asks it anything) until the vehicles are on the screen.
const IDLE_MARK = OPEN_TEST === "routes" ? "first-vehicles" : "tiles-loaded";

function whenIdle(fn) {
  // After the first vehicles (B) or tiles (otherwise) are in, so the helper's own fetches never share the link with the first draw.
  let done = false;
  const go = () => { if (!done) { done = true; fn(); } };
  if (performance.getEntriesByName(IDLE_MARK).length) { go(); return; }
  try {
    const observer = new PerformanceObserver((list) => { if (list.getEntries().some((e) => e.name === IDLE_MARK)) { observer.disconnect(); go(); } });
    observer.observe({ type: "mark", buffered: true });
  } catch { /* no observer: the timer below covers it */ }
  setTimeout(go, 10_000);
}

/** What the worker's install recorded about its static routes (written to a cache, so reading it never starts the worker). */
export async function routeStatus() {
  try {
    if (!(await caches.has("route-status"))) return "none recorded yet";
    const hit = await (await caches.open("route-status")).match("/route-status");
    return hit ? await hit.text() : "none recorded yet";
  } catch { return "unreadable"; }
}

async function fetchNewVersionNow(registration) {
  await registration.update().catch(() => {});
  let waiting = registration.waiting;
  if (!waiting && registration.installing) {
    const installing = registration.installing;
    waiting = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 8000);
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed") { clearTimeout(timer); resolve(registration.waiting || installing); }
        else if (installing.state === "redundant") { clearTimeout(timer); resolve(null); }
      });
    });
  }
  if (!waiting) return;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    try { sessionStorage.setItem(RELOAD_KEY, String(Date.now())); } catch { /* reload anyway */ }
    location.reload();
  });
  waiting.postMessage({ type: "skip-waiting" });
}

export function startOffline({ builtAt } = {}) {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost") return;
  const flag = new URLSearchParams(location.search).get("sw");
  try {
    if (flag === "off") localStorage.setItem(OFF_KEY, "1");
    if (flag === "on") localStorage.removeItem(OFF_KEY);
    if (localStorage.getItem(OFF_KEY)) { stopOffline(); return; }
  } catch { /* storage unavailable: carry on */ }

  // ?cold=1: a measurement load. Register nothing; an installed helper passes this load straight to the network (sw.js).
  if (new URLSearchParams(location.search).has("cold")) return;

  const stale = Number.isFinite(builtAt) && Date.now() - builtAt > STALE_MS && !!navigator.serviceWorker.controller;
  let recentlyReloaded = false;
  try { recentlyReloaded = Date.now() - Number(sessionStorage.getItem(RELOAD_KEY) || 0) < 60_000; } catch { /* ignore */ }

  const start = async () => {
    if (await killFileExists()) { stopOffline(); return; }
    const registration = await navigator.serviceWorker.register("/sw.js");
    // Static routes answer the page without the browser's own check for a newer sw.js: ask for it here, once the vehicles are drawn.
    if (OPEN_TEST === "routes") registration.update().catch(() => {});
    if (stale && !recentlyReloaded) await fetchNewVersionNow(registration);
  };
  if (stale && !recentlyReloaded) start().catch(() => {}); // old build: do not wait for the tiles
  else whenIdle(() => start().catch(() => {}));
}

/** Fetch the newest page now and switch to it (the same path an over-24-hour-old build takes at start). */
export function updateNow() {
  startOffline({ builtAt: 0 });
}
