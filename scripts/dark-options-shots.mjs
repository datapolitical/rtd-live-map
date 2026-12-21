// Opens the dark map options page (/dark-options) in WebKit at iPhone size on the custom preview domain, one panel at a
// time (?only=<id>), waits for the tiles and the live vehicles, and saves a screenshot of the screen. Also scrolls the whole
// page to check that panels build lazily. Fails when a panel has no tiles or the page raises an error.
// Usage: PREVIEW_URL=https://preview-live.chrisfnicholson.com node scripts/dark-options-shots.mjs [outDir]
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to do."); process.exit(0); }
const outDir = process.argv[2] || "dark-options-shots";
await mkdir(outDir, { recursive: true });
const IDS = (process.env.IDS || "a,c,f,i,n").split(",");
const failures = [];
const browser = await webkit.launch();

async function open(query) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  await page.goto(`${base}/dark-options?${query}`, { waitUntil: "load" });
  return { context, page, errors };
}
const tilesIn = (page, id) => page.evaluate((i) => [...document.querySelectorAll(`#panel-${i} img.leaflet-tile`)].filter((t) => t.complete && t.naturalWidth > 1).length, id);

for (const id of IDS) {
  const { context, page, errors } = await open(`only=${id}&z=15&spot=downtown`);
  try {
    await page.waitForFunction((i) => document.querySelectorAll(`#panel-${i} img.leaflet-tile`).length > 0, id, { timeout: 30_000 });
    await page.waitForFunction((i) => [...document.querySelectorAll(`#panel-${i} img.leaflet-tile`)].every((t) => t.complete), id, { timeout: 30_000 });
    await page.waitForFunction(() => window.__darkOptions && window.__darkOptions.vehicles.length > 0, null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const tiles = await tilesIn(page, id);
    const badges = await page.evaluate((i) => document.querySelectorAll(`#panel-${i} .vehicle-badge, #panel-${i} .vehicle-freeride-marker`).length, id);
    console.log(`panel ${id}: ${tiles} tiles drawn, ${badges} vehicle markers`);
    if (tiles < 4) failures.push(`panel ${id}: only ${tiles} tiles drawn`);
    await page.screenshot({ path: path.join(outDir, `panel-${id}.png`) });
  } catch (e) {
    failures.push(`panel ${id}: ${e.message}`);
    await page.screenshot({ path: path.join(outDir, `failed-${id}.png`) }).catch(() => {});
  }
  if (errors.length) failures.push(`panel ${id} page errors: ${errors.join("; ")}`);
  await context.close();
}

// Lazy loading: scroll the whole page; only the panels near the screen hold a map, and every panel gets its tiles.
{
  const { context, page, errors } = await open("z=14&spot=colfax");
  try {
    const total = await page.evaluate(() => document.querySelectorAll(".do-panel").length);
    let maxBuilt = 0;
    const seen = new Set();
    for (let y = 0; y < 14 * 900; y += 420) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(350);
      const state = await page.evaluate(() => window.__darkOptions.panels.filter((p) => p.map).map((p) => p.id));
      maxBuilt = Math.max(maxBuilt, state.length);
      for (const id of state) seen.add(id);
    }
    console.log(`lazy check: ${total} panels, at most ${maxBuilt} maps built at once, ${seen.size} built over the scroll`);
    if (total !== 14) failures.push(`expected 14 panels, found ${total}`);
    if (maxBuilt > 6) failures.push(`${maxBuilt} maps built at once: panels are not lazy`);
    if (seen.size < 14) failures.push(`only ${seen.size} of 14 panels were built while scrolling`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(outDir, "top-z14-colfax.png") });
  } catch (e) { failures.push(`scroll check: ${e.message}`); }
  if (errors.length) failures.push(`scroll check page errors: ${errors.join("; ")}`);
  await context.close();
}
await browser.close();
if (failures.length) { console.log("FAILED:\n" + failures.join("\n")); process.exit(1); }
console.log("dark options page: ok");
