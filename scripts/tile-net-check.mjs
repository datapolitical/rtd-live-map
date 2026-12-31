// The streets must not stay lost (WebKit, the deployed page, no reload, no map movement). The fault Chris saw: an open page, tiles fine at
// first, later the whole street background gone, the plain ground colour showing, no error anywhere. So these checks lose the tiles
// WITHOUT a tileerror, and judge only the result: tiles on the page, finished, with a real picture, not transparent.
//   1. requests-hang-at-open: every tile request is held open and never answered (no load, no error). Then the network is fine again;
//      the held requests stay dead. The streets must come by themselves.
//   2. flip-and-back-while-hidden: the page is hidden (iPhones flip light and dark for the app switcher's pictures), the colour
//      scheme goes light and back to dark, requests made meanwhile hang for ever. Nothing may be requested for a flip that changes
//      nothing, and the streets must be there when the page is visible again.
//   3. dark-to-light-while-hidden: same, but it ends light: nothing is requested while hidden, the light tiles come when visible.
//   4. stuck-transparent: tiles loaded, but left at opacity 0 (Leaflet's fade never finished). They must show again, without being
//      taken out of the page.
//   5. layer-lost: the tile images, then the whole painted layer, are taken out of the page behind Leaflet's back. They must come back.
//   6. one-tile-hangs-for-ever: one tile's request never answers, however often it is asked: it is replaced a few times and then left
//      alone (no endless loop), and the good tiles around it are never taken out.
//   7. tile-zoom-lost-in-a-move, tile-zoom-lost-with-no-event, zoom-animation-never-ended: the layer itself goes wrong (a handler threw during a reset so the layer lost its zoom; a zoom animation never ended)
//      and the map is dragged to a new area: streets must appear there.
//   8. healthy-page-left-alone: with every tile good, the safety net looks again and again and changes nothing (no tile taken out,
//      no new tile request), and its report for the debug text names the counts.
// Usage: PREVIEW_URL=https://... [EARLY_MAP_FILE=path] node scripts/tile-net-check.mjs [outDir]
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
const TILE = /\/tiles\/img\/[0-9a-f]+\/(dark|light)\/15\/(\d+)\/(\d+)\.webp/;
const WAIT_MS = 30_000;
// The safety net's times, shortened for the check (the page's own are 8 s fair time and a look every 15 s).
const WATCH = { fair: 2500, every: 2000, quick: 1000, settle: 500, stuck: 3000 };

const browser = await webkit.launch();
let failed = false, scriptSwapped = 0;

async function scenario(name, hangAtStart, body, { moves = false } = {}) {
  const problems = [];
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, deviceScaleFactor: 2, colorScheme: "dark", serviceWorkers: "block" });
  const page = await context.newPage();
  // hang: which tile requests are held open for ever (never answered, never failed). requests: every tile request, in order.
  const state = { hang: typeof hangAtStart === "function" ? hangAtStart : hangAtStart ? () => true : () => false, requests: [], held: [] };
  await page.route(/\/tiles\/img\//, (route) => {
    const url = route.request().url();
    state.requests.push(url);
    if (state.hang(url)) { state.held.push(url); return; } // no continue, no fulfill, no abort: the request just never ends
    return route.continue();
  });
  if (otherScript !== null) {
    await page.route(/\/early-map(\.[0-9a-f]+)?\.js(\?|$)/, (route) => { scriptSwapped++; return route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", headers: { "cache-control": "no-store" }, body: otherScript }); });
  }
  await page.addInitScript(([c, watch]) => {
    localStorage.setItem("rtd-map-last-place", JSON.stringify(c));
    window.RTD_TILE_WATCH = watch;
    // A page that can be hidden and shown on command, as the app switcher does.
    window.__hid = false;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => window.__hid });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (window.__hid ? "hidden" : "visible") });
    window.__setHidden = (h) => { window.__hid = h; document.dispatchEvent(new Event("visibilitychange")); };
  }, [CENTER, WATCH]);
  page.on("pageerror", (e) => problems.push(`page error: ${String(e.message || e).slice(0, 160)}`));
  const tiles = () => page.evaluate(() => [...document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile")].filter((i) => /\/15\/\d+\/\d+\.webp/.test(i.src)).map((i) => ({ src: i.src, drawn: i.complete && i.naturalWidth > 0, opacity: i.style.opacity === "" ? 1 : parseFloat(i.style.opacity) })));
  // Showing: on the page, finished, a real picture, not transparent.
  const showing = async () => (await tiles()).filter((t) => t.drawn && t.opacity > 0.99);
  const notShowing = async () => (await tiles()).filter((t) => !t.drawn || t.opacity < 0.99);
  const until = async (fn, ms = WAIT_MS) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await page.waitForTimeout(500); } };
  const allShowing = async (min = 4) => { const [ok, bad] = [await showing(), await notShowing()]; return ok.length >= min && !bad.length ? ok : null; };
  const view = () => page.evaluate(() => { const m = window.__leafletMap || window.__earlyMap; const c = m.getCenter(); return { lat: c.lat, lng: c.lng, zoom: m.getZoom() }; });
  const shot = (step) => page.screenshot({ path: path.join(outDir, `tile-net-${name}-${step}.png`) }).catch(() => {});
  const keepWatch = () => page.evaluate(() => {
    const pane = document.querySelector("#map .leaflet-tile-pane");
    window.__goodNodes = [...pane.querySelectorAll("img.leaflet-tile")].filter((i) => i.complete && i.naturalWidth > 0);
    window.__goodRemoved = 0;
    new MutationObserver((records) => records.forEach((r) => r.removedNodes.forEach((node) => { if (window.__goodNodes.includes(node)) window.__goodRemoved++; }))).observe(pane, { childList: true, subtree: true });
    return window.__goodNodes.length;
  });
  const removedGood = () => page.evaluate(() => window.__goodRemoved);
  try {
    await page.goto(base + "/", { waitUntil: "commit" }); // not "load": that waits for the tiles, and some scenarios never answer them
    await page.waitForFunction(() => window.__leafletMap || window.__earlyMap, null, { timeout: 30_000 });
    await page.evaluate(([c, z]) => { window.__noReload = true; (window.__leafletMap || window.__earlyMap).setView(c, z, { animate: false }); }, [CENTER, ZOOM]);
    const before0 = await view();
    await body({ page, state, problems, tiles, showing, notShowing, allShowing, until, view, shot, keepWatch, removedGood });
    const after0 = await view();
    if (!moves && (Math.abs(before0.lat - after0.lat) > 1e-9 || Math.abs(before0.lng - after0.lng) > 1e-9 || before0.zoom !== after0.zoom)) problems.push("the map moved");
    if (!(await page.evaluate(() => window.__noReload === true))) problems.push("the page was reloaded");
  } catch (error) {
    problems.push(`stopped: ${String(error.message || error).split("\n")[0]}`);
    await page.screenshot({ path: path.join(outDir, `tile-net-${name}-stopped.png`) }).catch(() => {});
  }
  if (problems.length) {
    const text = await page.evaluate(() => (window.__rtdTileWatch ? window.__rtdTileWatch.report().join("\n") : "(no tile safety net on this page)")).catch(() => "(page gone)");
    console.log(text.split("\n").map((l) => `  | ${l}`).join("\n"));
    console.log(`  | tile requests seen by the check: ${state.requests.length}, held: ${state.held.length}`);
  }
  console.log(`${problems.length ? "FAIL" : "PASS"} ${name}${problems.length ? `: ${problems.join("; ")}` : ""}`);
  if (problems.length) failed = true;
  await Promise.race([context.close(), new Promise((r) => setTimeout(r, 8000))]);
}

// Waits for a healthy page first (used by every scenario but the first).
const healthy = async (c) => {
  const ok = await c.until(() => c.allShowing(4), 40_000);
  if (!ok) c.problems.push("the page never showed its tiles at the start, so nothing was tested");
  return !!ok;
};

// Five tiles of zoom 15 never answer (not all of them: a browser allows six connections to one host, and a check that held more would
// block its own repair). The requests that were held stay dead for ever.
const heldAtOpen = new Set();
await scenario("requests-hang-at-open", (url) => { if (!/\/15\//.test(url) || /[?&]r=/.test(url)) return false; if (heldAtOpen.size < 5 || heldAtOpen.has(url)) { heldAtOpen.add(url); return true; } return false; }, async (c) => {
  // Look as soon as three tiles wait on a held request (the net acts on them after its fair time, 2.5 s here, so do not wait longer).
  const waiting = await c.until(async () => ((await c.tiles()).filter((t) => !t.drawn).length >= 3 ? true : null), 15_000);
  if (!waiting) { c.problems.push("fewer than 3 tiles were waiting on a held request, so nothing was tested"); return; }
  await c.shot("held");
  c.state.hang = () => false; // the network is fine; the requests that were held stay dead; nothing else happens
  const back = await c.until(() => c.allShowing(4));
  await c.shot("after");
  if (!back) c.problems.push(`the streets did not come back by themselves within ${WAIT_MS / 1000} s (${(await c.showing()).length} showing, ${(await c.notShowing()).length} not)`);
});

await scenario("flip-and-back-while-hidden", false, async (c) => {
  if (!(await healthy(c))) return;
  const good = await c.keepWatch();
  await c.page.waitForTimeout(1500);
  const asked = c.state.requests.length;
  await c.page.evaluate(() => window.__setHidden(true));
  c.state.hang = () => true; // anything asked for now never answers
  await c.page.emulateMedia({ colorScheme: "light" });
  await c.page.waitForTimeout(300);
  await c.page.emulateMedia({ colorScheme: "dark" });
  await c.page.waitForTimeout(2000);
  if (c.state.held.length) c.problems.push(`${c.state.held.length} tile request(s) were made while the page was hidden for a flip that changed nothing`);
  c.state.hang = () => false;
  await c.page.evaluate(() => window.__setHidden(false));
  const back = await c.until(() => c.allShowing(4));
  await c.shot("after");
  if (!back) c.problems.push(`the streets were not there ${WAIT_MS / 1000} s after the page was visible again (${(await c.showing()).length} showing, ${(await c.notShowing()).length} not)`);
  if (await c.removedGood()) c.problems.push(`${await c.removedGood()} of ${good} good tiles were taken out of the page`);
  void asked;
});

await scenario("dark-to-light-while-hidden", false, async (c) => {
  if (!(await healthy(c))) return;
  await c.page.waitForTimeout(1500);
  await c.page.evaluate(() => window.__setHidden(true));
  c.state.hang = () => true;
  await c.page.emulateMedia({ colorScheme: "light" });
  await c.page.waitForTimeout(2000);
  if (c.state.held.length) c.problems.push(`${c.state.held.length} tile request(s) were made while the page was hidden`);
  c.state.hang = () => false;
  await c.page.evaluate(() => window.__setHidden(false));
  const light = await c.until(async () => { const ok = await c.allShowing(4); return ok && ok.every((t) => /\/light\//.test(t.src)) ? ok : null; });
  await c.shot("after");
  if (!light) c.problems.push(`light tiles were not showing ${WAIT_MS / 1000} s after the page was visible again (${(await c.showing()).length} showing, ${(await c.notShowing()).length} not)`);
});

await scenario("stuck-transparent", false, async (c) => {
  if (!(await healthy(c))) return;
  await c.page.waitForTimeout(1500);
  const good = await c.keepWatch();
  await c.page.evaluate(() => document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile").forEach((i) => { i.style.opacity = "0"; }));
  await c.shot("transparent");
  if (!(await c.notShowing()).length) { c.problems.push("the tiles could not be made transparent, so nothing was tested"); return; }
  const back = await c.until(() => c.allShowing(4));
  await c.shot("after");
  if (!back) c.problems.push(`the tiles were still transparent ${WAIT_MS / 1000} s later (${(await c.notShowing()).length} of ${good})`);
  else if (await c.removedGood()) c.problems.push(`${await c.removedGood()} of ${good} tiles were taken out to show them again; the pictures were fine`);
});

await scenario("layer-lost", false, async (c) => {
  if (!(await healthy(c))) return;
  await c.page.waitForTimeout(1500);
  // 1. the tile images vanish from the page without Leaflet being told
  await c.page.evaluate(() => document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile").forEach((i) => i.remove()));
  if ((await c.tiles()).length) { c.problems.push("the tiles could not be taken out, so nothing was tested"); return; }
  await c.shot("images-gone");
  const first = await c.until(() => c.allShowing(4));
  if (!first) { c.problems.push(`the tile images were taken out and did not come back within ${WAIT_MS / 1000} s`); return; }
  // 2. the whole painted layer goes
  await c.page.waitForTimeout(1000);
  await c.page.evaluate(() => { document.querySelectorAll("#map .leaflet-tile-pane > .leaflet-layer").forEach((l) => l.remove()); });
  if ((await c.tiles()).length) { c.problems.push("the layer could not be taken out, so nothing was tested"); return; }
  await c.shot("layer-gone");
  const second = await c.until(() => c.allShowing(4));
  await c.shot("after");
  if (!second) c.problems.push(`the painted layer was taken out and did not come back within ${WAIT_MS / 1000} s`);
});

const isTarget = (url) => { const m = TILE.exec(url); return !!m && +m[2] === TX && +m[3] === TY; };
await scenario("one-tile-hangs-for-ever", isTarget, async (c) => {
  const ready = await c.until(async () => { const ok = (await c.showing()).filter((t) => !isTarget(t.src)); return ok.length >= 4 ? ok : null; }, 40_000);
  if (!ready) { c.problems.push("the page did not show good tiles around the held one, so nothing was tested"); return; }
  const good = await c.keepWatch();
  await c.page.waitForTimeout(22_000);
  const asks = c.state.requests.filter(isTarget).length;
  await c.shot("after");
  if (asks < 2) c.problems.push(`the tile that never answers was asked for ${asks} time(s): nothing replaced it`);
  if (asks > 6) c.problems.push(`the tile that never answers was asked for ${asks} times: the safety net loops`);
  if (await c.removedGood()) c.problems.push(`${await c.removedGood()} of ${good} good tiles were taken out of the page`);
  const others = c.state.requests.filter((u) => !isTarget(u) && TILE.test(u));
  if (new Set(others).size !== others.length) c.problems.push(`${others.length - new Set(others).size} good tile(s) were asked for again`);
});

// The layer's own state goes wrong while the page carries on: tiles stop coming for a view that moves (Chris: dragging the map to a new
// area stayed blank, the vehicle badges kept moving with the map).
const layerOf = `(() => { const m = window.__leafletMap || window.__earlyMap; let found = null; m.eachLayer((l) => { if (l._tiles && l._tileZoom !== undefined && !found) found = l; }); return found; })()`;
await scenario("tile-zoom-lost-in-a-move", false, async (c) => {
  if (!(await healthy(c))) return;
  await c.page.waitForTimeout(1500);
  // A handler that throws while the map is reset (setView without animation, to a place a screen away): Leaflet's "viewreset", which
  // gives the layer its zoom back, never fires. This is what a throw between Leaflet's two reset events does to the layer.
  const state = await c.page.evaluate((lookup) => {
    const m = window.__leafletMap || window.__earlyMap; const throwing = () => { throw new Error("a handler that throws"); };
    const layer = eval(lookup); // found before the reset: afterwards it has no zoom, and the lookup asks for one
    if (!layer) return { tileZoom: "layer not found by the check" };
    m.on("moveend", throwing);
    try { m.setView([39.7502, -104.9762], 15, { animate: false }); } catch (e) { /* the throw reaches here */ }
    m.off("moveend", throwing);
    return { tileZoom: layer._tileZoom };
  }, layerOf).catch((e) => ({ error: String(e) }));
  if (state.error) { c.problems.push(`the check could not set the state: ${state.error.split("\n")[0]}`); return; }
  if (state.tileZoom !== undefined) { c.problems.push(`the layer still had its zoom (${state.tileZoom}) right after the failed reset, so nothing was tested`); return; }
  // No touch, no reload: the streets must come back by themselves.
  const alone = await c.until(() => c.allShowing(4));
  await c.shot("alone");
  if (!alone) { c.problems.push(`no streets came back by themselves ${WAIT_MS / 1000} s after a map reset that threw (${(await c.showing()).length} showing, ${(await c.tiles()).length} tile elements)`); return; }
  // Then the rider drags the map around.
  await c.page.evaluate(() => { const m = window.__leafletMap || window.__earlyMap; for (const [dx, dy] of [[120, 0], [0, 150], [-90, 40]]) m.panBy([dx, dy], { animate: false }); });
  await c.page.waitForTimeout(800);
  await c.shot("dragged");
  const back = await c.until(() => c.allShowing(4));
  await c.shot("after");
  if (!back) c.problems.push(`the map showed no streets for the new area ${WAIT_MS / 1000} s after it was dragged (${(await c.showing()).length} showing, ${(await c.tiles()).length} tile elements)`);
}, { moves: true });

// The same state, made by Leaflet's own call and not by a throw, so the layer is not rescued by the reset guard: only the safety net's
// own look can find it (nothing moves, nothing fires).
await scenario("tile-zoom-lost-with-no-event", false, async (c) => {
  if (!(await healthy(c))) return;
  await c.page.waitForTimeout(1500);
  const state = await c.page.evaluate((lookup) => { const layer = eval(lookup); if (!layer) return { error: "layer not found by the check" }; layer._invalidateAll(); return { tileZoom: layer._tileZoom, tiles: document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile").length }; }, layerOf).catch((e) => ({ error: String(e) }));
  if (state.error) { c.problems.push(`the check could not set the state: ${String(state.error).split("\n")[0]}`); return; }
  if (state.tileZoom !== undefined || state.tiles) { c.problems.push(`the layer was not left empty and without a zoom (${state.tileZoom}, ${state.tiles} tiles), so nothing was tested`); return; }
  await c.shot("lost");
  const back = await c.until(() => c.allShowing(4));
  await c.shot("after");
  if (!back) c.problems.push(`the streets did not come back by themselves ${WAIT_MS / 1000} s after the layer lost its zoom (${(await c.showing()).length} showing, ${(await c.tiles()).length} tile elements)`);
});

await scenario("zoom-animation-never-ended", false, async (c) => {
  if (!(await healthy(c))) return;
  await c.page.waitForTimeout(1500);
  // A zoom animation cut off by a suspension: map._animatingZoom stays true, and the layer ignores every later move.
  await c.page.evaluate(() => { const m = window.__leafletMap || window.__earlyMap; m._animatingZoom = true; for (let i = 0; i < 3; i++) m.panBy([300, 0], { animate: false }); });
  await c.page.waitForTimeout(800);
  await c.shot("dragged");
  const back = await c.until(() => c.allShowing(4));
  await c.shot("after");
  if (!back) c.problems.push(`the map showed no streets for the new area ${WAIT_MS / 1000} s after it was dragged with a zoom animation stuck (${(await c.showing()).length} showing, ${(await c.tiles()).length} tile elements)`);
}, { moves: true });

await scenario("healthy-page-left-alone", false, async (c) => {
  if (!(await healthy(c))) return;
  await c.page.waitForTimeout(1500);
  const good = await c.keepWatch();
  const asked = c.state.requests.length;
  await c.page.waitForTimeout(12_000);
  if (await c.removedGood()) c.problems.push(`${await c.removedGood()} of ${good} good tiles were taken out of the page`);
  if (c.state.requests.length !== asked) c.problems.push(`${c.state.requests.length - asked} tile request(s) were made on a page whose tiles were all good`);
  const watch = await c.page.evaluate(() => (window.__rtdTileWatch ? { scans: window.__rtdTileWatch.scans, acts: window.__rtdTileWatch.acts, errors: window.__rtdTileWatch.errors, lastError: window.__rtdTileWatch.lastError, report: window.__rtdTileWatch.report() } : null));
  if (!watch) { c.problems.push("the page has no tile safety net (window.__rtdTileWatch)"); return; }
  if (watch.scans < 3) c.problems.push(`the safety net looked only ${watch.scans} time(s) in 12 s`);
  if (watch.acts) c.problems.push(`the safety net acted ${watch.acts} time(s) on a healthy page`);
  if (watch.errors) c.problems.push(`the safety net's own check failed ${watch.errors} time(s): ${watch.lastError}`);
  const text = watch.report.join("\n");
  for (const need of [/tiles now: expected \d+, present \d+, loaded \d+, broken 0, still loading 0/, /tile layer: zoom 15/, /colour scheme:/, /last hidden/, /tile safety net: \d+ looks/, /tile layer internals: _tileZoom 15, map zoom animation off, tiles in the layer \d+/, /uncaught errors: 0/]) if (!need.test(text)) problems_push(c, `the debug report lacks ${need}`);
  console.log(text.split("\n").map((l) => `  | ${l}`).join("\n"));
});
function problems_push(c, text) { c.problems.push(text); }

await browser.close();
if (otherScript !== null && !scriptSwapped) { console.log("The other early-map.js was never requested: nothing was tested."); process.exit(2); }
process.exit(failed ? 1 : 0);
