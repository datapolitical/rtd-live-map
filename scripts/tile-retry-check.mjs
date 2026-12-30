// An open page whose tiles failed gets its streets back by itself (WebKit, the deployed page, no reload, no map movement).
//   1. every tile request fails at open, then the network works again: the tiles appear.
//   2. one tile fails among good ones: when it is asked for again, only that one is; the tiles already on the page are never
//      taken out, never asked for again.
// Usage: PREVIEW_URL=https://... [EARLY_MAP_FILE=path] node scripts/tile-retry-check.mjs [outDir]
// EARLY_MAP_FILE runs the same page with another copy of early-map.js (CI uses main's, to show that this check fails without the fix).
// Exit codes: 0 pass, 1 a check failed, 2 the other early-map.js was never loaded (nothing was tested).
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const outDir = process.argv[2] || "webkit-results";
await mkdir(outDir, { recursive: true });
const otherScript = process.env.EARLY_MAP_FILE ? await readFile(process.env.EARLY_MAP_FILE, "utf8") : null;

const CENTER = [39.7502, -104.9962], ZOOM = 15;
const n = 2 ** ZOOM;
const TX = Math.floor(((CENTER[1] + 180) / 360) * n);
const TY = Math.floor(((1 - Math.asinh(Math.tan((CENTER[0] * Math.PI) / 180)) / Math.PI) / 2) * n);
const TILE = /\/tiles\/img\/[0-9a-f]+\/(?:dark|light)\/15\/(\d+)\/(\d+)\.webp/;
const WAIT_MS = 45_000;

const browser = await webkit.launch();
let failed = false, scriptSwapped = 0;

async function scenario(name, failsWhileBroken, body) {
  const problems = [];
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, deviceScaleFactor: 2, colorScheme: "dark", serviceWorkers: "block" });
  const page = await context.newPage();
  const state = { broken: true, asked: [] }; // asked: the tile addresses requested after the network came back
  await page.route(/\/tiles\/img\//, (route) => {
    const url = route.request().url();
    if (!state.broken) { state.asked.push(url); return route.continue(); }
    return failsWhileBroken(url) ? route.abort("failed") : route.continue();
  });
  if (otherScript !== null) {
    await page.route(/\/early-map(\.[0-9a-f]+)?\.js(\?|$)/, (route) => { scriptSwapped++; return route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", headers: { "cache-control": "no-store" }, body: otherScript }); });
  }
  await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), CENTER);
  page.on("pageerror", (e) => problems.push(`page error: ${String(e.message || e).slice(0, 160)}`));
  const loadedTiles = () => page.evaluate(() => [...document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile")].filter((i) => /\/15\/\d+\/\d+\.webp/.test(i.src) && i.complete && i.naturalWidth > 0).map((i) => i.src));
  const brokenTiles = () => page.evaluate(() => [...document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile")].filter((i) => /\/15\/\d+\/\d+\.webp/.test(i.src) && i.complete && i.naturalWidth === 0).map((i) => i.src));
  const until = async (fn, ms = WAIT_MS) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await page.waitForTimeout(500); } };
  try {
    await page.goto(base + "/", { waitUntil: "load" });
    await page.waitForFunction(() => window.__leafletMap || window.__earlyMap, null, { timeout: 30_000 });
    await page.evaluate(([c, z]) => { window.__noReload = true; (window.__leafletMap || window.__earlyMap).setView(c, z, { animate: false }); }, [CENTER, ZOOM]);
    const view = () => page.evaluate(() => { const m = window.__leafletMap || window.__earlyMap; const c = m.getCenter(); return { lat: c.lat, lng: c.lng, zoom: m.getZoom() }; });
    await body({ page, state, problems, loadedTiles, brokenTiles, until, view, shot: (step) => page.screenshot({ path: path.join(outDir, `tile-retry-${name}-${step}.png`) }).catch(() => {}) });
    if (!(await page.evaluate(() => window.__noReload === true))) problems.push("the page was reloaded");
  } catch (error) {
    problems.push(`stopped: ${String(error.message || error).split("\n")[0]}`);
    await page.screenshot({ path: path.join(outDir, `tile-retry-${name}-stopped.png`) }).catch(() => {});
  }
  console.log(`${problems.length ? "FAIL" : "PASS"} ${name}${problems.length ? `: ${problems.join("; ")}` : ""}`);
  if (problems.length) failed = true;
  await context.close();
}

await scenario("all-tiles-fail-at-open", () => true, async (c) => {
  const broken = await c.until(async () => (await c.brokenTiles()).length >= 2);
  if (!broken) { c.problems.push("no tile ever failed, so nothing was tested"); return; }
  await c.page.waitForTimeout(3000);
  if ((await c.loadedTiles()).length) c.problems.push("a tile loaded while every tile request failed");
  const before = await c.view();
  await c.shot("broken");
  c.state.broken = false; // the network works again; nothing else happens: no reload, no touch, no map movement
  const back = await c.until(async () => { const t = await c.loadedTiles(); return t.length >= 4 ? t : null; });
  const after = await c.view();
  await c.shot("recovered");
  if (!back) c.problems.push(`the streets did not come back by themselves within ${WAIT_MS / 1000} s (still ${(await c.brokenTiles()).length} broken tiles)`);
  if (Math.abs(before.lat - after.lat) > 1e-9 || Math.abs(before.lng - after.lng) > 1e-9 || before.zoom !== after.zoom) c.problems.push("the map moved");
});

await scenario("one-tile-fails", (url) => { const m = TILE.exec(url); return !!m && +m[1] === TX && +m[2] === TY; }, async (c) => {
  const isTarget = (src) => { const m = TILE.exec(src); return !!m && +m[1] === TX && +m[2] === TY; };
  const ready = await c.until(async () => {
    const [good, bad] = [(await c.loadedTiles()).filter((s) => !isTarget(s)), (await c.brokenTiles()).filter(isTarget)];
    return good.length >= 4 && bad.length === 1 ? good : null;
  });
  if (!ready) { c.problems.push("the page did not show good tiles around one failed tile, so nothing was tested"); return; }
  const good = ready;
  await c.page.waitForTimeout(2500); // the start-up check of the version runs at about 1.2 s
  // Watch the tiles that are on the page now: none may leave it.
  await c.page.evaluate((srcs) => {
    const keep = new Set(srcs);
    window.__goodNodes = [...document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile")].filter((i) => keep.has(i.src));
    window.__goodRemoved = [];
    new MutationObserver((records) => records.forEach((r) => r.removedNodes.forEach((node) => { if (window.__goodNodes.includes(node)) window.__goodRemoved.push(node.src); }))).observe(document.querySelector("#map .leaflet-tile-pane"), { childList: true, subtree: true });
  }, good);
  const before = await c.view();
  await c.shot("one-broken");
  c.state.broken = false;
  const back = await c.until(async () => (await c.loadedTiles()).some(isTarget));
  await c.shot("one-recovered");
  if (!back) c.problems.push(`the failed tile did not come back by itself within ${WAIT_MS / 1000} s`);
  const kept = await c.page.evaluate(() => ({ removed: window.__goodRemoved, gone: window.__goodNodes.filter((i) => !i.isConnected || !i.naturalWidth).length, total: window.__goodNodes.length }));
  if (kept.removed.length) c.problems.push(`${kept.removed.length} good tile(s) were taken out of the page`);
  if (kept.gone) c.problems.push(`${kept.gone} of ${kept.total} good tiles are no longer showing`);
  const again = c.state.asked.filter((u) => good.some((g) => g.endsWith(new URL(u).pathname)));
  if (again.length) c.problems.push(`${again.length} good tile(s) were asked for again`);
  const after = await c.view();
  if (Math.abs(before.lat - after.lat) > 1e-9 || Math.abs(before.lng - after.lng) > 1e-9 || before.zoom !== after.zoom) c.problems.push("the map moved");
});

await browser.close();
if (otherScript !== null && !scriptSwapped) { console.log("The other early-map.js was never requested: nothing was tested."); process.exit(2); }
process.exit(failed ? 1 : 0);
