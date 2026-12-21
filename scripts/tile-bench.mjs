// Tile load test. For each base map option (OSM, ours light, ours dark) at zoom 14, 15 and 16 over three spots, opens
// /styles.html in a FRESH browser context per run (empty cache, nothing remembered: truly cold) and reads the page's
// two runs: cold (cache skipped) and warm (cache allowed, same context). Zoom 16 is also run with ?reader=legacy
// (PMTiles header, directory, tile) for the before/after of the index. Median and p90 of first-screen ms and KB.
// Usage: PREVIEW_URL=https://... PROFILE=chromium-none|chromium-fast4g|chromium-slow4g|webkit-none RUNS_PER_SPOT=3 \
//        node scripts/tile-bench.mjs [outDir]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL."); process.exit(0); }
const outDir = process.argv[2] || "tile-bench";
await mkdir(outDir, { recursive: true });
const PROFILES = {
  "chromium-none": { engine: chromium },
  "chromium-fast4g": { engine: chromium, net: { latency: 85, down: 9e6 / 8, up: 9e6 / 8 } },
  "chromium-slow4g": { engine: chromium, net: { latency: 150, down: 1.6e6 / 8, up: 0.75e6 / 8 }, cpu: 4 },
  "webkit-none": { engine: webkit }
};
const profileId = process.env.PROFILE || "chromium-none";
const prof = PROFILES[profileId];
const PER_SPOT = Number(process.env.RUNS_PER_SPOT || 3);
const SPOTS = { "union-station": "39.7527,-104.9996", "colfax-broadway": "39.7401,-104.9870", "aurora-metro-center": "39.7086,-104.8182" };
const CELLS = [];
for (const z of [14, 15, 16]) for (const id of ["osm", "own-light", "own-dark"]) CELLS.push({ z, id, reader: "index" });
for (const id of ["own-light", "own-dark"]) CELLS.push({ z: 16, id, reader: "legacy" });

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };
const browser = await prof.engine.launch();
const samples = [];
for (const cell of CELLS) for (const [spot, ll] of Object.entries(SPOTS)) for (let i = 0; i < PER_SPOT; i++) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    if (prof.net || prof.cpu) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      if (prof.net) await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: prof.net.latency, downloadThroughput: prof.net.down, uploadThroughput: prof.net.up });
      if (prof.cpu) await cdp.send("Emulation.setCPUThrottlingRate", { rate: prof.cpu });
    }
    const q = `style=${cell.id}&ll=${ll}&z=${cell.z}${cell.reader === "legacy" ? "&reader=legacy" : ""}`;
    await page.goto(`${base}/styles.html?${q}`, { waitUntil: "commit" });
    await page.waitForFunction((id) => window.__stylesResults && window.__stylesResults[id], cell.id, { timeout: 120_000, polling: 100 });
    const r = await page.evaluate((id) => window.__stylesResults[id], cell.id);
    samples.push({ ...cell, spot, i, coldMs: r.cold.ms, coldKB: r.cold.kb, coldTiles: r.cold.tiles, warmMs: r.warm.ms, warmKB: r.warm.kb });
  } catch (e) {
    samples.push({ ...cell, spot, i, error: String(e.message || e).split("\n")[0] });
  }
  await context.close();
}
await browser.close();

const rows = [];
for (const cell of CELLS) {
  const s = samples.filter((x) => x.z === cell.z && x.id === cell.id && x.reader === cell.reader && !x.error);
  const f = (k) => ({ median: pct(s.map((x) => x[k]), 0.5), p90: pct(s.map((x) => x[k]), 0.9) });
  rows.push({ ...cell, n: s.length, cold: f("coldMs"), coldKB: f("coldKB"), warm: f("warmMs"), warmKB: f("warmKB") });
}
await writeFile(path.join(outDir, `${profileId}.json`), JSON.stringify({ profile: profileId, at: new Date().toISOString(), base, rows, samples }, null, 1));
let md = `### ${profileId}\n\n| zoom | option | reader | runs | cold ms median / p90 | cold KB median / p90 | warm ms median / p90 |\n|---:|---|---|---:|---:|---:|---:|\n`;
for (const r of rows) md += `| ${r.z} | ${r.id} | ${r.id === "osm" ? "-" : r.reader} | ${r.n} | ${r.cold.median} / ${r.cold.p90} | ${r.coldKB.median} / ${r.coldKB.p90} | ${r.warm.median} / ${r.warm.p90} |\n`;
const errs = samples.filter((x) => x.error);
if (errs.length) md += `\n${errs.length} failed runs, first: ${errs[0].error}\n`;
await writeFile(path.join(outDir, `${profileId}.md`), md);
console.log(md);
