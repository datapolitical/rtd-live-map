// The offline helper. It makes the page open from the phone's own cache and keeps the next version
// ready in the background.
//
//  - Install (a new sw.js appeared: the browser checks for one on every open): fetch the new index.html
//    (network, no-cache) and only those fingerprinted files not already cached, all or nothing.
//  - The new version waits. It takes over on the next open, once the page using the old one is gone;
//    nothing reloads under a rider. (offline.mjs can ask it to take over at once for a build over 24 h old.)
//  - Pages and fingerprinted files come from the cache. Map tiles are cached too: stale while revalidate,
//    the last 300 only, through the browser's normal HTTP cache so OSM's cache headers are honoured.
//  - ?cold=1 in the address: that page and everything it requests is left to the browser (see below).
//  - It never touches /live/ (the relay: WebSocket and everything else), its own files, or any other request.
//
// build.mjs fills in the line marked @build with this deploy's commit and its fingerprinted files.
const BUILD = { commit: "dev", files: [] }; // @build
const ASSETS = "assets";
const TILES = "tiles";
const PAGES = `pages-${BUILD.commit}`;
const TILE_CAP = 300;
const FINGERPRINTED = new Set(BUILD.files);
const stats = { tileFromCache: 0, tileFromNetwork: 0, since: Date.now() }; // for the page's debug copy
const TILE_HOST = /^[abc]\.tile\.openstreetmap\.org$/;

self.addEventListener("install", (event) => {
  event.waitUntil(prepare());
});

async function prepare() {
  const assets = await caches.open(ASSETS);
  const missing = [];
  for (const file of BUILD.files) if (!(await assets.match(file))) missing.push(file);
  await Promise.all(missing.map(async (file) => {
    const res = await fetch(file);
    if (!res.ok) throw new Error(`${file}: ${res.status}`);
    await assets.put(file, res);
  }));
  const page = await fetch("/", { cache: "no-cache" });
  if (!page.ok) throw new Error(`page: ${page.status}`);
  // The page must be the one this worker was built with; otherwise a deploy was caught half done: stay on the old version.
  if (BUILD.commit !== "dev" && !(await page.clone().text()).includes(BUILD.commit)) throw new Error("page is another deploy");
  await (await caches.open(PAGES)).put("/", page);
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // Nothing is fetched on a page's behalf before the worker answers: its saved copy is served first.
    await self.registration?.navigationPreload?.disable?.();
    for (const name of await caches.keys()) if (name.startsWith("pages-") && name !== PAGES) await caches.delete(name);
    const assets = await caches.open(ASSETS);
    for (const request of await assets.keys()) if (!FINGERPRINTED.has(new URL(request.url).pathname)) await assets.delete(request);
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "stats" && event.ports && event.ports[0]) { event.ports[0].postMessage(stats); return; }
  if (event.data && event.data.type === "skip-waiting") {
    event.waitUntil(self.skipWaiting().then(() => self.clients.claim()));
  }
});

// ?cold=1 is the test door: a load with it, and everything that load requests, is not answered by this helper at
// all. The browser fetches it itself, so the page's resource timing shows the real transfer (an answer made here, even
// a straight pass to the network, reports 0 ms and no transfer in WebKit, so it could not be told from a cache hit).
// Asset requests are redirected to the same file with a throwaway query to get past the HTTP cache. Nothing is unregistered or emptied.
const isColdUrl = (text) => /[?&]cold=1(?:&|#|$)/.test(text || "");
const coldClients = new Set(); // page ids that began with a cold navigation
let coldUntil = 0; // a cold navigation was just seen: requests that cannot be tied to a page count as its own for a while
const COLD_WINDOW_MS = 30_000;
let coldCounter = 0;
// Decided at once (a worker must call respondWith before its handler returns), so no client lookup is waited for.
function coldRequest(event, url) {
  if (isColdUrl(event.request.referrer)) return true;
  if (event.clientId && coldClients.has(event.clientId)) return true;
  return Date.now() < coldUntil;
}
// Which side answered, for the page's own checks (scripts/webkit-check.mjs reads it from the responses).
function tag(res, source) {
  if (res.type !== "basic" && res.type !== "default") return res;
  const headers = new Headers(res.headers);
  headers.set("x-rtd-source", source);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (url.pathname === "/live" || url.pathname.startsWith("/live/") || url.pathname.startsWith("/sw")) return; // the relay and our own files: never ours
    if (request.mode === "navigate" && isColdUrl(url.search)) {
      coldUntil = Date.now() + COLD_WINDOW_MS;
      if (event.resultingClientId) coldClients.add(event.resultingClientId);
      return;
    }
    if (url.searchParams.has("coldbust")) return; // already sent round: this fetch is the browser's own, straight to the network
    if (isColdUrl(url.search) || coldRequest(event, url)) {
      // Sent to the same file under a new query, so the browser's own HTTP cache cannot answer it; the redirect's
      // target is fetched by the browser itself, which is what keeps its resource timing honest.
      if (request.mode !== "navigate") { url.searchParams.set("coldbust", `${Date.now()}${++coldCounter}`); event.respondWith(Response.redirect(url.href, 302)); }
      return;
    }
    if (request.mode === "navigate" && url.pathname === "/") event.respondWith(page(request));
    else if (FINGERPRINTED.has(url.pathname)) event.respondWith(asset(request, url));
    return;
  }
  if (url.protocol === "https:" && TILE_HOST.test(url.hostname)) {
    if (coldRequest(event, url)) return;
    event.respondWith(tile(event, request));
  }
});

async function page(request) {
  const hit = await (await caches.open(PAGES)).match("/");
  return hit ? tag(hit, "cache") : tag(await fetch(request), "network");
}

async function asset(request, url) {
  const hit = await (await caches.open(ASSETS)).match(url.pathname);
  return hit ? tag(hit, "cache") : tag(await fetch(request), "network");
}

// Ported from the system map's worker (keep): a redirected answer cannot be replayed to a page later, an opaque
// one cannot be checked, and only a whole 200 is worth keeping.
function keepable(res) {
  return !!res && res.status === 200 && !res.redirected && ["basic", "cors", "default"].includes(res.type);
}

async function tile(event, request) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(request.url);
  const refresh = fetch(request).then(async (res) => {
    if (keepable(res)) {
      await cache.delete(request.url); // re-adding moves it to the end, so the oldest are dropped first
      await cache.put(request.url, res.clone());
      const keys = await cache.keys();
      for (const old of keys.slice(0, Math.max(0, keys.length - TILE_CAP))) await cache.delete(old);
    }
    return res;
  });
  if (hit) {
    stats.tileFromCache++;
    event.waitUntil(refresh.catch(() => {}));
    return hit;
  }
  stats.tileFromNetwork++;
  return refresh;
}
