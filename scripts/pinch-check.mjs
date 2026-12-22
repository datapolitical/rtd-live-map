// Two-finger pinch that ends between whole zooms: the map must stay where the fingers leave it.
// Chromium with real multi-touch (DevTools Input.dispatchTouchEvent) drives Leaflet's own touch handler; the zoom is sampled
// every frame from the moment the fingers lift until it has been still for a while. Also: double tap and the zoom buttons
// still take one step, and (WebKit, light and dark) close-ups at fractional zooms for a human, with a tile-seam count.
// Usage: PREVIEW_URL=https://... node scripts/pinch-check.mjs [outDir]
//   EXPECT=fail  passes only when the pinch check fails (proves the check catches a map that still snaps)
//   SHOTS=0      skips the WebKit close-ups
import fs from "node:fs";
import { chromium, webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to do."); process.exit(0); }
const out = process.argv[2] || "pinch-results";
fs.mkdirSync(out, { recursive: true });
const expectFail = process.env.EXPECT === "fail";
const CENTER = [39.7502, -104.9962];
const problems = [];
const fail = (m) => { problems.push(m); console.log("FAIL: " + m); };
const note = (m) => console.log(m);

async function openMap(browser, { scheme = "light", touch = true, dpr = 3 } = {}) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: dpr, colorScheme: scheme, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
  const page = await context.newPage();
  await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), CENTER);
  page.on("pageerror", (e) => note("pageerror: " + e.message.slice(0, 200)));
  await page.goto(`${base}/`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 45_000 });
  await page.evaluate(([c]) => window.__leafletMap.setView(c, 14, { animate: false }), [CENTER]);
  return { context, page };
}

// ---- 1. the pinch, in Chromium with real touch points
async function pinch() {
  const browser = await chromium.launch();
  const { context, page } = await openMap(browser);
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const zoom = () => page.evaluate(() => window.__leafletMap.getZoom());
  await page.waitForTimeout(1500);
  const start = await zoom();
  // Fingers 60 px apart spread to 60 * 1.38 px: about +0.47 of a zoom, ends near 14.47.
  const cx = 201, cy = 420, from = 30, to = 30 * 1.38, steps = 24;
  await touch("touchStart", [[cx - from, cy], [cx + from, cy]]);
  for (let i = 1; i <= steps; i++) {
    const d = from + ((to - from) * i) / steps;
    await touch("touchMove", [[cx - d, cy], [cx + d, cy]]);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(120);
  const held = await zoom();
  await page.evaluate(() => {
    const map = window.__leafletMap;
    window.__zoomLog = [];
    const t0 = performance.now();
    const tick = () => { window.__zoomLog.push([Math.round(performance.now() - t0), map.getZoom()]); if (performance.now() - t0 < 2500) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await touch("touchEnd", []);
  await page.waitForTimeout(2800);
  const log = await page.evaluate(() => window.__zoomLog);
  const settled = await zoom();
  const frac = held - Math.floor(held);
  const worst = Math.max(...log.map(([, z]) => Math.abs(z - held)));
  note(`pinch: start ${start.toFixed(3)}, fingers up at ${held.toFixed(3)}, settled at ${settled.toFixed(3)}, largest move after release ${worst.toFixed(3)} (${log.length} samples)`);
  fs.writeFileSync(`${out}/pinch-samples.json`, JSON.stringify({ start, held, settled, worst, log }));
  if (!(Math.abs(held - start) > 0.3)) fail(`the pinch did not zoom (${start} to ${held}): the check itself is broken`);
  else if (frac < 0.2 || frac > 0.8) fail(`the pinch ended near a whole zoom (${held}): not a useful test`);
  if (worst > 0.02) fail(`the zoom moved ${worst.toFixed(3)} after the fingers lifted (held ${held.toFixed(3)}, settled ${settled.toFixed(3)})`);

  // The buttons and a double tap each take one step from a fractional zoom.
  await page.evaluate(() => window.__leafletMap.setView(window.__leafletMap.getCenter(), 13.4, { animate: false }));
  await page.waitForTimeout(300);
  for (const [name, act] of [
    ["zoom in button", () => window.__leafletMap.zoomIn()],
    ["zoom out button", () => window.__leafletMap.zoomOut()]
  ]) {
    const before = await zoom();
    await page.evaluate(act);
    await page.waitForTimeout(900);
    const after = await zoom();
    note(`${name}: ${before.toFixed(2)} -> ${after.toFixed(2)}`);
    if (Math.abs(Math.abs(after - before) - 1) > 0.05) fail(`${name} moved ${(after - before).toFixed(2)}, not one step`);
    await page.evaluate((z) => window.__leafletMap.setZoom(z, { animate: false }), 13.4);
    await page.waitForTimeout(300);
  }
  {
    const before = await zoom();
    const tap = async () => { await touch("touchStart", [[cx, cy]]); await page.waitForTimeout(30); await touch("touchEnd", []); };
    await tap(); await page.waitForTimeout(80); await tap();
    await page.waitForTimeout(1200);
    const after = await zoom();
    note(`double tap: ${before.toFixed(2)} -> ${after.toFixed(2)}`);
    if (Math.abs(after - before - 1) > 0.05) fail(`double tap moved ${(after - before).toFixed(2)}, not one step`);
  }
  // A wheel still snaps to whole zooms on the same page (desktop behaviour is unchanged).
  await context.close();
  await browser.close();
  const wheel = await chromium.launch();
  const w = await openMap(wheel, { touch: false, dpr: 1 });
  await w.page.mouse.move(201, 420);
  await w.page.evaluate(() => window.__leafletMap.setView(window.__leafletMap.getCenter(), 13.5, { animate: false }));
  await w.page.waitForTimeout(500);
  await w.page.mouse.wheel(0, -40);
  await w.page.waitForTimeout(1500);
  const wz = await w.page.evaluate(() => window.__leafletMap.getZoom());
  note(`mouse wheel from 13.5: ${wz}`);
  if (!Number.isInteger(wz)) fail(`the mouse wheel left the zoom at ${wz}, not a whole zoom`);
  await wheel.close();
}

// ---- 2. close-ups at fractional zooms, light and dark, in WebKit, with a tile-seam count
async function shots() {
  const { PNG } = await import("pngjs");
  const browser = await webkit.launch();
  for (const scheme of ["light", "dark"]) {
    const { context, page } = await openMap(browser, { scheme, dpr: 3 });
    await page.addStyleTag({ content: ".leaflet-marker-pane,.leaflet-shadow-pane,.leaflet-overlay-pane,.leaflet-control-container,.vehicle-card,.map-hub-strip,.map-find-chip,.map-find-button,.map-status,.map-debug,.map-options,header{visibility:hidden !important}" }).catch(() => {});
    for (const z of [12.49, 13.51, 14.5]) {
      await page.evaluate(([c, zz]) => window.__leafletMap.setView(c, zz, { animate: false }), [CENTER, z]);
      await page.waitForFunction(() => { const t = [...document.querySelectorAll("#map .leaflet-tile")]; return t.length > 4 && t.every((i) => i.classList.contains("leaflet-tile-loaded")); }, null, { timeout: 25_000 }).catch(() => note(`z${z} ${scheme}: tiles not all loaded`));
      await page.waitForTimeout(800);
      const file = `${out}/z${z}-${scheme}.png`;
      const buf = await page.screenshot({ path: file });
      const png = PNG.sync.read(buf);
      const lum = (x, y) => { const i = (y * png.width + x) * 4; return 0.3 * png.data[i] + 0.59 * png.data[i + 1] + 0.11 * png.data[i + 2]; };
      let rows = 0, cols = 0;
      for (let y = 2; y < png.height - 2; y++) {
        let hit = 0;
        for (let x = 0; x < png.width; x++) { const a = lum(x, y - 1), b = lum(x, y), c = lum(x, y + 1); if (Math.abs(a - c) < 6 && Math.abs(b - a) > 14) hit++; }
        if (hit > png.width * 0.8) rows++;
      }
      for (let x = 2; x < png.width - 2; x++) {
        let hit = 0;
        for (let y = 0; y < png.height; y++) { const a = lum(x - 1, y), b = lum(x, y), c = lum(x + 1, y); if (Math.abs(a - c) < 6 && Math.abs(b - a) > 14) hit++; }
        if (hit > png.height * 0.8) cols++;
      }
      note(`z${z} ${scheme}: tile-seam lines found: ${rows} rows, ${cols} columns`);
      if (rows + cols > 0) note(`WARNING z${z} ${scheme}: ${rows + cols} full-width hairlines (tile seams?)`);
    }
    await context.close();
  }
  await browser.close();
}

await pinch();
if (process.env.SHOTS !== "0") await shots().catch((e) => note("close-ups failed: " + e.message));
if (expectFail) {
  if (!problems.length) { console.log("UNEXPECTED: the check passed on a map that is supposed to fail it"); process.exit(1); }
  console.log(`As expected, the check fails on this map (${problems.length} problem(s)).`);
  process.exit(0);
}
process.exit(problems.length ? 1 : 0);
