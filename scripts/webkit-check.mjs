// Opens the deployed page in WebKit at phone widths and measures two things:
//   first vehicle  ms from navigation start until a vehicle badge was drawn (target 1500)
//   tap to stops   ms from tapping a vehicle until its upcoming stops were drawn (target 1000)
// Usage: PREVIEW_URL=https://... node scripts/webkit-check.mjs [outDir]
// Writes results.json and screenshots per width to outDir (default webkit-results).
// It exits non-zero only when the page never drew a vehicle; a missed target is
// reported as a warning, because a shared CI runner is slower than a phone on Wi-Fi.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const url = process.env.PREVIEW_URL;
if (!url) {
  console.log("No PREVIEW_URL: nothing to check.");
  process.exit(0);
}
const outDir = process.argv[2] || "webkit-results";
const WIDTHS = [375, 402, 430];
const TARGETS = { firstVehicleMs: 1500, tapToStopsMs: 1000 };
await mkdir(outDir, { recursive: true });

const browser = await webkit.launch();
const results = [];
let failed = false;
for (const width of WIDTHS) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const entry = { width, firstVehicleMs: null, tapToStopsMs: null, notes: [] };
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  try {
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__perf && window.__perf.firstVehicle != null, null, { timeout: 20_000 });
    entry.firstVehicleMs = await page.evaluate(() => window.__perf.firstVehicle);
    await page.screenshot({ path: path.join(outDir, `map-${width}.png`) });

    // Tap a drawn vehicle that has a route, in the open part of the map.
    const point = await page.evaluate(() => {
      for (const el of document.querySelectorAll(".vehicle-marker-wrap:not(.vehicle-unassigned):not(.vehicle-inferred) .vehicle-badge")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.left > 40 && r.right < window.innerWidth - 40 && r.top > 160 && r.bottom < window.innerHeight - 80) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      return null;
    });
    if (!point) entry.notes.push("no vehicle in the open part of the map to tap");
    else {
      await page.mouse.click(point.x, point.y);
      try {
        await page.waitForFunction(() => window.__perf.stops != null, null, { timeout: 10_000 });
        entry.tapToStopsMs = await page.evaluate(() => window.__perf.stops - window.__perf.tap);
      } catch {
        entry.notes.push("the stops did not arrive within 10 s");
      }
      await page.screenshot({ path: path.join(outDir, `card-${width}.png`) });
    }
  } catch (error) {
    failed = true;
    entry.notes.push(`no vehicle was drawn: ${error.message.split("\n")[0]}`);
    await page.screenshot({ path: path.join(outDir, `failed-${width}.png`) }).catch(() => {});
  }
  if (errors.length) entry.notes.push(`page errors: ${errors.slice(0, 3).join(" | ")}`);
  if (entry.firstVehicleMs != null && entry.firstVehicleMs > TARGETS.firstVehicleMs) console.log(`::warning::${width}px: first vehicle at ${entry.firstVehicleMs} ms (target ${TARGETS.firstVehicleMs})`);
  if (entry.tapToStopsMs != null && entry.tapToStopsMs > TARGETS.tapToStopsMs) console.log(`::warning::${width}px: tap to stops ${entry.tapToStopsMs} ms (target ${TARGETS.tapToStopsMs})`);
  results.push(entry);
  await context.close();
}
await browser.close();
await writeFile(path.join(outDir, "results.json"), JSON.stringify({ url, targets: TARGETS, results }, null, 2));
console.table(results.map(({ notes, ...rest }) => ({ ...rest, notes: notes.join("; ") })));
process.exit(failed ? 1 : 0);
