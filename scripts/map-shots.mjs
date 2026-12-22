// Close-ups of the live map in WebKit at phone size, dark at zoom 14, 15 and 16 and light at zoom 15,
// centred between Union Station and 16th & California, with live vehicles drawn. For a human to look at.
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
for (const [scheme, zooms] of [["dark", [14, 15, 16]], ["light", [15]]]) {
  for (const zoom of zooms) {
    const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: scheme });
    const page = await context.newPage();
    try {
      await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), CENTER);
      await page.goto(`${base}/`, { waitUntil: "load" });
      await page.waitForFunction(() => window.__perf && window.__perf.firstVehicle != null, null, { timeout: 30_000 });
      await page.evaluate(([c, z]) => window.__leafletMap.setView(c, z, { animate: false }), [CENTER, zoom]);
      await page.waitForTimeout(5000);
      await page.screenshot({ path: path.join(outDir, `${scheme}-z${zoom}.png`) });
    } catch (e) {
      console.log(`${scheme} z${zoom}: ${e.message}`);
      await page.screenshot({ path: path.join(outDir, `failed-${scheme}-z${zoom}.png`) }).catch(() => {});
    }
    await context.close();
  }
}
await browser.close();
