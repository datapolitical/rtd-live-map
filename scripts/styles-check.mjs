// Opens /styles.html on the deployed preview once per base map style in WebKit at 402 wide.
// For every style it records (median of RUNS cold loads, each in a fresh browser context):
//   firstTilesMs  ms from navigation start until the base map finished drawing the first view
//   libsMs        ms until the style's JavaScript had loaded and run
//   kb            kilobytes the page downloaded, split into same-site files and other hosts
// and takes two screenshots: styles-<id>-402.png (Union Station, zoom 15) and
// styles-<id>-z12-402.png (the metro at zoom 12).
// Usage: PREVIEW_URL=https://... node scripts/styles-check.mjs [outDir]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const base = process.env.PREVIEW_URL;
if (!base) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const outDir = process.argv[2] || "styles-results";
const RUNS = 3;
const IDS = ["osm", "ofm-positron", "ofm-dark", "ofm-fiord", "pm-light-leaflet", "pm-dark-leaflet", "pm-dark-gl"];
await mkdir(outDir, { recursive: true });
const browser = await webkit.launch();
const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

async function load(id, query, shot) {
  const context = await browser.newContext({ viewport: { width: 402, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const bytes = { same: 0, other: 0, otherHosts: {} };
  const pending = [];
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  page.on("response", (res) => {
    pending.push((async () => {
      try {
        const len = Number((await res.allHeaders())["content-length"]) || (await res.body()).length;
        const host = new URL(res.url()).host;
        if (host === new URL(base).host) bytes.same += len;
        else { bytes.other += len; bytes.otherHosts[host] = (bytes.otherHosts[host] || 0) + len; }
      } catch {}
    })());
  });
  const entry = { id, firstTilesMs: null, libsMs: null, error: null };
  try {
    await page.goto(`${base}/styles.html?style=${id}${query}`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__stylePerf && (window.__stylePerf.firstTilesMs != null || window.__stylePerf.error), null, { timeout: 30_000 });
    const perf = await page.evaluate(() => window.__stylePerf);
    entry.firstTilesMs = perf.firstTilesMs;
    entry.libsMs = perf.libsMs;
    entry.error = perf.error || null;
    await page.waitForTimeout(2500); // labels and late tiles
    await Promise.all(pending);
    if (shot) await page.screenshot({ path: path.join(outDir, shot) });
  } catch (error) {
    entry.error = error.message.split("\n")[0];
    if (shot) await page.screenshot({ path: path.join(outDir, `failed-${shot}`) }).catch(() => {});
  }
  if (errors.length) entry.error = [entry.error, ...errors.slice(0, 2)].filter(Boolean).join(" | ");
  entry.kbSameSite = Math.round(bytes.same / 1024);
  entry.kbOtherHosts = Math.round(bytes.other / 1024);
  entry.otherHosts = Object.fromEntries(Object.entries(bytes.otherHosts).map(([h, n]) => [h, Math.round(n / 1024)]));
  await context.close();
  return entry;
}

const results = [];
for (const id of IDS) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await load(id, "", i === RUNS - 1 ? `styles-${id}-402.png` : null));
  const metro = await load(id, "&z=12&ll=39.74,-104.99", `styles-${id}-z12-402.png`);
  const last = runs[runs.length - 1];
  results.push({
    id,
    firstTilesMs: median(runs.map((r) => r.firstTilesMs)),
    runsMs: runs.map((r) => r.firstTilesMs),
    libsMs: median(runs.map((r) => r.libsMs)),
    kbSameSite: last.kbSameSite,
    kbOtherHosts: last.kbOtherHosts,
    otherHosts: last.otherHosts,
    metroFirstTilesMs: metro.firstTilesMs,
    error: runs.map((r) => r.error).concat(metro.error).filter(Boolean)[0] || null
  });
}
await browser.close();
await writeFile(path.join(outDir, "styles-results.json"), JSON.stringify({ base, runs: RUNS, results }, null, 2));
console.table(results.map(({ runsMs, otherHosts, ...r }) => ({ ...r, runsMs: runsMs.join("/") })));
for (const r of results) if (r.error) console.log(`::warning::${r.id}: ${r.error}`);
process.exit(results.every((r) => r.firstTilesMs != null) ? 0 : 1);
