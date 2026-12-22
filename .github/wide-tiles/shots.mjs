// BRANCH ONLY (wide-tiles). Opens the built site (dist/ served inside the runner) in WebKit and takes the screenshots
// for the wide tiles: light and dark, zoom 9 and 10, 402x874 and 430x932 centred on downtown and on each far corner of
// the district, and 1920x1080 on downtown. At every view it also counts the tiles that touch the screen and fails when
// one is missing (a blank stand-in for a tile that does not exist) or did not load. No live data: the socket is scripted
// with no vehicles, so the map is drawn clean.
// Usage: PREVIEW_URL=http://127.0.0.1:8080 node shots.mjs <outDir>
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";
import { useFixedFeed } from "../../scripts/test-feed.mjs";
import { readCoverage, districtBox, xToLon, yToLat, DOWNTOWN } from "../../tiles/make-wide.mjs";

const url = process.env.PREVIEW_URL;
const outDir = process.argv[2] || "shots";
await mkdir(outDir, { recursive: true });

const d = districtBox(readCoverage(), 13);
const lon = (x) => xToLon(x, 13), lat = (y) => yToLat(y, 13);
const CENTRES = {
  downtown: [DOWNTOWN.lat, DOWNTOWN.lng],
  "far-northwest": [lat(d.y0), lon(d.x0)], "far-northeast": [lat(d.y0), lon(d.x1)],
  "far-southwest": [lat(d.y1), lon(d.x0)], "far-southeast": [lat(d.y1), lon(d.x1)]
};
const VIEWS = [
  { name: "402x874", w: 402, h: 874, phone: true, centres: Object.keys(CENTRES) },
  { name: "430x932", w: 430, h: 932, phone: true, centres: Object.keys(CENTRES) },
  { name: "1920x1080", w: 1920, h: 1080, phone: false, centres: ["downtown"] }
];

const browser = await webkit.launch();
const results = [];
let failed = false;
for (const scheme of ["light", "dark"]) for (const view of VIEWS) {
  const context = await browser.newContext({ viewport: { width: view.w, height: view.h }, deviceScaleFactor: view.phone ? 2 : 1, hasTouch: view.phone, isMobile: view.phone, colorScheme: scheme, serviceWorkers: "block" });
  const page = await context.newPage();
  const bad = [];
  page.on("response", (r) => { if (/\/tiles\/img\//.test(r.url()) && r.status() >= 400) bad.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  page.on("pageerror", (e) => bad.push(`page error: ${String(e.message || e).slice(0, 120)}`));
  await useFixedFeed(context, page, () => []);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  for (const zoom of [9, 10]) for (const key of view.centres) {
    const [la, lo] = CENTRES[key];
    bad.length = 0;
    await page.evaluate(([a, b, z]) => window.__leafletMap.setView([a, b], z, { animate: false }), [la, lo, zoom]);
    await page.waitForFunction(() => !document.querySelector(".leaflet-tile-loading"), null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const seen = await page.evaluate(() => {
      const map = window.__leafletMap;
      let layer = null;
      map.eachLayer((l) => { if (l._tiles && l._tileZoom !== undefined) layer = l; });
      const out = { zoom: map.getZoom(), tileZoom: layer ? layer._tileZoom : null, visible: 0, blank: [], unloaded: [] };
      if (!layer) return out;
      for (const [k, t] of Object.entries(layer._tiles)) {
        if (!t.current || t.coords.z !== layer._tileZoom) continue;
        const r = t.el.getBoundingClientRect();
        if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight || !r.width) continue;
        out.visible++;
        if (t.el.tagName !== "IMG") out.blank.push(`${t.coords.z}/${t.coords.x}/${t.coords.y}`);
        else if (!t.el.complete || t.el.naturalWidth === 0) out.unloaded.push(`${t.coords.z}/${t.coords.x}/${t.coords.y}`);
      }
      return out;
    });
    const name = `${scheme}-z${zoom}-${view.name}-${key}`;
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    const problem = seen.blank.length || seen.unloaded.length || bad.length || seen.tileZoom !== zoom;
    if (problem) failed = true;
    results.push({ name, ...seen, requestsFailed: [...bad] });
    console.log(`${problem ? "FAIL" : "ok  "} ${name}: tile zoom ${seen.tileZoom}, ${seen.visible} tiles on screen, blank ${seen.blank.length}, not loaded ${seen.unloaded.length}${bad.length ? `, failed requests ${bad.slice(0, 3).join(" | ")}` : ""}`);
  }
  await context.close();
}
await browser.close();
await writeFile(path.join(outDir, "results.json"), JSON.stringify({ centres: CENTRES, results }, null, 2));
process.exit(failed ? 1 : 0);
