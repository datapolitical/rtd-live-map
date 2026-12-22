// The offline helper: the page opens from the network first, and the phone's saved copy is only the fallback.
//
//  - Static routing (InstallEvent.addRoutes) is what keeps this helper out of the way. Without it a browser must
//    start the worker (1 to 2 s on a phone) before any page it controls, even to say "go to the network".
//    With it the browser decides by itself, and the worker runs only for the page itself (see routeRules).
//  - The page ("/"): source "race-network-and-fetch-handler". The browser asks the network and, at the same time,
//    this worker's fetch handler. The handler (page below) answers with the saved page only when the network
//    fails, answers with an error status, or has not answered after PAGE_WAIT_MS. The network answer wins whenever
//    it is good and arrives first, so a good connection always shows the current version.
//  - Fingerprinted files (their names change with their content): straight from the cache, a miss goes to the
//    network. Map tiles: from the cache when kept before, else the network. The relay (/live/), the zoom 16
//    archives (range requests), this worker's own files and everything else: the network, no worker start.
//  - A browser without static routing (or one that refuses these rules) gets no worker: it removes itself at
//    activation, unless the rider turned the saved copy on in the gear menu (registered as /sw.js?saved=1). Then
//    this worker's fetch handler answers everything, as it did before static routing (slower to open).
//  - Install (a new sw.js appeared: the browser checks for one on every open): fetch the new index.html
//    (network, no-cache) and only those fingerprinted files not already cached, all or nothing.
//  - The new version takes over as soon as it is installed. It never reloads a page. The old build's files stay
//    until the next open, for a page that is still loading them.
//  - ?cold=1 in the address: the page request goes to the network. With static routing the files that load
//    comes from the cache all the same (see the note by routeRules); a cold measurement needs a fresh profile.
//  - It never touches /live/ (the relay: WebSocket and everything else) or its own files.
//
// build.mjs fills in the line marked @build with this deploy's commit and its fingerprinted files.
const BUILD = { commit: "dev", files: [] }; // @build
const ASSETS = "assets";
const TILES = "tiles";
const PAGES = `pages-${BUILD.commit}`;
const TILE_CAP = 300;
const ROUTE_STATUS = "route-status";
const SLOW_HOLD_MS = 20_000; // the longest a next-version download waits for a slow page's first vehicles
const PAGE_WAIT_MS = 700; // how long the network has before the saved page is used (a good link brings the 3 KB page well inside it)
const EXPLICIT = new URL(self.location.href).searchParams.has("saved"); // registered by the rider turning the saved copy on
const NO_ROUTES_TEST = new URL(self.location.href).searchParams.has("noroutes"); // lets a check play a browser without static routing
const FINGERPRINTED = new Set(BUILD.files);
const HASHED = /\.[0-9a-f]{8}\.(?:m?js|css)$/; // a fingerprinted name of any build
const stats = { tileFromCache: 0, tileFromNetwork: 0, since: Date.now() }; // for the page's debug copy
const TILE_PATH = "/tiles/img/"; // our own loose tiles (the zoom 16 archives are range requests: not ours)

self.addEventListener("install", (event) => {
  event.waitUntil(install(event));
});

// addRoutes is called before anything is awaited: the browser only accepts it while the install event is being dispatched.
async function install(event) {
  const status = await addRoutes(event);
  // No static routing and the rider did not ask for the saved copy: nothing to prepare, activate removes this worker.
  if (!status.registered && !EXPLICIT) { await self.skipWaiting(); return; }
  await prepare();
  await self.skipWaiting();
}

// The rules the browser applies by itself. The first that matches wins.
//  1. the app page (GET navigation to "/", no query): the network races this worker's fetch handler (see the header)
//  2. the relay, this worker's files and the zoom 16 archives (range requests): the network
//  3. loose map tiles: a copy kept earlier, else the network
//  4. fingerprinted files: this build's (or an older kept build's) copy, else the network
//  5. everything else: the network
// A cache miss in 3 and 4 falls through to the network, so the rules are safe before the caches are filled.
// Known and accepted: with these rules ?cold=1 no longer bypasses the file and tile caches (the rule answers before
// the fetch handler can see the flag); the page request itself still goes to the network because of its query.
// Tiles are no longer added to the saved copy while this routing is on (only this worker could add them); the loose
// tiles are cached by the browser for a year (immutable), and the ones kept earlier stay readable.
function routeRules() {
  const here = self.location.href;
  const pattern = (init) => new URLPattern({ ...init, baseURL: here });
  return [
    { condition: { urlPattern: pattern({ pathname: "/", search: "" }), requestMode: "navigate", requestMethod: "GET" }, source: "race-network-and-fetch-handler" },
    { condition: { urlPattern: pattern({ pathname: "/live*" }) }, source: "network" },
    { condition: { urlPattern: pattern({ pathname: "/sw*" }) }, source: "network" },
    { condition: { urlPattern: pattern({ pathname: "/tiles/pm/*" }) }, source: "network" },
    { condition: { urlPattern: pattern({ pathname: `${TILE_PATH}*` }), requestMethod: "GET" }, source: { cacheName: TILES } },
    // Browsers refuse regular expressions in these patterns, so "a name with a fingerprint" is written as two dots
    // (map.1a2b3c4d.js). Anything else that happens to have two dots is a cache miss, which goes to the network.
    { condition: { urlPattern: pattern({ pathname: "/*.*.*" }), requestMethod: "GET" }, source: { cacheName: ASSETS } },
    { condition: { urlPattern: pattern({}) }, source: "network" }
  ];
}

async function addRoutes(event) {
  const status = { commit: BUILD.commit, explicit: EXPLICIT, addRoutes: typeof event.addRoutes === "function" && !NO_ROUTES_TEST, urlPattern: typeof URLPattern === "function", registered: false };
  try {
    if (status.addRoutes && status.urlPattern) {
      await event.addRoutes(routeRules());
      status.registered = true;
    }
  } catch (error) {
    status.error = String((error && error.message) || error).slice(0, 200);
  }
  // Left for the page to read straight from the cache (the page never messages this worker while it opens).
  try { await (await caches.open(ROUTE_STATUS)).put("/route-status", new Response(JSON.stringify(status))); } catch { /* informational only */ }
  return status;
}

// The page was answered from the saved copy because the network was late: the phone's link is poor, so a next-version
// download (this install) waits until that page has drawn its first vehicles (the page leaves a note, map.js) or SLOW_HOLD_MS.
const markSlowOpen = async () => { try { await (await caches.open(ROUTE_STATUS)).put("/slow-open", new Response(String(Date.now()))); } catch { /* informational */ } };
async function holdForSlowPage() {
  const cache = await caches.open(ROUTE_STATUS);
  const note = async (name) => { const res = await cache.match(name); return res ? Number(await res.text()) || 0 : 0; };
  const opened = await note("/slow-open");
  while (opened && Date.now() - opened < SLOW_HOLD_MS) {
    if ((await note("/first-vehicles")) >= opened) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

async function prepare() {
  await holdForSlowPage();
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
  // The saved copy says so in its own head, so the page can tell it was opened from the saved copy (debug info).
  // The tile index preload is switched off in the saved copy too: a page opened from it is a slow page, which fetches the index later (early-map.js).
  const html = (await page.text()).replace("<head>", '<head><meta name="rtd-source" content="saved">').replace(/<link rel="preload"([^>]*data-tile-index)/g, '<link rel="held"$1');
  await (await caches.open(PAGES)).put("/", new Response(html, { status: 200, headers: { "content-type": page.headers.get("content-type") || "text/html; charset=utf-8" } }));
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // The worker asks for the page itself (see page), so the browser must not fetch it a second time.
    await self.registration?.navigationPreload?.disable?.();
    const status = await (async () => { try { return await (await (await caches.open(ROUTE_STATUS)).match("/route-status")).json(); } catch { return {}; } })();
    if (!status.registered && !EXPLICIT) {
      // This browser cannot route by itself and the saved copy was not asked for: the worker would only slow every open.
      for (const name of await caches.keys()) if (name !== ROUTE_STATUS) await caches.delete(name);
      await self.registration.unregister();
      return;
    }
    for (const name of await caches.keys()) if (name.startsWith("pages-") && name !== PAGES) await caches.delete(name);
  })());
});

// Older builds' files are dropped on the first open after this version took over, not when it takes over:
// a page of the old build may still be loading them then, and the server no longer has them.
let pruned = false;
async function prune() {
  if (pruned) return;
  pruned = true;
  const assets = await caches.open(ASSETS);
  for (const request of await assets.keys()) if (!FINGERPRINTED.has(new URL(request.url).pathname)) await assets.delete(request);
}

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
    if (isColdUrl(url.search)) {
      coldSeen = true;
      coldUntil = Date.now() + COLD_WINDOW_MS;
      if (event.resultingClientId) coldClients.set(event.resultingClientId, true);
      event.respondWith(goStraight(request));
      return;
    }
    if (request.mode === "navigate" && url.pathname === "/") { event.respondWith(page(request, event)); event.waitUntil(prune()); }
    else if (url.pathname.startsWith(TILE_PATH)) event.respondWith(tile(event, request));
    else if (FINGERPRINTED.has(url.pathname) || HASHED.test(url.pathname)) event.respondWith(fromColdPage(event).then((cold) => (cold ? goStraight(request) : asset(request, url))));
    else if (coldSeen) event.respondWith(fromColdPage(event).then((cold) => (cold ? goStraight(request) : fetch(request))));
    return;
  }
});

// The saved page answers when the network fails, answers with an error, or has not answered in PAGE_WAIT_MS.
// fetch(request) is the browser's own request, so under "race-network-and-fetch-handler" it joins the network
// leg that is already running instead of asking twice. A page nobody saved yet waits for the network.
async function page(request, event) {
  const fromServer = fetch(request).then((res) => (keepable(res) ? res : null), () => null);
  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(resolve, PAGE_WAIT_MS, null); });
  const res = await Promise.race([fromServer, waited]);
  clearTimeout(timer);
  if (res) return tag(res, "network");
  const hit = await (await caches.open(PAGES)).match("/");
  if (hit) { event.waitUntil?.(markSlowOpen()); return tag(hit, "cache"); }
  const late = await fromServer;
  return late ? tag(late, "network") : Response.error();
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
// A tile request must come back as an image: a host's fallback page (text/html) is not a tile, is never kept,
// and is answered as the 404 it is so the page can see the tile is missing.
const isImage = (res) => /^image\//i.test(res.headers.get("content-type") || "");

async function tile(event, request) {
  if (await fromColdPage(event)) return fetch(request, { cache: "no-store" });
  const cache = await caches.open(TILES);
  let hit = await cache.match(request.url);
  if (hit && !isImage(hit)) { await cache.delete(request.url); hit = undefined; }
  const refresh = fetch(request).then(async (res) => {
    if (res.ok && !isImage(res)) return new Response(null, { status: 404 });
    if (keepable(res) && isImage(res)) {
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
