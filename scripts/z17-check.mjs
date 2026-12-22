// Zoom 17 checks and pictures, on a built dist/ (with tiles-17.tar overlaid) served by scripts/serve-range.mjs:
//   1. at page open, and while zooming up to 16.4, no zoom 17 index, archive or manifest is requested;
//   2. past 16.5 the zoom 17 manifest, index and ranges of the archives are requested;
//   3. where a zoom 17 tile does not exist the stretched zoom 16 tile shows (the square is not blank), and the same on a deploy
//      without the zoom 17 files at all;
//   4. pictures at 16.4, 16.6, 17, 17.5 and 18, dark and light, in the middle of coverage and at its edge, with and without zoom 17.
// Also: every zoom 16 tile of the map has all four zoom 17 children; pictures at zoom 17 of the places where names were once cut.
// Usage: node scripts/z17-check.mjs <dist> <list17.json> <outDir> [oldList.json]     Needs playwright and sharp.
// (oldList: the earlier 500 m list; two places on its old edge are drawn as pictures.)
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { chromium, webkit } from "playwright";
import { serve } from "./serve-range.mjs";

const [dist, listFile, outDir, oldListFile] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const list = JSON.parse(fs.readFileSync(listFile, "utf8"));
const results = { checks: [], notes: [] };
const have = new Set(list.map((t) => t.x * 131072 + t.y));
const lat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const lon = (x, z) => (x / 2 ** z) * 360 - 180;
// (an even x keeps the missing neighbour inside the same zoom 16 tile, so the stretched tile it shows through exists)
// centre of coverage: a tile near Union Station; edge: the boundary between a covered tile and the missing one to its east
const tx = (lo) => ((lo + 180) / 360) * 2 ** 17, ty = (la) => ((1 - Math.log(Math.tan((la * Math.PI) / 180) + 1 / Math.cos((la * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 17;
const ux = tx(-105.0), uy = ty(39.7527); // Union Station
const mid = list.reduce((b, t) => (Math.hypot(t.x - ux, t.y - uy) < Math.hypot(b.x - ux, b.y - uy) ? t : b), list[0]);
const EDGE = [39.79271, -104.97162]; // Heron Pond and East 54th Avenue, where names were cut on the old 500 m line
const MID = [lat(mid.y + 0.5, 17), lon(mid.x + 0.5, 17)];
console.log("mid", MID, "edge", EDGE);
// every zoom 16 tile of the map has all four children, and nothing else is in the list
{
  const text = fs.readFileSync(new URL("../public/tile-coverage.js", import.meta.url), "utf8");
  const cov = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).zooms["16"];
  let parents = 0, missingKids = 0; const want = new Set();
  for (const [y, runs] of cov) for (const [x0, x1] of runs) for (let x = x0; x <= x1; x++) { parents++; for (const dx of [0, 1]) for (const dy of [0, 1]) { want.add((x * 2 + dx) * 131072 + y * 2 + dy); if (!have.has((x * 2 + dx) * 131072 + y * 2 + dy)) missingKids++; } }
  results.checks.push({ name: "every zoom 16 tile has all four zoom 17 children", ok: missingKids === 0 && have.size === want.size, detail: `${parents} zoom 16 tiles, ${have.size} zoom 17 tiles, ${missingKids} children missing` });
  console.log(`${missingKids === 0 && have.size === want.size ? "PASS" : "FAIL"} every zoom 16 tile has all four zoom 17 children ${parents} zoom 16 tiles, ${have.size} zoom 17 tiles, ${missingKids} missing`);
}

const check = (name, ok, detail = "") => { results.checks.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };

async function open(browserType, origin, scheme, center, { phone = true } = {}) {
  const browser = await browserType.launch();
  const context = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2, colorScheme: scheme, timezoneId: "America/Denver", serviceWorkers: "block" });
  const page = await context.newPage();
  const requests = [];
  page.on("request", (r) => requests.push({ url: r.url(), range: r.headers().range || "" }));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), center);
  await page.goto(origin + "/", { waitUntil: "load" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30000 });
  return { browser, context, page, requests, errors };
}
const view = (page, c, z) => page.evaluate(([c, z]) => { const m = window.__leafletMap; m.options.zoomSnap = 0; m.options.zoomDelta = 0.5; m.setView(c, z, { animate: false }); }, [c, z]);
const settle = async (page) => { await page.waitForLoadState("networkidle").catch(() => {}); await page.waitForTimeout(3500); };
const z17Urls = (reqs) => reqs.filter((r) => /z17-|index17|-17\.json/.test(r.url));
const stddev = async (buf, region) => { const { data } = await sharp(buf).extract(region).greyscale().raw().toBuffer({ resolveWithObject: true }); const mean = data.reduce((a, b) => a + b, 0) / data.length; return Math.sqrt(data.reduce((a, b) => a + (b - mean) ** 2, 0) / data.length); };

const full = await serve(dist, {});
const none = await serve(dist, { hide: /(z17-|index17|-17\.json)/ });

// 1 and 2: requests, chromium
{
  const s = await open(chromium, full.origin, "dark", MID);
  await s.page.route(/z17-.*\.pmtiles/, (route) => { const m = /bytes=(\d+)-/.exec(route.request().headers().range || ""); return m && Number(m[1]) % 2 === 0 ? route.abort() : route.continue(); });
  await settle(s.page);
  check("no zoom 17 request at page open", z17Urls(s.requests).length === 0, `${s.requests.length} requests`);
  for (const z of [15, 16, 16.4]) { await view(s.page, MID, z); await settle(s.page); }
  check("no zoom 17 request up to zoom 16.4", z17Urls(s.requests).length === 0);
  await view(s.page, MID, 16.6); await settle(s.page);
  const u = z17Urls(s.requests);
  check("zoom 17 manifest, index and archive ranges are requested from 16.6", u.some((r) => /-17\.json/.test(r.url)) && u.some((r) => /index17-/.test(r.url)) && u.some((r) => /z17-.*\.pmtiles/.test(r.url) && r.range), `${u.length} requests`);
  check("the zoom 17 index is fetched once", u.filter((r) => /index17-/.test(r.url)).length === 1);
  // 3: a missing tile shows the stretched one: half of the zoom 17 archive reads fail (by the start of the range); the squares that get no
  // picture must show the zoom 16 tile below them, not a blank
  await view(s.page, MID, 17.1); await view(s.page, MID, 17); await settle(s.page);
  const shot = await s.page.screenshot();
  const rects = await s.page.evaluate(() => [...document.querySelectorAll(".leaflet-layer img")].filter((i) => !i.getAttribute("src") && i.getBoundingClientRect().width > 100).map((i) => { const r = i.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
  const vis = rects.map((r) => { const x = Math.max(r.x, 0), y = Math.max(r.y, 0); return { x, y, w: Math.min(r.x + r.w, 430) - x, h: Math.min(r.y + r.h, 932) - y }; }).filter((r) => r.w > 40 && r.h > 40);
  check("some zoom 17 tiles are missing in this view (half of the archive reads fail)", vis.length > 0, `${vis.length} empty squares in view`);
  let ok = vis.length > 0; const sds = [];
  for (const r of vis) { const sd = await stddev(shot, { left: r.x * 2, top: r.y * 2, width: r.w * 2, height: r.h * 2 }); sds.push(Math.round(sd * 10) / 10); if (sd < 2) ok = false; }
  check("a missing zoom 17 tile shows the stretched zoom 16 tile (its square is not blank)", ok, `std dev of grey levels per empty square: ${sds.join(", ")}`);
  check("no page errors", s.errors.length === 0, s.errors.slice(0, 2).join("; "));
  await s.browser.close();
}
// without the zoom 17 files at all: nothing blank
{
  const s = await open(chromium, none.origin, "light", MID);
  await view(s.page, MID, 17); await settle(s.page);
  const shot = await s.page.screenshot();
  const sd = await stddev(shot, { left: 0, top: 200, width: 860, height: 1400 });
  check("a deploy without zoom 17 draws the stretched zoom 16 map at zoom 17", sd > 8, `std dev ${Math.round(sd * 10) / 10}`);
  check("no page errors without the asset", s.errors.length === 0, s.errors.slice(0, 2).join("; "));
  await s.browser.close();
}
// 4: pictures, WebKit, with and without zoom 17 (the layer must be on top, so the two differ), and the stacking
const ZS = [16.4, 16.6, 17, 17.5, 18];
const shots = {};
for (const scheme of ["dark", "light"]) {
  for (const [label, center, srv, name] of [["mid", MID, full, ""], ["edge", EDGE, full, ""], ["mid", MID, none, "-no17"], ["edge", EDGE, none, "-no17"]]) {
    const s = await open(webkit, srv.origin, scheme, center);
    for (const z of ZS) {
      if (name && ![16.6, 17, 17.5].includes(z)) continue;
      await view(s.page, center, z); await settle(s.page);
      const n17 = () => s.page.evaluate(() => { const l = Object.values(window.__leafletMap._layers).find((x) => x.options && x.options && x.options.minNativeZoom === 17); return l ? { tileZoom: l._tileZoom, tiles: Object.keys(l._tiles).length, withSrc: Object.values(l._tiles).filter((t) => t.el.getAttribute("src")).length, opacity: l.getContainer().style.opacity } : null; });
      if (!name) { let d = await n17(); console.log("layer17", scheme, label, z, JSON.stringify(d)); if (d && d.tiles && !d.withSrc) { await s.page.waitForTimeout(6000); d = await n17(); console.log("layer17 after a longer wait", JSON.stringify(d)); } }
      const buf = await s.page.screenshot({ path: path.join(outDir, `${scheme}-${label}${name}-z${z}.png`) });
      shots[`${scheme}-${label}${name}-z${z}`] = buf;
      if (!name && label === "mid" && z === 17) {
        const st = await s.page.evaluate(() => Object.values(window.__leafletMap._layers).filter((l) => l.getContainer && l.options && "minNativeZoom" in l.options).map((l) => ({ is17: l.options.minNativeZoom === 17, z: Number(l.getContainer().style.zIndex) || 0 })));
        const l17 = st.find((l) => l.is17), l16 = st.find((l) => !l.is17);
        check(`${scheme}: the zoom 17 layer stacks above the zoom 16 layer`, !!l17 && !!l16 && l17.z > l16.z, JSON.stringify(st));
        const broken = await s.page.evaluate(() => [...document.querySelectorAll(".leaflet-layer img")].filter((i) => i.getAttribute("src") && (!i.complete || i.naturalWidth === 0)).length);
        check(`${scheme}: no tile picture is broken in WebKit`, broken === 0, `${broken} broken`);
      }
    }
    await s.browser.close();
  }
}
// pictures at zoom 17 of the places where names were once cut (the old 500 m line), dark and light
{
  const places = { heron: EDGE, downtown: MID, ave13: [39.7370, -104.9407] };
  if (oldListFile) {
    const old = JSON.parse(fs.readFileSync(oldListFile, "utf8")), oldHave = new Set(old.map((t) => t.x * 131072 + t.y));
    const inside = (t) => lon(t.x, 17) > -105.3 && lon(t.x + 2, 17) < -104.6 && lat(t.y + 1, 17) > 39.5 && lat(t.y, 17) < 40.1; // inside the drawn district extract
    const line = old.filter((t) => inside(t) && !oldHave.has((t.x + 1) * 131072 + t.y) && have.has((t.x + 1) * 131072 + t.y)).sort((a, b) => a.y - b.y || a.x - b.x);
    for (const [name, k] of [["oldline-a", 0.3], ["oldline-b", 0.7]]) { const t = line[Math.floor(line.length * k)]; if (t) places[name] = [lat(t.y + 0.5, 17), lon(t.x + 1, 17)]; }
  }
  for (const scheme of ["dark", "light"]) {
    const s = await open(webkit, full.origin, scheme, MID);
    for (const [name, c] of Object.entries(places)) { await view(s.page, c, 17); await settle(s.page); await s.page.screenshot({ path: path.join(outDir, `place-${scheme}-${name}-z17.png`) }); }
    await s.browser.close();
  }
  fs.writeFileSync(path.join(outDir, "places.json"), JSON.stringify(places, null, 1));
}
// grey-level mean absolute difference over the map area only (not the top pill or the bottom-right buttons and the status bar)
const diff = async (a, b) => {
  const reg = { left: 0, top: 140, width: 700, height: 1200 };
  const ra = await sharp(a).extract(reg).greyscale().raw().toBuffer(), rb = await sharp(b).extract(reg).greyscale().raw().toBuffer();
  let sum = 0, big = 0; for (let i = 0; i < ra.length; i++) { const d = Math.abs(ra[i] - rb[i]); sum += d; if (d > 40) big++; }
  return { mean: sum / ra.length, big: big / ra.length };
};
for (const scheme of ["dark", "light"]) for (const label of ["mid", "edge"]) for (const z of [16.6, 17, 17.5]) {
  const d = await diff(shots[`${scheme}-${label}-z${z}`], shots[`${scheme}-${label}-no17-z${z}`]);
  check(`${scheme} ${label} z${z}: the view with zoom 17 differs clearly from the view without`, d.mean > 1 && d.big > 0.005, `mean ${d.mean.toFixed(2)}, share of pixels changed a lot ${(d.big * 100).toFixed(2)}%`);
}
// crossing 16.5 in either direction: any raster pyramid jumps in text size at a half zoom; the jump must be no bigger than
// the one the map already has at 15.5 (zoom 15 to 16 tiles)
for (const scheme of ["dark", "light"]) {
  const s = await open(webkit, full.origin, scheme, MID);
  const shotAt = async (z) => { await view(s.page, MID, z); await settle(s.page); return s.page.screenshot(); };
  const base = [await shotAt(15.49), await shotAt(15.51)];
  const seq = [16.4, 16.49, 16.51, 16.6, 16.51, 16.49], got = [];
  for (const z of seq) got.push(await shotAt(z));
  await s.browser.close();
  const b = await diff(base[0], base[1]), up = await diff(got[1], got[2]), down = await diff(got[4], got[5]);
  check(`${scheme}: crossing 16.5 jumps no more than the map already does at 15.5`, up.mean <= b.mean * 1.5 + 2 && down.mean <= b.mean * 1.5 + 2, `at 15.5 ${b.mean.toFixed(2)}; at 16.5 up ${up.mean.toFixed(2)}, down ${down.mean.toFixed(2)}`);
}
await full.close(); await none.close();
fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 1));
process.exit(results.checks.every((c) => c.ok) ? 0 : 1);
