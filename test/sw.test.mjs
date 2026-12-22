// The offline helper (public/sw.js), run for real in a vm with an in-memory Cache API and a fake network
// that serves two deploys built by scripts/build.mjs. Proves: every open gets the newest page from the
// server, the saved copy answers when the server cannot, a new version takes over at once, only new files are fetched,
// the relay and its own files are never intercepted, tiles are capped, and a half-finished deploy is refused.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { build } from "../scripts/build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://map.test";
const A = "a".repeat(40);
const B = "b".repeat(40);

function buildDeploy(commit, change) {
  const base = mkdtempSync(path.join(tmpdir(), "rtd-sw-"));
  const src = path.join(base, "public");
  cpSync(path.join(root, "public"), src, { recursive: true });
  if (change) change(src);
  const dist = path.join(base, "dist");
  const result = build({ src, dist, commit, builtAt: "2026-01-01T00:00:00.000Z" });
  return { dist, result };
}

function files(dir) {
  return readdirSync(dir).flatMap((n) => { const f = path.join(dir, n); return statSync(f).isDirectory() ? files(f).map((x) => `${n}/${x}`) : [n]; });
}

// A site that serves one dist directory; `current` is swapped to deploy a new version. Counts requests.
function makeSite(deploy) {
  const site = { deploy, requests: [], caches: [], fetch: async (input, init) => {
    const request = input instanceof Request ? input : new Request(new URL(input, ORIGIN), init);
    const url = new URL(request.url);
    site.requests.push(url.origin === ORIGIN ? url.pathname : url.href);
    site.caches.push([url.pathname, init?.cache ?? request.cache]);
    if (url.pathname.startsWith("/tiles/img/")) return new Response("tile:" + url.pathname, { status: 200, headers: { "content-type": "image/png" } });
    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    try { return new Response(readFileSync(path.join(site.deploy.dist, rel)), { status: 200 }); } catch { return new Response("nope", { status: 404 }); }
  } };
  return site;
}

// A minimal CacheStorage: keyed by URL, in insertion order (put of an existing key moves it to the end, as browsers do).
function makeCaches() {
  const stores = new Map();
  const keyOf = (r) => (typeof r === "string" ? new URL(r, ORIGIN).href : r.url || String(r));
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      match: async (r) => { const hit = m.get(keyOf(r)); return hit ? hit.clone() : undefined; },
      put: async (r, res) => { m.delete(keyOf(r)); m.set(keyOf(r), res.clone()); },
      delete: async (r) => m.delete(keyOf(r)),
      keys: async () => [...m.keys()].map((u) => new Request(u))
    };
  };
  return { open, keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n), stores };
}

// Start one version of the worker: the sw.js text the site serves at that moment, run in its own global.
// By default the saved copy is asked for (/sw.js?saved=1), which is the plain fetch-handler mode; { routes } gives the
// install event an addRoutes that records the rules, as a browser with static routing would.
function startWorker(site, cacheStorage, { search = "?saved=1", routes } = {}) {
  const listeners = {};
  const sandbox = {
    self: null, caches: cacheStorage, fetch: site.fetch, Request, Response, Headers, URL, Promise, JSON, Set, Math, Error,
    console, setTimeout, clearTimeout,
    Date: { now: () => (sandbox.now ?? Date.now()) }
  };
  sandbox.self = Object.assign(sandbox, {
    location: new URL(`${ORIGIN}/sw.js${search}`),
    URLPattern: class { constructor(init) { this.init = init; } },
    registration: { unregister: async () => { sandbox.unregistered = true; } },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => { sandbox.skipped = true; },
    clients: { claim: async () => { sandbox.claimed = true; }, get: async () => (sandbox.clientUrl ? { url: sandbox.clientUrl } : null) }
  });
  vm.runInNewContext(readFileSync(path.join(site.deploy.dist, "sw.js"), "utf8"), sandbox);
  const lifecycle = async (type) => { let p; const ev = { waitUntil: (x) => { p = x; } }; if (type === "install" && routes) ev.addRoutes = async (rules) => { if (routes.fail) throw new TypeError(routes.fail); sandbox.rules = rules; }; listeners[type](ev); await p; };
  const fetchEvent = async (url, { mode = "same-origin", referrer, clientUrl, clientId = "c1" } = {}) => {
    const ev = { clientId: clientUrl ? clientId : undefined, request: new Request(url, referrer ? { referrer } : {}), responded: null, waits: [], respondWith(p) { this.responded = p; }, waitUntil(p) { this.waits.push(p); } };
    Object.defineProperty(ev.request, "mode", { value: mode });
    listeners.fetch(ev);
    if (!ev.responded) return { intercepted: false };
    const res = await ev.responded;
    await Promise.all(ev.waits);
    return { intercepted: true, source: res.headers.get("x-rtd-source"), text: await res.text() };
  };
  return {
    install: () => lifecycle("install"), activate: () => lifecycle("activate"), fetchEvent,
    message: async (data) => { let p; listeners.message({ data, waitUntil: (x) => { p = x; } }); await p; }, sandbox
  };
}

test("every open gets the newest deploy from the server; the new version takes over at once, fetching only what changed", async () => {
  const deployA = buildDeploy(A);
  const deployB = buildDeploy(B, (src) => writeFileSync(path.join(src, "routes.mjs"), readFileSync(path.join(src, "routes.mjs"), "utf8") + "\nexport const touchedInB = 1;\n"));
  const site = makeSite(deployA);
  const cacheStorage = makeCaches();

  // First visit: the helper installs version A and takes over.
  const swA = startWorker(site, cacheStorage);
  await swA.install();
  await swA.activate();

  // Next open: only the page is asked for; its files come from the cache.
  site.requests.length = 0;
  const open1 = await swA.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(open1.intercepted);
  assert.ok(open1.text.includes(A) && !open1.text.includes(B));
  const hashedA = Object.values(deployA.result.files);
  const mapJsA = hashedA.find((f) => f.startsWith("map."));
  const mapRes = await swA.fetchEvent(`${ORIGIN}/${mapJsA}`);
  assert.ok(mapRes.intercepted);
  assert.deepEqual(site.requests, ["/"], "only the page itself is fetched");
  assert.deepEqual([open1.source, mapRes.source], ["network", "cache"]);

  // The site deploys B. The browser sees a new sw.js and installs it beside A, in the background.
  site.deploy = deployB;
  // Even before that, with version A still running, an open already shows B.
  const early = await swA.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(early.text.includes(B) && !early.text.includes(A), "the old helper must not hold back the new page");
  site.requests.length = 0;
  const swB = startWorker(site, cacheStorage);
  await swB.install();
  const fetchedFiles = site.requests.filter((r) => r !== "/");
  const changed = Object.values(deployB.result.files).filter((f) => !hashedA.includes(f)).map((f) => "/" + f).sort();
  assert.ok(changed.length >= 1 && changed.length < hashedA.length, "B should differ from A in some files, not all");
  assert.deepEqual([...fetchedFiles].sort(), changed, "only the fingerprinted files it did not have were fetched");
  assert.ok(site.requests.includes("/"), "the new index.html was fetched in the background");

  assert.ok(swB.sandbox.skipped, "B takes over without waiting for old tabs to close");
  await swB.activate();

  // A page of A that is still loading gets its files, though the server no longer has them.
  const goneFromServer = hashedA.find((f) => !Object.values(deployB.result.files).includes(f));
  const late = await swB.fetchEvent(`${ORIGIN}/${goneFromServer}`);
  assert.equal(late.source, "cache");

  site.requests.length = 0;
  const open2 = await swB.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(open2.text.includes(B) && !open2.text.includes(A));
  assert.deepEqual(site.requests, ["/"]);
  const names = await cacheStorage.keys();
  assert.ok(!names.includes(`pages-${A}`), "the old page cache is removed");
  const kept = (await (await cacheStorage.open("assets")).keys()).map((r) => new URL(r.url).pathname).sort();
  assert.deepEqual(kept, Object.values(deployB.result.files).map((f) => "/" + f).sort(), "assets of A that B does not use are dropped");
});

test("the saved page answers only when the server cannot: no connection, a server error, or no answer in time", async () => {
  const site = makeSite(buildDeploy(A));
  const sw = startWorker(site, makeCaches());
  await sw.install();
  await sw.activate();
  const open = () => sw.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  const answers = {
    offline: async () => { throw new TypeError("offline"); },
    "server error": async () => new Response("broken", { status: 503 }),
    "no answer": () => new Promise(() => {})
  };
  sw.sandbox.setTimeout = (fn, ms, ...args) => setTimeout(fn, ms / 100, ...args); // do not sit through the real wait
  for (const [name, answer] of Object.entries(answers)) {
    sw.sandbox.fetch = answer;
    const res = await open();
    assert.equal(res.source, "cache", name);
    assert.ok(res.text.includes(A), name);
  }
  sw.sandbox.fetch = site.fetch;
  assert.equal((await open()).source, "network", "back to the server once it answers");
});

test("a page can still ask a waiting version to take over", async () => {
  const site = makeSite(buildDeploy(A));
  const swA = startWorker(site, makeCaches());
  await swA.message({ type: "skip-waiting" });
  assert.ok(swA.sandbox.skipped && swA.sandbox.claimed);
});

test("the relay, the helper's own files and every other request are never intercepted", async () => {
  const site = makeSite(buildDeploy(A));
  const sw = startWorker(site, makeCaches());
  await sw.install();
  for (const url of [`${ORIGIN}/live/stream`, `${ORIGIN}/live/stream?gz=1&all=1`, `${ORIGIN}/live/trip/1`, `${ORIGIN}/live`, `${ORIGIN}/sw.js`, `${ORIGIN}/sw-off`, `${ORIGIN}/manifest.json`, `wss://live.example.test/live/stream`, "https://example.com/x.png"]) {
    assert.equal((await sw.fetchEvent(url)).intercepted, false, url);
  }
  // A page navigation to anything but the app page, and a POST, are left alone too.
  assert.equal((await sw.fetchEvent(`${ORIGIN}/other`, { mode: "navigate" })).intercepted, false);
});

test("map tiles: served stale while revalidating, only the last 300 kept", async () => {
  const site = makeSite(buildDeploy(A));
  const cacheStorage = makeCaches();
  const sw = startWorker(site, cacheStorage);
  await sw.install();
  const tileUrl = (n) => `${ORIGIN}/tiles/img/light/14/${n}/1.webp`;
  const first = await sw.fetchEvent(tileUrl(0));
  assert.ok(first.intercepted && first.text === "tile:/tiles/img/light/14/0/1.webp");
  site.requests.length = 0;
  const again = await sw.fetchEvent(tileUrl(0)); // from the cache, refreshed behind it
  assert.equal(again.text, "tile:/tiles/img/light/14/0/1.webp");
  assert.equal(site.requests.length, 1, "revalidated once in the background");
  for (let n = 1; n < 320; n++) await sw.fetchEvent(tileUrl(n));
  const kept = await (await cacheStorage.open("tiles")).keys();
  assert.equal(kept.length, 300);
  assert.ok(kept.some((r) => r.url === tileUrl(319)) && !kept.some((r) => r.url === tileUrl(1)), "the oldest tiles go first");
});

test("a tile request answered with an HTML page is never kept and comes back as a 404", async () => {
  const site = makeSite(buildDeploy(A));
  const cacheStorage = makeCaches();
  const realFetch = site.fetch;
  site.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(new URL(input, ORIGIN), init);
    if (new URL(request.url).pathname.startsWith("/tiles/img/old/")) return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    return realFetch(input, init);
  };
  const sw = startWorker(site, cacheStorage);
  await sw.install();
  const res = await sw.fetchEvent(`${ORIGIN}/tiles/img/old/dark/15/1/1.webp`);
  assert.ok(res.intercepted);
  assert.notEqual(res.text, "<html></html>");
  assert.equal((await (await cacheStorage.open("tiles")).keys()).length, 0, "nothing kept");
});

test("a half-finished deploy (page from another build) is refused, so the old version keeps running", async () => {
  const deployA = buildDeploy(A);
  const deployB = buildDeploy(B);
  const site = makeSite(deployA);
  const cacheStorage = makeCaches();
  const swA = startWorker(site, cacheStorage);
  await swA.install();
  await swA.activate();
  // sw.js says B but the page the site still serves is A's: the install must fail.
  const half = { dist: deployB.dist, result: deployB.result };
  const mixed = makeSite(half);
  const realFetch = mixed.fetch;
  mixed.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(new URL(input, ORIGIN), init);
    if (new URL(request.url).pathname === "/") return new Response(readFileSync(path.join(deployA.dist, "index.html")));
    return realFetch(input, init);
  };
  const swB = startWorker(mixed, cacheStorage);
  await assert.rejects(() => swB.install());
  assert.ok(!swB.sandbox.skipped, "a refused version must not take over");
  const stillA = await swA.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(stillA.text.includes(A));
});

test("the kill switch and registration code exist in the page's helper module", () => {
  const text = readFileSync(path.join(root, "public/offline.mjs"), "utf8");
  assert.match(text, /\/sw-off/);
  assert.match(text, /sw.*off/);
  assert.match(text, /unregister\(\)/);
  assert.match(text, /24 \* 3600 \* 1000/);
});

test("?cold=1: that load and what it requests bypass every cache, straight to the network with no-store; a normal load does not", async () => {
  const deploy = buildDeploy(A);
  const site = makeSite(deploy);
  const sw = startWorker(site, makeCaches());
  await sw.install();
  await sw.activate();
  const mapJs = Object.values(deploy.result.files).find((f) => f.startsWith("map."));

  site.requests.length = 0; site.caches.length = 0;
  const page = await sw.fetchEvent(`${ORIGIN}/?cold=1&perf=1`, { mode: "navigate" });
  assert.ok(page.intercepted && page.text.includes(A));
  assert.equal(page.source, "network");
  const asset = await sw.fetchEvent(`${ORIGIN}/${mapJs}`, { referrer: `${ORIGIN}/?cold=1` });
  assert.ok(asset.intercepted);
  assert.equal(asset.source, "network");
  sw.sandbox.clientUrl = `${ORIGIN}/?cold=1`;
  const tile = await sw.fetchEvent(`${ORIGIN}/tiles/img/light/14/1/1.webp`, { clientUrl: true });
  assert.ok(tile.intercepted);
  assert.deepEqual(site.requests, ["/", `/${mapJs}`, "/tiles/img/light/14/1/1.webp"], "every cold request went to the network");
  assert.ok(site.caches.every(([, mode]) => mode === "no-store"), JSON.stringify(site.caches));
  // A module script's referrer can read "about:client" inside the worker: the page is found by its client id.
  const viaClient = await sw.fetchEvent(`${ORIGIN}/${mapJs}`, { clientUrl: true });
  assert.equal(viaClient.source, "network");
  // An engine that names no client for a module's request: counts as the cold page's own right after its navigation.
  sw.sandbox.clientUrl = null;
  const unnamed = await sw.fetchEvent(`${ORIGIN}/${mapJs}`);
  assert.equal(unnamed.source, "network");

  site.requests.length = 0;
  sw.sandbox.now = Date.now() + 120_000; // the cold window is over
  sw.sandbox.clientUrl = `${ORIGIN}/?perf=1`;
  const warmPage = await sw.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  const warmAsset = await sw.fetchEvent(`${ORIGIN}/${mapJs}`, { clientUrl: true, clientId: "c2" });
  assert.deepEqual(site.requests, ["/"], "a normal load fetches only the page");
  assert.deepEqual([warmPage.source, warmAsset.source], ["network", "cache"]);
});

test("cold=1 registers nothing and keeps the kill switch separate", () => {
  const text = readFileSync(path.join(root, "public/offline.mjs"), "utf8");
  assert.ok(text.indexOf('flag === "off"') < text.indexOf('has("cold")'), "?sw=off still works with cold=1");
  assert.match(readFileSync(path.join(root, "public/map.js"), "utf8"), /if \(COLD_LOAD\) return null/);
});

test("the gear menu's switch turns the helper off (unregistered, caches emptied, remembered) and on again", async () => {
  const saved = { localStorage: globalThis.localStorage, caches: globalThis.caches, fetch: globalThis.fetch };
  const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const store = new Map();
  const cacheStorage = makeCaches();
  let registered = 1;
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    define("localStorage", { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
    define("caches", cacheStorage);
    define("fetch", async () => new Response("no", { status: 404 }));
    define("navigator", { serviceWorker: { getRegistrations: async () => (registered ? [{ unregister: async () => { registered = 0; } }] : []), register: async () => { registered = 1; } } });
    const { offlineOn, setOffline } = await import("../public/offline.mjs");
    await cacheStorage.open("assets");
    assert.equal(offlineOn(), true);
    await setOffline(false);
    assert.deepEqual([offlineOn(), registered, await cacheStorage.keys()], [false, 0, []]);
    await setOffline(true);
    assert.deepEqual([offlineOn(), registered], [true, 1]);
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete globalThis[name]; else define(name, value);
    if (navigatorBefore) Object.defineProperty(globalThis, "navigator", navigatorBefore); else delete globalThis.navigator;
  }
});

test("static routing: the page races the network against the worker, files and tiles come from the cache, the rest goes to the network", async () => {
  const site = makeSite(buildDeploy(A));
  const sw = startWorker(site, makeCaches(), { search: "", routes: {} });
  await sw.install();
  const rules = sw.sandbox.rules;
  assert.ok(rules, "addRoutes was called during install");
  const summary = rules.map((r) => [r.condition.urlPattern.init.pathname ?? "(any)", typeof r.source === "string" ? r.source : `cache:${r.source.cacheName}`]);
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), [["/", "race-network-and-fetch-handler"], ["/live*", "network"], ["/sw*", "network"], ["/tiles/pm/*", "network"], ["/tiles/img/*", "cache:tiles"], ["/*.*.*", "cache:assets"], ["(any)", "network"]]);
  assert.equal(rules[0].condition.requestMode, "navigate");
  assert.equal(rules[0].condition.urlPattern.init.search, "", "a page with a query is not the app page");
  const status = await (await (await sw.sandbox.caches.open("route-status")).match("/route-status")).json();
  assert.equal(status.registered, true);
  // The saved copy is kept (so the race has something to fall back to), marked as the saved copy.
  const saved = await (await sw.sandbox.caches.open(`pages-${A}`)).match("/");
  assert.match(await saved.text(), /<head><meta name="rtd-source" content="saved">/);
  await sw.activate();
  assert.ok(!sw.sandbox.unregistered, "a worker with routes stays");
  // The fetch handler runs for the app page, as the race's second leg: the network answer is used when it is good.
  assert.equal((await sw.fetchEvent(`${ORIGIN}/`, { mode: "navigate" })).source, "network");
});

test("no static routing (or the browser refuses the rules): no helper, unless the saved copy was asked for", async () => {
  for (const [name, options] of [["no addRoutes", { search: "" }], ["rules refused", { search: "", routes: { fail: "unsupported source" } }], ["a check playing a browser without routing", { search: "?noroutes=1", routes: {} }]]) {
    const site = makeSite(buildDeploy(A));
    const cacheStorage = makeCaches();
    const sw = startWorker(site, cacheStorage, options);
    site.requests.length = 0;
    await sw.install();
    assert.deepEqual(site.requests, [], `${name}: nothing downloaded`);
    assert.ok(sw.sandbox.skipped, `${name}: takes over from an older helper, to remove it`);
    await sw.activate();
    assert.ok(sw.sandbox.unregistered, `${name}: the helper removes itself`);
    assert.deepEqual(await cacheStorage.keys(), ["route-status"], `${name}: only the note about routing is left`);
  }
  // Asked for (the gear menu's switch): it stays and prepares the saved copy, with or without routing.
  const site = makeSite(buildDeploy(A));
  const sw = startWorker(site, makeCaches(), { search: "?saved=1&noroutes=1", routes: {} });
  await sw.install();
  await sw.activate();
  assert.ok(!sw.sandbox.unregistered);
  assert.ok(site.requests.includes("/"));
});

test("the page waits at most 0.7 s for the network before the saved page answers (a stalled network)", async () => {
  const site = makeSite(buildDeploy(A));
  const sw = startWorker(site, makeCaches(), { search: "", routes: {} });
  await sw.install();
  await sw.activate();
  const waits = [];
  sw.sandbox.setTimeout = (fn, ms, ...args) => { waits.push(ms); return setTimeout(fn, 0, ...args); };
  sw.sandbox.fetch = () => new Promise(() => {});
  const res = await sw.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.deepEqual(waits, [700]);
  assert.equal(res.source, "cache");
  assert.ok(res.text.includes(A));
});

test("slow mode: the saved page switches off the tile index preload; an install waits for a slow page's first vehicles", async () => {
  const deploy = buildDeploy(A);
  const site = makeSite(deploy);
  const realFetch = site.fetch;
  site.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(new URL(input, ORIGIN), init);
    if (new URL(request.url).pathname === "/") {
      const html = readFileSync(path.join(deploy.dist, "index.html"), "utf8").replace("</head>", '<link rel="preload" as="fetch" crossorigin href="/tiles/pm/dark/index.abc.json" media="(prefers-color-scheme: dark)" fetchpriority="low" data-tile-index="dark" /></head>');
      return new Response(html, { status: 200 });
    }
    return realFetch(input, init);
  };
  const cacheStorage = makeCaches();
  const sw = startWorker(site, cacheStorage, { search: "", routes: {} });
  // The previous version answered a page from the saved copy a moment ago and left its note.
  const notes = await cacheStorage.open("route-status");
  const opened = Date.now();
  await notes.put("/slow-open", new Response(String(opened)));
  let done = false;
  const installing = sw.install().then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(done, false, "the download waits while the slow page has not drawn vehicles");
  await notes.put("/first-vehicles", new Response(String(opened + 1)));
  await installing;
  assert.ok(done);
  const saved = await (await (await cacheStorage.open(`pages-${A}`)).match("/")).text();
  assert.match(saved, /<link rel="held"[^>]*data-tile-index="dark"/);
  assert.doesNotMatch(saved, /<link rel="preload"[^>]*data-tile-index/);
  assert.match(saved, /<meta name="rtd-source" content="saved">/);
});

test("slow mode, page side: the relay's data is asked for once (the socket first, the snapshot only as a fallback); the saved page is the signal", () => {
  const html = readFileSync(path.join(root, "public/index.html"), "utf8");
  const early = /<script id="early">([\s\S]*?)<\/script>/.exec(html)[1];
  assert.match(early, /slow:!!document\.querySelector\('meta\[name="rtd-source"\]'\)/);
  assert.match(early, /if\(e\.slow\)\{setTimeout\(function\(\)\{if\(!e\.first&&!e\.snap\)snap\(\)\},3000\)\}else snap\(\)/);
  assert.match(early, /addEventListener\("error",function\(\)\{if\(e\.slow&&!e\.first\)snap\(\)\}\)/);
  const tiles = readFileSync(path.join(root, "public/early-map.js"), "utf8");
  assert.match(tiles, /heldTile/);
  assert.match(readFileSync(path.join(root, "public/map.js"), "utf8"), /leaveSlowMode\(\); \}/);
});
