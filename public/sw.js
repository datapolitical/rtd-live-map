// The offline helper. It makes the page open from the phone's own cache and keeps the next version
// ready in the background.
//
//  - Install (a new sw.js appeared: the browser checks for one on every open): fetch the new index.html
//    (network, no-cache) and only those fingerprinted files not already cached, all or nothing.
//  - The new version waits. It takes over on the next open, once the page using the old one is gone;
//    nothing reloads under a rider. (offline.mjs can ask it to take over at once for a build over 24 h old.)
//  - Pages and fingerprinted files come from the cache. Map tiles (/tiles/img/) are cached too: stale while revalidate,
//    the last 300 only, through the browser's normal HTTP cache so the tiles' cache headers are honoured.
//  - Zoom 16 tiles are read out of big archives by range request, which browsers do not reuse from their HTTP cache.
//    The page asks this helper for /tiles16/<style>/<archive>/<offset>/<length> instead; the helper makes the range
//    request once and keeps the tile's bytes under that address (the last 300 only), so a repeat visit is a cache hit.
//  - ?cold=1 in the address: that page and everything it requests bypass this helper's caches (see goStraight).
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
const TILES16 = "tiles16";
const TILE16_PATH = "/tiles16/";
const TILE_PATH = "/tiles/img/"; // our own loose tiles (the zoom 16 archives are range requests: not ours)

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

// ?cold=1 is the test door: a load with it, and everything that load requests, goes straight to the network
// with no cache of any kind, so a run measures what a first-time visitor gets. Nothing is unregistered or emptied.
const isColdUrl = (text) => /[?&]cold=1(?:&|#|$)/.test(text || "");
// Which side answered, for the page's own checks (scripts/webkit-check.mjs reads it from the responses).
function tag(res, source) {
  if (res.type !== "basic" && res.type !== "default") return res;
  const headers = new Headers(res.headers);
  headers.set("x-rtd-source", source);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
const goStraight = (request) => straight(request).then((res) => tag(res, "network"));
const straight = (request) => fetch(request.mode === "navigate" ? request.url : new Request(request, { cache: "no-store" }), request.mode === "navigate" ? { cache: "no-store" } : undefined);

// A request's referrer is often just "about:client" inside a worker, so the page that made it is looked up
// by its client id (remembered, so only the first request of a page pays for the lookup).
const coldClients = new Map();
let coldSeen = false;
let coldUntil = 0; // a cold navigation was just answered: requests that cannot be tied to a page count as its own for a while
const COLD_WINDOW_MS = 30_000;
async function fromColdPage(event) {
  if (isColdUrl(event.request.referrer)) return true;
  const id = event.clientId;
  if (id && coldClients.has(id)) return coldClients.get(id);
  let known = false;
  let cold = false;
  try {
    const client = id ? await self.clients.get(id) : null;
    if (client && client.url) { known = true; cold = isColdUrl(client.url); }
  } catch { /* unknown */ }
  // Some engines name no client for a module's request, or still give the page's previous address while it
  // navigates: right after a cold navigation, those count as cold too (this door is for measuring only).
  if (!known) return Date.now() < coldUntil;
  if (cold) coldSeen = true;
  coldClients.set(id, cold);
  return cold || Date.now() < coldUntil;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (url.pathname === "/live" || url.pathname.startsWith("/live/") || url.pathname.startsWith("/sw")) return; // the relay and our own files: never ours
    if (url.pathname.startsWith(TILE16_PATH)) { event.respondWith(tile16(event, url)); return; }
    if (isColdUrl(url.search)) {
      coldSeen = true;
      coldUntil = Date.now() + COLD_WINDOW_MS;
      if (event.resultingClientId) coldClients.set(event.resultingClientId, true);
      event.respondWith(goStraight(request));
      return;
    }
    if (request.mode === "navigate" && url.pathname === "/") event.respondWith(page(request));
    else if (url.pathname.startsWith(TILE_PATH)) event.respondWith(tile(event, request));
    else if (FINGERPRINTED.has(url.pathname)) event.respondWith(fromColdPage(event).then((cold) => (cold ? goStraight(request) : asset(request, url))));
    else if (coldSeen) event.respondWith(fromColdPage(event).then((cold) => (cold ? goStraight(request) : fetch(request))));
    return;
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
  if (await fromColdPage(event)) return fetch(request, { cache: "no-store" });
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

// Zoom 16: /tiles16/<style>/<archive>/<offset>/<length>[?nocache=1] answers with that tile's bytes. The archive is read
// by one range request; the bytes are kept under the synthetic address. ?nocache=1 (or a ?cold=1 page) skips the saved
// copy and the browser's cache, but still saves what it fetched. Anything unexpected answers 502 and the page reads the
// range itself.
async function tile16(event, url) {
  const [style, file, off, len] = url.pathname.slice(TILE16_PATH.length).split("/");
  const offset = Number(off), length = Number(len);
  if (!/^[a-z]+$/.test(style || "") || !/^[\w.-]+$/.test(file || "") || !(offset >= 0) || !(length > 0) || length > 4e6) return new Response(null, { status: 502 });
  const key = url.origin + url.pathname;
  const direct = url.searchParams.has("nocache") || (await fromColdPage(event));
  const cache = await caches.open(TILES16);
  if (!direct) {
    const hit = await cache.match(key);
    if (hit) { stats.tileFromCache++; return hit; }
  }
  stats.tileFromNetwork++;
  let res;
  try {
    res = await fetch(`/tiles/pm/${style}/${file}`, { cache: direct ? "no-store" : "default", headers: { range: `bytes=${offset}-${offset + length - 1}` } });
  } catch { return new Response(null, { status: 502 }); }
  if (res.status !== 206 && res.status !== 200) return new Response(null, { status: 502 });
  const buf = await res.arrayBuffer();
  const bytes = res.status === 206 ? buf : buf.slice(offset, offset + length);
  if (bytes.byteLength !== length) return new Response(null, { status: 502 });
  const make = (source) => new Response(bytes, { status: 200, headers: { "content-type": "image/webp", "x-rtd-tile16": "1", "x-rtd-source": source } });
  await cache.delete(key); // re-adding moves it to the end, so the oldest are dropped first
  await cache.put(key, make("cache"));
  event.waitUntil((async () => {
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - TILE_CAP))) await cache.delete(old);
  })());
  return make("network");
}
