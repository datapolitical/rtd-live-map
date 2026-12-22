// The offline helper (public/sw.js), run for real in a vm with an in-memory Cache API and a fake network
// that serves two deploys built by scripts/build.mjs. Proves: the page opens from the cache with no network,
// a new deploy is fetched in the background but only takes over on the next open, only new files are fetched,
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
    if (url.hostname.endsWith("tile.openstreetmap.org")) return new Response("tile:" + url.pathname, { status: 200, headers: { "content-type": "image/png" } });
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
function startWorker(site, cacheStorage, options = {}) {
  const listeners = {};
  const sandbox = {
    self: null, caches: cacheStorage, fetch: site.fetch, Request, Response, Headers, URL, Promise, JSON, Set, Math, Error,
    console, setTimeout, clearTimeout, URLPattern: "URLPattern" in options ? options.URLPattern : globalThis.URLPattern,
    Date: { now: () => (sandbox.now ?? Date.now()) }
  };
  sandbox.self = Object.assign(sandbox, {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => { sandbox.skipped = true; },
    clients: { claim: async () => { sandbox.claimed = true; }, get: async () => (sandbox.clientUrl ? { url: sandbox.clientUrl } : null) }
  });
  vm.runInNewContext(readFileSync(path.join(site.deploy.dist, "sw.js"), "utf8"), sandbox);
  // options.routes: an array that collects what the worker passes to InstallEvent.addRoutes (the event has no addRoutes without it).
  const lifecycle = async (type) => {
    let p;
    const event = { waitUntil: (x) => { p = x; } };
    if (type === "install" && options.routes) event.addRoutes = (rules) => { options.routes.push(...[].concat(rules)); sandbox.routesAddedDuringDispatch = !sandbox.dispatched; return options.addRoutesFails ? Promise.reject(new Error("rules refused")) : Promise.resolve(); };
    listeners[type](event);
    sandbox.dispatched = true;
    await p;
  };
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

test("a returning visitor gets the new deploy on the next open, never mid-session, fetching only what changed", async () => {
  const deployA = buildDeploy(A);
  const deployB = buildDeploy(B, (src) => writeFileSync(path.join(src, "routes.mjs"), readFileSync(path.join(src, "routes.mjs"), "utf8") + "\nexport const touchedInB = 1;\n"));
  const site = makeSite(deployA);
  const cacheStorage = makeCaches();

  // First visit: the helper installs version A and takes over.
  const swA = startWorker(site, cacheStorage);
  await swA.install();
  await swA.activate();

  // Next open: the page comes from the cache, with no request to the site at all.
  site.requests.length = 0;
  const open1 = await swA.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(open1.intercepted);
  assert.ok(open1.text.includes(A) && !open1.text.includes(B));
  const hashedA = Object.values(deployA.result.files);
  const mapJsA = hashedA.find((f) => f.startsWith("map."));
  const mapRes = await swA.fetchEvent(`${ORIGIN}/${mapJsA}`);
  assert.ok(mapRes.intercepted);
  assert.deepEqual(site.requests, [], "an open from the cache touched the network");

  // The site deploys B. The browser sees a new sw.js and installs it beside A, in the background.
  site.deploy = deployB;
  site.requests.length = 0;
  const swB = startWorker(site, cacheStorage);
  await swB.install();
  const fetchedFiles = site.requests.filter((r) => r !== "/");
  const changed = Object.values(deployB.result.files).filter((f) => !hashedA.includes(f)).map((f) => "/" + f).sort();
  assert.ok(changed.length >= 1 && changed.length < hashedA.length, "B should differ from A in some files, not all");
  assert.deepEqual([...fetchedFiles].sort(), changed, "only the fingerprinted files it did not have were fetched");
  assert.ok(site.requests.includes("/"), "the new index.html was fetched in the background");

  // Until B takes over, the running version A keeps answering: nothing changes under the rider.
  const stillA = await swA.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(stillA.text.includes(A) && !stillA.text.includes(B));
  assert.ok(!swB.sandbox.skipped, "B must wait, not skip waiting");

  // The next open: A is gone, B activates and the page now shows B (from the cache, no network).
  await swB.activate();
  site.requests.length = 0;
  const open2 = await swB.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(open2.text.includes(B) && !open2.text.includes(A));
  assert.deepEqual(site.requests, []);
  const names = await cacheStorage.keys();
  assert.ok(!names.includes(`pages-${A}`), "the old page cache is removed");
  const kept = (await (await cacheStorage.open("assets")).keys()).map((r) => new URL(r.url).pathname).sort();
  assert.deepEqual(kept, Object.values(deployB.result.files).map((f) => "/" + f).sort(), "assets of A that B does not use are dropped");
});

test("an update asked for by a stale page takes over at once; otherwise it never does", async () => {
  const site = makeSite(buildDeploy(A));
  const swA = startWorker(site, makeCaches());
  await swA.install();
  assert.ok(!swA.sandbox.skipped);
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
  const tileUrl = (n) => `https://a.tile.openstreetmap.org/14/${n}/1.png`;
  const first = await sw.fetchEvent(tileUrl(0));
  assert.ok(first.intercepted && first.text === "tile:/14/0/1.png");
  site.requests.length = 0;
  const again = await sw.fetchEvent(tileUrl(0)); // from the cache, refreshed behind it
  assert.equal(again.text, "tile:/14/0/1.png");
  assert.equal(site.requests.length, 1, "revalidated once in the background");
  for (let n = 1; n < 320; n++) await sw.fetchEvent(tileUrl(n));
  const kept = await (await cacheStorage.open("tiles")).keys();
  assert.equal(kept.length, 300);
  assert.ok(kept.some((r) => r.url === tileUrl(319)) && !kept.some((r) => r.url === tileUrl(1)), "the oldest tiles go first");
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
  const tile = await sw.fetchEvent("https://a.tile.openstreetmap.org/14/1/1.png", { clientUrl: true });
  assert.ok(tile.intercepted);
  assert.deepEqual(site.requests, ["/", `/${mapJs}`, "https://a.tile.openstreetmap.org/14/1/1.png"], "every cold request went to the network");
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
  assert.deepEqual(site.requests, [], "a normal load is answered from the cache");
  assert.deepEqual([warmPage.source, warmAsset.source], ["cache", "cache"]);
});

test("cold=1 registers nothing and keeps the kill switch separate", () => {
  const text = readFileSync(path.join(root, "public/offline.mjs"), "utf8");
  assert.ok(text.indexOf('flag === "off"') < text.indexOf('has("cold")'), "?sw=off still works with cold=1");
  assert.match(readFileSync(path.join(root, "public/map.js"), "utf8"), /if \(COLD_LOAD\) return null/);
});

// --- Static routing (InstallEvent.addRoutes) ---------------------------------------------------------------
// What a browser does with the rules, in the order it tries them: the first rule whose condition matches decides.
function routeFor(rules, url, { mode = "no-cors", method = "GET" } = {}) {
  for (const rule of rules) {
    const c = rule.condition;
    if (c.requestMethod && c.requestMethod !== method) continue;
    if (c.requestMode && c.requestMode !== mode) continue;
    if (c.urlPattern && !c.urlPattern.test(url)) continue;
    return typeof rule.source === "string" ? rule.source : `cache:${rule.source.cacheName}`;
  }
  return "fetch handler";
}
const needsURLPattern = { skip: typeof URLPattern === "undefined" ? "this Node has no URLPattern (needs Node 24)" : false };

test("static routes: the page, its fingerprinted files, the relay and the tiles are each routed as intended", needsURLPattern, async () => {
  const deploy = buildDeploy(A);
  const site = makeSite(deploy);
  const rules = [];
  const sw = startWorker(site, makeCaches(), { routes: rules });
  await sw.install();
  assert.ok(sw.sandbox.routesAddedDuringDispatch, "addRoutes must be called while the install event is being dispatched");
  assert.ok(rules.length <= 4, "few rules: browsers limit their number");
  // Chromium refuses a pattern with a regular expression group (addRoutes rejects the whole call).
  assert.ok(!rules.some((r) => /\(/.test(JSON.stringify(r.condition.urlPattern?.pathname ?? ""))), "no regular expressions in the patterns");

  assert.equal(routeFor(rules, `${ORIGIN}/`, { mode: "navigate" }), `cache:pages-${A}`, "the page");
  assert.equal(routeFor(rules, `${ORIGIN}/?cold=1`, { mode: "navigate" }), "network", "the page with a query goes to the network");
  assert.equal(routeFor(rules, `${ORIGIN}/?perf=1&sw=off`, { mode: "navigate" }), "network");
  assert.equal(routeFor(rules, `${ORIGIN}/`, { mode: "same-origin" }), "network", "a plain fetch of / is not the page");
  assert.equal(routeFor(rules, `${ORIGIN}/`, { mode: "navigate", method: "POST" }), "network");
  for (const file of Object.values(deploy.result.files)) assert.equal(routeFor(rules, `${ORIGIN}/${file}`), "cache:assets", file);
  assert.equal(routeFor(rules, `${ORIGIN}/map.js`), "network", "an unfingerprinted name is not an asset");
  assert.equal(routeFor(rules, `${ORIGIN}/manifest.json`), "network");
  assert.equal(routeFor(rules, `${ORIGIN}/icons/icon-192.png`), "network");
  assert.equal(routeFor(rules, "https://other.test/map.1a2b3c4d.js"), "network", "another origin's file is not ours");
  assert.equal(routeFor(rules, `${ORIGIN}/live/snapshot`), "network");
  assert.equal(routeFor(rules, `${ORIGIN}/live/stream?gz=1`), "network");
  assert.equal(routeFor(rules, `${ORIGIN}/sw.js`), "network");
  assert.equal(routeFor(rules, `${ORIGIN}/other`, { mode: "navigate" }), "network");
  assert.equal(routeFor(rules, "https://a.tile.openstreetmap.org/14/3/5.png"), "network", "tiles");
});

test("static routes name the caches this worker fills, and the route status is left in a cache for the page", needsURLPattern, async () => {
  const site = makeSite(buildDeploy(A));
  const cacheStorage = makeCaches();
  const rules = [];
  const sw = startWorker(site, cacheStorage, { routes: rules });
  await sw.install();
  const named = rules.map((r) => r.source?.cacheName).filter(Boolean);
  assert.deepEqual(named, [`pages-${A}`, "assets"]);
  for (const name of named) assert.ok((await cacheStorage.keys()).includes(name), `${name} was filled by the install`);
  const status = JSON.parse(await (await (await cacheStorage.open("route-status")).match("/route-status")).text());
  assert.deepEqual(status, { commit: A, addRoutes: true, urlPattern: true, registered: true });
});

test("a browser without addRoutes keeps the fetch handler exactly as before", async () => {
  const site = makeSite(buildDeploy(A));
  const cacheStorage = makeCaches();
  const sw = startWorker(site, cacheStorage); // no addRoutes on the install event
  await sw.install();
  await sw.activate();
  site.requests.length = 0;
  const open = await sw.fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
  assert.ok(open.intercepted && open.text.includes(A) && open.source === "cache");
  assert.deepEqual(site.requests, []);
  const status = JSON.parse(await (await (await cacheStorage.open("route-status")).match("/route-status")).text());
  assert.equal(status.addRoutes, false);
  assert.equal(status.registered, undefined);
});

test("no URLPattern, or rules the browser refuses: install still succeeds and the fetch handler keeps working", async () => {
  const site = makeSite(buildDeploy(A));
  const none = startWorker(site, makeCaches(), { routes: [], URLPattern: undefined });
  await none.install();
  await none.activate();
  assert.equal((await none.fetchEvent(`${ORIGIN}/`, { mode: "navigate" })).source, "cache");

  const cacheStorage = makeCaches();
  const refused = startWorker(site, cacheStorage, { routes: [], addRoutesFails: true });
  if (typeof URLPattern !== "undefined") {
    await refused.install();
    await refused.activate();
    assert.equal((await refused.fetchEvent(`${ORIGIN}/`, { mode: "navigate" })).source, "cache");
    const status = JSON.parse(await (await (await cacheStorage.open("route-status")).match("/route-status")).text());
    assert.equal(status.error, "rules refused");
  }
});

test("the page never asks the worker anything while it opens, and asks for updates itself once the vehicles are drawn", () => {
  const offline = readFileSync(path.join(root, "public/offline.mjs"), "utf8");
  assert.match(offline, /OPEN_TEST === "routes" \? "first-vehicles"/, "registration waits for the first vehicles");
  assert.match(offline, /registration\.update\(\)/);
  const map = readFileSync(path.join(root, "public/map.js"), "utf8");
  assert.match(map, /OPEN_TEST === "routes"\) return Promise\.resolve\(null\)/, "no stats message to the worker under static routing");
  assert.match(map, /if \(OPEN_TEST !== "routes"\) \{\n  setTimeout\(\(\) => helperStats/, "no stats polling under static routing");
});
