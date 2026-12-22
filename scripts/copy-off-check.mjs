// "Keep a copy on this device" is off unless someone turns it on. This serves two builds of the site from one local
// server (OLD_DIST: the build the live site runs now, NEW_DIST: this branch) and swaps them while a browser stays open.
// The live data and the map tiles are passed through to a deployed copy (PREVIEW_URL), so the map really draws.
//
//   1. a new visitor gets no worker and no caches
//   2. upgrade: a browser that installed the old build's helper (the old sw.js really ran: its cache carries that build's
//      commit) opens the new build with no choice made; the helper and its caches go, the page does not reload, the map
//      keeps drawing, and the next open has no worker
//   3. turned on by choice (?sw=on): the helper stays across opens
//   4. the gear switch: on registers, off removes, on registers again
//   5. a return visit fetches no fingerprinted file and no tile image again
//
// Usage: OLD_DIST=... NEW_DIST=... OLD_COMMIT=... NEW_COMMIT=... PREVIEW_URL=... node scripts/copy-off-check.mjs chromium|webkit outDir
import http from "node:http";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright";

const { OLD_DIST, NEW_DIST, OLD_COMMIT, NEW_COMMIT, PREVIEW_URL } = process.env;
const engine = process.argv[2] || "chromium";
const out = process.argv[3] || "copy-off-results";
for (const [k, v] of Object.entries({ OLD_DIST, NEW_DIST, OLD_COMMIT, NEW_COMMIT, PREVIEW_URL })) if (!v) { console.error(`${k} is not set`); process.exit(2); }
mkdirSync(out, { recursive: true });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".txt": "text/plain", ".woff2": "font/woff2" };
const HASHED = /\.[0-9a-f]{8}\.[a-z0-9]+$/;
let current = NEW_DIST;
const log = [];

async function passThrough(req, res) {
  try {
    const headers = {};
    if (req.headers.range) headers.range = req.headers.range;
    const r = await fetch(new URL(req.url, PREVIEW_URL), { headers });
    const h = {};
    for (const k of ["content-type", "cache-control", "content-range", "accept-ranges"]) if (r.headers.get(k)) h[k] = r.headers.get(k);
    res.writeHead(r.status, h);
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(502); res.end(String(e)); }
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://localhost");
  log.push(u.pathname);
  if (/^\/(live|tiles)\//.test(u.pathname) || u.pathname === "/tile-version.txt") return void passThrough(req, res);
  let rel = decodeURIComponent(u.pathname).replace(/^\/+/, "") || "index.html";
  let file = path.join(current, rel);
  if (!file.startsWith(current)) { res.writeHead(403); return void res.end(); }
  try { if (statSync(file).isDirectory()) file = path.join(file, "index.html"); readFileSync(file); } catch { res.writeHead(404, { "content-type": "text/plain" }); return void res.end("not found"); }
  const cache = HASHED.test(file) ? "public, max-age=31536000, immutable" : "no-cache";
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": cache });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://localhost:${server.address().port}`;

const results = { engine, cases: {}, failures: [] };
const fail = (m) => { results.failures.push(m); console.log("FAIL:", m); };
const say = (m) => console.log(m);
const browser = await (engine === "webkit" ? webkit : chromium).launch();
const newContext = () => browser.newContext({ viewport: { width: 402, height: 800 }, hasTouch: true, isMobile: true });

const state = (page) => page.evaluate(async () => ({
  regs: (await navigator.serviceWorker.getRegistrations()).length,
  caches: await caches.keys(),
  controlled: !!navigator.serviceWorker.controller,
  on: localStorage.getItem("rtd-sw-on"),
}));
// The map is up when its first tiles are in; vehicles are waited for too, but a quiet night (no live data) does not fail the case.
const drawn = async (page, timeout = 30_000) => {
  await page.waitForFunction(() => performance.getEntriesByName("first-tile").length > 0, null, { timeout });
  await page.waitForFunction(() => performance.getEntriesByName("first-vehicles").length > 0, null, { timeout: 12_000 }).catch(() => {});
};
const buildOf = (page) => page.evaluate(() => (document.querySelector('meta[name="build-info"]') || {}).content?.split(";")[0] || null);
async function until(page, fn, ms, every = 500) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await state(page).catch(() => null); if (last && fn(last)) return last; await page.waitForTimeout(every); }
  return last;
}
const installed = (s) => s.regs >= 1 && s.caches.some((n) => n.startsWith("pages-"));
const gone = (s) => s.regs === 0 && s.caches.length === 0;
const go = async (page, p = "/") => { await page.goto(base + p, { waitUntil: "load" }); await drawn(page); };

try {
  // ---- 1. a new visitor
  {
    const c = results.cases.newVisitor = {};
    const ctx = await newContext(); const page = await ctx.newPage();
    log.length = 0;
    await go(page);
    await page.waitForTimeout(14_000); // an old default would have registered by now (first tiles, or 10 s)
    c.first = await state(page);
    await go(page);
    await page.waitForTimeout(3000);
    c.second = await state(page);
    c.swRequests = log.filter((p) => p === "/sw.js").length;
    say(`new visitor: ${JSON.stringify(c)}`);
    for (const s of [c.first, c.second]) if (s.regs || s.caches.length || s.controlled) fail(`new visitor: a worker or caches exist ${JSON.stringify(s)}`);
    if (c.swRequests) fail(`new visitor: sw.js was requested ${c.swRequests} time(s)`);
    await ctx.close();
  }

  // ---- 2. upgrade from the current live build, no choice made
  {
    const c = results.cases.upgrade = {};
    const ctx = await newContext(); const page = await ctx.newPage();
    current = OLD_DIST; log.length = 0;
    await go(page);
    if ((await buildOf(page)) !== OLD_COMMIT) fail(`upgrade: the old build was not served (page says ${await buildOf(page)})`);
    c.old = await until(page, installed, 45_000);
    c.oldSwRequests = log.filter((p) => p === "/sw.js").length;
    const oldHelper = !!c.old && installed(c.old) && c.old.caches.includes(`pages-${OLD_COMMIT}`) && c.oldSwRequests > 0;
    say(`upgrade: before ${JSON.stringify(c.old)}, sw.js served ${c.oldSwRequests}x`);
    if (!oldHelper) fail(`upgrade: the old helper did not install (its cache pages-${OLD_COMMIT} is missing), so this case is not covered: ${JSON.stringify(c.old)}`);
    // swap to the new build and open it through the old worker
    current = NEW_DIST;
    let navigations = 0;
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) navigations++; });
    await go(page);
    c.newBuild = await buildOf(page);
    if (c.newBuild !== NEW_COMMIT) fail(`upgrade: the new build did not open (page says ${c.newBuild})`);
    await page.evaluate(() => { window.__sameDocument = Math.random(); });
    const marker = await page.evaluate(() => window.__sameDocument);
    navigations = 0;
    const t0 = Date.now();
    c.after = await until(page, gone, 45_000);
    c.removedAfterMs = Date.now() - t0;
    say(`upgrade: after ${JSON.stringify(c.after)} in ${c.removedAfterMs} ms`);
    if (!c.after || !gone(c.after)) fail(`upgrade: the old helper and its caches were not removed: ${JSON.stringify(c.after)}`);
    c.reloaded = (await page.evaluate(() => window.__sameDocument)) !== marker || navigations > 0;
    if (c.reloaded) fail("upgrade: the page reloaded while the helper was removed");
    // the page still draws: new tiles load after the old worker is gone
    await page.evaluate(() => window.__leafletMap.setView([39.7392, -104.9903], 14, { animate: false }));
    await page.waitForFunction(() => document.querySelectorAll(".leaflet-tile-loaded").length > 0 && document.querySelectorAll(".leaflet-tile-loading").length === 0, null, { timeout: 20_000 }).catch(() => {});
    c.draw = await page.evaluate(() => ({ loaded: document.querySelectorAll(".leaflet-tile-loaded").length, loading: document.querySelectorAll(".leaflet-tile-loading").length, vehicles: document.querySelectorAll(".vehicle-marker-wrap").length, mapAlive: !!window.__leafletMap }));
    say(`upgrade: map after removal ${JSON.stringify(c.draw)}`);
    if (!c.draw.loaded || c.draw.loading) fail(`upgrade: the map stopped drawing after the helper was removed ${JSON.stringify(c.draw)}`);
    await page.screenshot({ path: path.join(out, `upgrade-${engine}.png`) });
    // the next open: no worker
    await go(page);
    await page.waitForTimeout(3000);
    c.next = await state(page);
    if (c.next.regs || c.next.controlled || c.next.caches.length) fail(`upgrade: the next open has a worker or caches ${JSON.stringify(c.next)}`);
    await ctx.close();
  }

  // ---- 3. turned on by choice survives
  {
    const c = results.cases.chosenOn = {};
    const ctx = await newContext(); const page = await ctx.newPage();
    current = NEW_DIST;
    await go(page, "/?sw=on");
    c.registered = await until(page, installed, 45_000);
    await go(page);
    await page.waitForTimeout(14_000);
    await go(page);
    await page.waitForTimeout(3000);
    c.later = await state(page);
    say(`chosen on: ${JSON.stringify(c)}`);
    if (!c.registered || !installed(c.registered)) fail(`chosen on: the helper did not install ${JSON.stringify(c.registered)}`);
    if (!c.later.regs || c.later.on !== "1") fail(`chosen on: the helper did not survive later opens ${JSON.stringify(c.later)}`);
    await ctx.close();
  }

  // ---- 4. the gear switch: on, off, on
  {
    const c = results.cases.switch = {};
    const ctx = await newContext(); const page = await ctx.newPage();
    current = NEW_DIST;
    await go(page);
    await page.locator("#map-options-toggle").click();
    await page.waitForSelector("#map-options-panel:not([hidden])");
    c.startsChecked = await page.locator("#opt-save-map").isChecked();
    c.note = (await page.locator("#opt-save-map-note").innerText()).trim();
    if (c.startsChecked) fail("switch: it starts on for a new visitor");
    if (!/without a connection/.test(c.note) || /faster/i.test(c.note)) fail(`switch: the note reads "${c.note}"`);
    await page.evaluate(() => { window.__sameDocument = 1; });
    await page.locator("#opt-save-map").click();
    c.on1 = await until(page, installed, 45_000);
    await page.locator("#opt-save-map").click();
    c.off = await until(page, gone, 30_000);
    await page.locator("#opt-save-map").click();
    c.on2 = await until(page, installed, 45_000);
    c.sameDocument = await page.evaluate(() => window.__sameDocument === 1);
    say(`switch: ${JSON.stringify(c)}`);
    if (!c.on1 || !installed(c.on1)) fail(`switch: on did not register ${JSON.stringify(c.on1)}`);
    if (!c.off || !gone(c.off)) fail(`switch: off did not remove the helper and its caches ${JSON.stringify(c.off)}`);
    if (!c.on2 || !installed(c.on2)) fail(`switch: on again did not register ${JSON.stringify(c.on2)}`);
    await ctx.close();
  }

  // ---- 5. a return visit
  {
    const c = results.cases.returnVisit = {};
    const ctx = await newContext(); const page = await ctx.newPage();
    current = NEW_DIST;
    await go(page);
    await page.waitForTimeout(4000);
    log.length = 0;
    await go(page);
    await page.waitForTimeout(3000);
    const files = log.filter((p) => HASHED.test(p));
    const tiles = log.filter((p) => p.startsWith("/tiles/img/"));
    c.requested = [...new Set(log)].sort();
    c.fingerprintedFetched = files;
    c.tilesFetched = tiles.length;
    say(`return visit asked for: ${c.requested.join(", ")}`);
    if (files.length) fail(`return visit: fingerprinted files fetched again: ${files.join(", ")}`);
    if (tiles.length) fail(`return visit: ${tiles.length} tile image(s) fetched again`);
    await ctx.close();
  }
} catch (e) {
  fail(`check crashed: ${String(e.message || e).split("\n")[0]}`);
}

writeFileSync(path.join(out, `results-${engine}.json`), JSON.stringify(results, null, 1));
await browser.close();
server.close();
console.log(results.failures.length ? `${results.failures.length} failure(s)` : "all cases passed");
process.exit(results.failures.length ? 1 : 0);
