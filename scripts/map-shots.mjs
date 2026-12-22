// Close-ups of the live map in WebKit at phone size, dark at zoom 13 to 16, light at zoom 15, and both zoomed out past the edge of the tiles (9 and 10),
// centred between Union Station and 16th & California, with live vehicles drawn. Then, in light and dark at 375, 402 and 430 wide: the opening view,
// the search panel open with a route typed, the settings open, and a tapped bus's card (ui-<scheme>-<width>-<view>.png). For a human to look at.
// Usage: PREVIEW_URL=https://preview-live.chrisfnicholson.com node scripts/map-shots.mjs [outDir]
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to do."); process.exit(0); }
const outDir = process.argv[2] || "map-shots";
await mkdir(outDir, { recursive: true });
const CENTER = [39.7502, -104.9962];
const browser = await webkit.launch();
for (const [scheme, zooms] of [["dark", [9, 10, 13, 14, 15, 16]], ["light", [9, 15]]]) {
  for (const zoom of zooms) {
    const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: scheme, timezoneId: "America/Denver" });
    const page = await context.newPage();
    try {
      await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), CENTER);
      await page.goto(`${base}/`, { waitUntil: "load" });
      await page.waitForFunction(() => window.__perf && window.__perf.firstVehicle != null, null, { timeout: 30_000 });
      await page.evaluate(([c, z]) => window.__leafletMap.setView(c, z, { animate: false }), [CENTER, zoom]);
      await page.waitForTimeout(5000);
      await page.screenshot({ path: path.join(outDir, `${scheme}-z${zoom}.png`) });
      const inView = await page.evaluate(() => [...document.querySelectorAll(".vehicle-marker-wrap")].filter((e) => { const r = e.getBoundingClientRect(); return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; }).length);
      const ground = await page.evaluate(() => getComputedStyle(document.getElementById("map")).backgroundColor);
      console.log(`${scheme} z${zoom}: ${inView} vehicle badges in view, ground ${ground}`);
    } catch (e) {
      console.log(`${scheme} z${zoom}: ${e.message}`);
      await page.screenshot({ path: path.join(outDir, `failed-${scheme}-z${zoom}.png`) }).catch(() => {});
    }
    await context.close();
  }
}

// The page's own controls in both colour schemes at the three phone widths.
for (const scheme of ["light", "dark"]) {
  for (const width of [375, 402, 430]) {
    const name = `ui-${scheme}-${width}`;
    const context = await browser.newContext({ viewport: { width, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: scheme, timezoneId: "America/Denver" });
    const page = await context.newPage();
    try {
      await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), CENTER);
      await page.goto(`${base}/`, { waitUntil: "load" });
      await page.waitForFunction(() => window.__perf && window.__perf.firstVehicle != null, null, { timeout: 30_000 });
      await page.evaluate((c) => window.__leafletMap.setView(c, 14, { animate: false }), CENTER);
      await page.waitForTimeout(5000);
      await page.screenshot({ path: path.join(outDir, `${name}-open.png`) });
      const buses = await page.evaluate(() => [...document.querySelectorAll(".vehicle-marker-wrap:not(.vehicle-unassigned):not(.vehicle-inferred) .vehicle-badge")].filter((e) => e.textContent.trim()).length);
      console.log(`${name}: ${buses} route badges on the map`);

      await page.locator("#map-find-toggle").tap();
      await page.waitForSelector("#map-find-panel:not([hidden])", { timeout: 5000 });
      await page.waitForFunction(() => window.__find !== undefined, null, { timeout: 15_000 });
      await page.keyboard.type("15", { delay: 40 });
      await page.waitForSelector("#map-find-results .map-find-row, #map-find-results .map-find-none", { timeout: 5000 });
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(outDir, `${name}-search.png`) });
      await page.locator("#map-find-close").tap();
      await page.waitForTimeout(300);

      await page.locator("#map-options-toggle").tap();
      await page.waitForSelector("#map-options-panel:not([hidden])", { timeout: 5000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(outDir, `${name}-settings.png`) });
      await page.locator("#map-options-toggle").tap();
      await page.waitForTimeout(300);

      // A bus in the open part of the map.
      const points = await page.evaluate(() => {
        const found = [];
        for (const el of document.querySelectorAll(".vehicle-marker-wrap:not(.vehicle-unassigned):not(.vehicle-inferred) .vehicle-badge")) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.left > 20 && r.right < window.innerWidth - 64 && r.top > 60 && r.bottom < window.innerHeight - 95) found.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
        }
        return found.slice(0, 4);
      });
      if (!points.length) console.log(`${name}: no bus in the open part of the map to tap`);
      for (const point of points) {
        await page.mouse.click(point.x, point.y);
        try { await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden, null, { timeout: 4000 }); break; } catch { /* the next bus */ }
      }
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(outDir, `${name}-card.png`) });
    } catch (e) {
      console.log(`${name}: ${e.message}`);
      await page.screenshot({ path: path.join(outDir, `failed-${name}.png`) }).catch(() => {});
    }
    await context.close();
  }
}
await browser.close();
