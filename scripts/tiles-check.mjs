// Compares the own raster tile variants with OpenStreetMap's tiles in WebKit on a phone-sized view
// (402 x 874 CSS px, 3x). For each variant and zoom (15 centred on Union Station, 13 same centre) it records
// the median of RUNS cold loads: how many tiles, kilobytes of tile files, and the time from navigation start
// to the first and to the last tile finishing. The packed (ownpm-*) variants count every range read of the archives
// (header, directories, tiles), and a whole file when the host answers a range with 200. Takes a screenshot of each.
// Usage: PREVIEW_URL=https://... node scripts/tiles-check.mjs [outDir]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const base = process.env.PREVIEW_URL;
if (!base) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const outDir = process.argv[2] || "tiles-results";
const RUNS = 3;
const IDS = ["osm"];
for (const look of ["dark", "light"]) for (const res of ["1x", "2x"]) for (const f of ["png", "webp-ll", "webp-q80"]) IDS.push(`own-${look}-${res}-${f}`);
for (const look of ["dark", "light"]) for (const res of ["1x", "2x"]) IDS.push(`ownpm-${look}-${res}-webp-q80`);
const ZOOMS = [15, 13];
await mkdir(outDir, { recursive: true });
const browser = await webkit.launch();
const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const isTile = (url) => /\/tiles\/own\/.+\.(png|webp)$/.test(url) || /\/tiles\/own-pm\/.+\.pmtiles$/.test(url) || /tile\.openstreetmap\.org\//.test(url);

async function load(id, zoom, shot) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const tiles = [];
  const pending = [];
  let start = 0;
  page.on("requestfinished", (req) => {
    if (!isTile(req.url())) return;
    const t = Date.now() - start;
    pending.push((async () => {
      let bytes = 0;
      try { bytes = (await req.sizes()).responseBodySize; } catch {}
      if (!bytes) { try { bytes = (await (await req.response()).body()).length; } catch {} }
      tiles.push({ t, bytes });
    })());
  });
  const entry = { tiles: 0, kb: null, firstMs: null, lastMs: null, error: null };
  try {
    start = Date.now();
    await page.goto(`${base}/styles.html?style=${id}&z=${zoom}`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__stylePerf && (window.__stylePerf.firstTilesMs != null || window.__stylePerf.error), null, { timeout: 30_000 });
    await page.waitForTimeout(1500);
    await Promise.all(pending);
    entry.tiles = tiles.length;
    entry.kb = Math.round(tiles.reduce((n, x) => n + x.bytes, 0) / 1024);
    entry.firstMs = tiles.length ? Math.min(...tiles.map((x) => x.t)) : null;
    entry.lastMs = tiles.length ? Math.max(...tiles.map((x) => x.t)) : null;
    if (shot) await page.screenshot({ path: path.join(outDir, shot) });
  } catch (error) {
    entry.error = error.message.split("\n")[0];
    if (shot) await page.screenshot({ path: path.join(outDir, `failed-${shot}`) }).catch(() => {});
  }
  await context.close();
  return entry;
}

const results = [];
for (const id of IDS) {
  for (const zoom of ZOOMS) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await load(id, zoom, i === RUNS - 1 ? `tiles-${id}-z${zoom}.png` : null));
    results.push({
      id, zoom,
      tiles: median(runs.map((r) => r.tiles)),
      kb: median(runs.map((r) => r.kb)),
      firstMs: median(runs.map((r) => r.firstMs)),
      lastMs: median(runs.map((r) => r.lastMs)),
      lastRunsMs: runs.map((r) => r.lastMs).join("/"),
      error: runs.map((r) => r.error).filter(Boolean)[0] || null
    });
  }
}
await browser.close();
await writeFile(path.join(outDir, "tiles-results.json"), JSON.stringify({ base, runs: RUNS, results }, null, 2));
console.table(results);
for (const r of results) if (r.error) console.log(`::warning::${r.id} z${r.zoom}: ${r.error}`);
process.exit(results.every((r) => r.tiles > 0) ? 0 : 1);
