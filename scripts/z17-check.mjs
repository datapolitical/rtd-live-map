// Zoom 17 checks and pictures, on a built dist/ (with tiles-17.tar overlaid) served by scripts/serve-range.mjs:
//   1. at page open, and while zooming up to 16.4, no zoom 17 index, archive or manifest is requested;
//   2. past 16.5 the zoom 17 manifest, index and ranges of the archives are requested;
//   3. where a zoom 17 tile does not exist the stretched zoom 16 tile shows (the square is not blank), and the same on a deploy
//      without the zoom 17 files at all;
//   4. pictures at 16.4, 16.6, 17, 17.5 and 18, dark and light, in the middle of coverage and at its edge, with and without zoom 17.
// Usage: node scripts/z17-check.mjs <dist> <list17.json> <outDir>     Needs playwright and sharp.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { chromium, webkit } from "playwright";
import { serve } from "./serve-range.mjs";

const [dist, listFile, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const list = JSON.parse(fs.readFileSync(listFile, "utf8"));
const have = new Set(list.map((t) => t.x * 131072 + t.y));
const lat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const lon = (x, z) => (x / 2 ** z) * 360 - 180;
// (an even x keeps the missing neighbour inside the same zoom 16 tile, so the stretched tile it shows through exists)
// centre of coverage: a tile near Union Station; edge: the boundary between a covered tile and the missing one to its east
const tx = (lo) => ((lo + 180) / 360) * 2 ** 17, ty = (la) => ((1 - Math.log(Math.tan((la * Math.PI) / 180) + 1 / Math.cos((la * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 17;
const ux = tx(-105.0), uy = ty(39.7527); // Union Station
const mid = list.reduce((b, t) => (Math.hypot(t.x - ux, t.y - uy) < Math.hypot(b.x - ux, b.y - uy) ? t : b), list[0]);
const edgeOk = (t) => t.x % 2 === 0 && !have.has((t.x + 1) * 131072 + t.y) && have.has((t.x - 1) * 131072 + t.y) && have.has(t.x * 131072 + t.y + 1) && have.has(t.x * 131072 + t.y - 1);
const edge = list.filter(edgeOk).reduce((b, t) => (Math.hypot(t.x - ux, t.y - uy) < Math.hypot(b.x - ux, b.y - uy) ? t : b)); // the one nearest Union Station, inside the map's bounds
const MID = [lat(mid.y + 0.5, 17), lon(mid.x + 0.5, 17)];
const EDGE = [lat(edge.y + 0.5, 17), lon(edge.x + 1, 17)]; // the line between the last covered tile and the missing one
console.log("mid", MID, "edge", EDGE);

const results = { checks: [], notes: [] };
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
  await settle(s.page);
  check("no zoom 17 request at page open", z17Urls(s.requests).length === 0, `${s.requests.length} requests`);
  for (const z of [15, 16, 16.4]) { await view(s.page, MID, z); await settle(s.page); }
  check("no zoom 17 request up to zoom 16.4", z17Urls(s.requests).length === 0);
  await view(s.page, MID, 16.6); await settle(s.page);
  const u = z17Urls(s.requests);
  check("zoom 17 manifest, index and archive ranges are requested from 16.6", u.some((r) => /-17\.json/.test(r.url)) && u.some((r) => /index17-/.test(r.url)) && u.some((r) => /z17-.*\.pmtiles/.test(r.url) && r.range), `${u.length} requests`);
  check("the zoom 17 index is fetched once", u.filter((r) => /index17-/.test(r.url)).length === 1);
  // 3: a missing tile shows the stretched one: find z17 images with no picture and measure the screenshot under them
  await view(s.page, EDGE, 17); await settle(s.page);
  const shot = await s.page.screenshot();
  const rects = await s.page.evaluate(() => [...document.querySelectorAll(".leaflet-layer img")].filter((i) => !i.getAttribute("src") && i.getBoundingClientRect().width > 100).map((i) => { const r = i.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
  // a missing square at the edge reaches past the screen: keep the part of it that is on screen
  const vis = rects.map((r) => { const x = Math.max(r.x, 0), y = Math.max(r.y, 0); return { x, y, w: Math.min(r.x + r.w, 430) - x, h: Math.min(r.y + r.h, 932) - y }; }).filter((r) => r.w > 40 && r.h > 40);
  check("the edge view has zoom 17 tiles that do not exist", vis.length > 0, `${vis.length} empty squares in view`);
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
