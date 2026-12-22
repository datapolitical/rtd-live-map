// Opens the base map options page (/styles.html) in WebKit on a phone-sized screen, picks each option at
// zoom 13-16 over three spots, waits for its cold and warm runs, and writes the table of numbers and a
// screenshot per option and zoom. Measurement only: it never fails the build on a slow number.
// Usage: PREVIEW_URL=https://... node scripts/styles-check.mjs [outDir]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const outDir = process.argv[2] || "styles-results";
await mkdir(outDir, { recursive: true });
const SPOTS = { "union-station": "39.7527,-104.9996", "colfax-broadway": "39.7401,-104.9870", "aurora-metro-center": "39.7086,-104.8182" };
const ZOOMS = (process.env.ZOOMS || "13,14,15,16").split(",").map(Number);
const IDS = ["osm", "own-light", "own-dark"];

const browser = await webkit.launch();
const rows = [];
for (const [spot, ll] of Object.entries(SPOTS)) for (const z of ZOOMS) for (const id of IDS) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  try {
    await page.goto(`${base}/styles.html?style=${id}&ll=${ll}&z=${z}`, { waitUntil: "load" });
    await page.waitForFunction((i) => window.__stylesResults && window.__stylesResults[i], id, { timeout: 90_000 });
    const result = await page.evaluate((i) => window.__stylesResults[i], id);
    rows.push({ spot, zoom: z, id, ...result, errors });
    await page.screenshot({ path: path.join(outDir, `${spot}-z${z}-${id}.png`) });
  } catch (e) {
    rows.push({ spot, zoom: z, id, error: String(e.message || e), errors });
  }
  await context.close();
}
// The live map itself, light and dark as the phone's setting says, at zoom 14 and 16 after its tiles are in.
for (const scheme of ["light", "dark"]) for (const z of [14, 16]) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  try {
    await page.addInitScript(() => localStorage.setItem("rtd-map-last-place", JSON.stringify([39.7527, -104.9996])));
    await page.goto(`${base}/?cold=1`, { waitUntil: "load" });
    await page.waitForFunction(() => performance.getEntriesByName("tiles-loaded").length > 0, null, { timeout: 30_000 });
    if (z !== 14) await page.evaluate((zz) => window.__leafletMap.setView(window.__leafletMap.getCenter(), zz, { animate: false }), z);
    await page.waitForTimeout(3500);
    await page.screenshot({ path: path.join(outDir, `app-${scheme}-z${z}.png`) });
  } catch (e) { console.log(`app ${scheme} z${z}: ${e.message}`); }
  await context.close();
}
await browser.close();
await writeFile(path.join(outDir, "results.json"), JSON.stringify(rows, null, 1));
const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
let md = "| zoom | option | cold ms | cold KB | tiles | warm ms | warm KB |\n|---:|---|---:|---:|---:|---:|---:|\n";
for (const z of ZOOMS) for (const id of IDS) {
  const r = rows.filter((x) => x.zoom === z && x.id === id && x.cold);
  if (!r.length) { md += `| ${z} | ${id} | no result | | | | |\n`; continue; }
  md += `| ${z} | ${id} | ${med(r.map((x) => x.cold.ms))} | ${med(r.map((x) => x.cold.kb))} | ${med(r.map((x) => x.cold.tiles))} | ${med(r.map((x) => x.warm.ms))} | ${med(r.map((x) => x.warm.kb))} |\n`;
}
// The zoom 16 range requests on repeat: are they cached at the edge (cf-cache-status), and how big is the index?
md += "\n| style | index KB (as sent) | index file | 1st range cf-cache-status | 2nd | 3rd | range ms (3rd) |\n|---|---:|---|---|---|---|---:|\n";
for (const look of ["light", "dark"]) {
  try {
    const m = await (await fetch(`${base}/tiles/manifest/${look}.json`, { cache: "no-store" })).json();
    const ires = await fetch(`${base}/tiles/pm/${look}/${m.index}`, { cache: "no-store", headers: { "accept-encoding": "gzip, br" } });
    const raw = await ires.arrayBuffer();
    const idx = JSON.parse(new TextDecoder().decode(raw));
    const a = idx.archives[0];
    const o = a.o[0], l = a.l[0];
    const st = []; let t3 = 0;
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      const r = await fetch(`${base}/tiles/pm/${look}/${a.file}`, { headers: { range: `bytes=${o}-${o + l - 1}` } });
      await r.arrayBuffer();
      t3 = Math.round(performance.now() - t);
      st.push(`${r.status} ${r.headers.get("cf-cache-status") || "-"}`);
    }
    md += `| ${look} | ${Math.round(raw.byteLength / 1024)} decoded, ${ires.headers.get("content-length") || "?"} B on the wire (${ires.headers.get("content-encoding") || "none"}) | ${m.index} | ${st.join(" | ")} | ${t3} |\n`;
  } catch (e) { md += `| ${look} | error: ${String(e.message || e)} | | | | | |\n`; }
}
await writeFile(path.join(outDir, "results.md"), md);
console.log(md);
