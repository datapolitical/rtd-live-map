// Renders our own raster tiles from Protomaps vector data in headless Chromium (MapLibre GL JS),
// cuts them out of 4x4 "meta" renders so labels line up across tile edges, and writes 2x WebP (q80):
//   <out>/<style>/<z>/<x>/<y>.webp      style: dark | light, 512 px files over a 256 px ground tile
// Which tiles to draw comes from public/tile-coverage.mjs (or TILE_LIST=file.json, a list of {z,x,y}).
// SHARD=i/n draws every n-th meta render, so the work can be split across jobs.
// Usage: node render.mjs <extract.pmtiles> <fontsDir> <outDir> <stops.json from make-stops.py>
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { makeStyle } from "./style.mjs";
import { addLabelLayers } from "./smooth-labels.mjs";
import { variantPalette } from "./variants.mjs";
import { wideDarkPalette, WIDE_DARK_LAND as WIDE_VARIANTS } from "./make-wide.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const coverageText = fs.readFileSync(path.join(here, "../public/tile-coverage.js"), "utf8");
const coverage = JSON.parse(coverageText.slice(coverageText.indexOf("{"), coverageText.lastIndexOf("}") + 1));
const [extractFile, fontsDir, outDir, stopsFile] = process.argv.slice(2).map((p) => path.resolve(p));
const stops = JSON.parse(fs.readFileSync(stopsFile, "utf8"));
const stopsGeoJson = JSON.stringify({ type: "FeatureCollection", features: stops.bus.map((c) => ({ type: "Feature", properties: { kind: "bus" }, geometry: { type: "Point", coordinates: c } })) });
const Z17_TEXT = +(process.env.Z17_TEXT ?? 1.5); // zoom 17 (Z17=1): text size relative to zoom 16
const SMOOTH_PX = +(process.env.SMOOTH_PX ?? 12) * (process.env.Z17 === "1" ? Z17_TEXT : 1); // 0: no smoothing (old style); a data tile unit is 1/8 CSS px
// Zoom 17 (Z17=1) draws its names 1.5 times larger and pads each block by 192 px: a name anchored beyond the block edge can reach
// up to half its length (about 125 px for the longest) into the block, and must be drawn whole in both blocks, or it is cut at the seam.
// META_OFF shifts the block grid (a check draws the same tiles with two grids and compares them).
const META = 4, PAD = process.env.Z17 === "1" ? +(process.env.Z17_PAD ?? 192) : 64, TILE = 256, DPR = 2;
const META_OFF = +(process.env.META_OFF ?? 0);
const STYLES = (process.env.STYLES || "dark,light").split(",");
const [shardIndex, shardCount] = (process.env.SHARD || "0/1").split("/").map(Number);

// ---- tile math (Leaflet / slippy scheme) ----
const lon2x = (lon, zoom) => Math.floor(((lon + 180) / 360) * 2 ** zoom);
const lat2y = (lat, zoom) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** zoom);
};
const x2lon = (x, zoom) => (x / 2 ** zoom) * 360 - 180;
const y2lat = (y, zoom) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** zoom))) * 180) / Math.PI;
const wanted = []; // {z,x,y}
if (process.env.TILE_LIST) wanted.push(...JSON.parse(fs.readFileSync(process.env.TILE_LIST, "utf8")));
else for (const [zoom, rows] of Object.entries(coverage.zooms)) for (const [y, runs] of rows) for (const [x0, x1] of runs) for (let x = x0; x <= x1; x++) wanted.push({ z: +zoom, x, y });
const metas = new Map();
for (const t of wanted) {
  const key = `${t.z}/${Math.floor((t.x + META_OFF) / META)}/${Math.floor((t.y + META_OFF) / META)}`;
  if (!metas.has(key)) metas.set(key, { z: t.z, mx: Math.floor((t.x + META_OFF) / META), my: Math.floor((t.y + META_OFF) / META), tiles: [] });
  metas.get(key).tiles.push(t);
}
// WIDE_DARK=1 (or a variant name): the dark style is drawn on the wide set's land colour, #131416 (tiles/make-wide.mjs); only for zoom 10 and below.
const wideDark = process.env.WIDE_DARK ? wideDarkPalette(WIDE_VARIANTS[process.env.WIDE_DARK] ? process.env.WIDE_DARK : undefined, [...new Set(wanted.map((t) => t.z))]) : null;
for (const [i, key] of [...metas.keys()].sort().entries()) if (i % shardCount !== shardIndex) metas.delete(key);
console.log(`tiles in coverage: ${wanted.length}, meta renders in this shard (${shardIndex}/${shardCount}): ${metas.size}`);

// ---- local tile + font + page server ----
class FileSource {
  constructor(file) { this.file = file; this.fd = fs.openSync(file, "r"); }
  getKey() { return this.file; }
  async getBytes(offset, length) {
    const buf = Buffer.alloc(length);
    fs.readSync(this.fd, buf, 0, length, offset);
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + length) };
  }
}
const archive = new PMTiles(new FileSource(extractFile));
let served = 0, missing = 0;

const PAGE = `<!doctype html><meta charset=utf-8><link rel=stylesheet href=/lib/maplibre-gl.css>
<style>html,body{margin:0;background:#000}#map{position:absolute;left:0;top:0}</style><div id=map></div>
<script src=/lib/maplibre-gl.js></script>
<script>
window.setup = (style, size) => new Promise((resolve, reject) => {
  const el = document.getElementById('map'); el.style.width = size + 'px'; el.style.height = size + 'px';
  window.map = new maplibregl.Map({ container: el, style, center: [0, 0], zoom: 1, interactive: false, attributionControl: false,
    fadeDuration: 0, preserveDrawingBuffer: true, renderWorldCopies: false, canvasContextAttributes: { preserveDrawingBuffer: true } });
  window.mapErrors = [];
  map.on('styleimagemissing', (e) => {
    if (!e.id.startsWith('square:')) return;
    const s = 16, cv = document.createElement('canvas'); cv.width = s; cv.height = s;
    const g = cv.getContext('2d'); const [fill, mode] = e.id.slice(7).split(':'); const dim = mode === 'dim', a = dim ? 4 : 3, b = dim ? 8 : 10; g.fillStyle = fill; g.fillRect(a, a, b, b); g.strokeStyle = dim ? 'rgba(0,0,0,0.9)' : 'rgba(255,255,255,0.85)'; g.lineWidth = dim ? 1 : 1.2; g.strokeRect(a, a, b, b);
    map.addImage(e.id, g.getImageData(0, 0, s, s), { pixelRatio: 2 });
  });
  map.on('error', (e) => window.mapErrors.push(String(e && e.error && e.error.message || e)));
  map.once('load', resolve); setTimeout(() => reject(new Error('map load timeout')), 60000);
});
window.view = (lng, lat, zoom) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('idle timeout')), 60000);
  map.jumpTo({ center: [lng, lat], zoom });
  map.once('idle', () => { clearTimeout(t); resolve(); });
  map.triggerRepaint();
});
</script>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  try {
    if (p === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE); }
    if (p === "/stops.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(stopsGeoJson); }
    if (p.startsWith("/lib/")) {
      const f = path.join(here, "node_modules/maplibre-gl/dist", path.basename(p));
      res.writeHead(200, { "content-type": p.endsWith(".css") ? "text/css" : "text/javascript" });
      return res.end(fs.readFileSync(f));
    }
    if (p.startsWith("/fonts/")) {
      const f = path.join(fontsDir, p.slice(7));
      if (!f.startsWith(fontsDir) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "content-type": "application/x-protobuf" });
      return res.end(fs.readFileSync(f));
    }
    const m = p.match(/^\/tiles\/(\d+)\/(\d+)\/(\d+)\.mvt$/);
    if (m) {
      const [zoom, x, y] = m.slice(1).map(Number);
      const r = await archive.getZxy(zoom, x, y);
      let body = r ? Buffer.from(r.data) : Buffer.alloc(0);
      if (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) body = zlib.gunzipSync(body);
      if (r) served++; else missing++;
      if (body.length && SMOOTH_PX > 0) body = addLabelLayers(body, SMOOTH_PX * 8);
      res.writeHead(200, { "content-type": "application/x-protobuf", "access-control-allow-origin": "*" });
      return res.end(body);
    }
    res.writeHead(404); res.end();
  } catch (e) { console.error("server:", e.message); res.writeHead(500); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const labelSeen = {};
const stats = {}; // stats[style][z] = {n, bytes}
const bump = (style, zoom, bytes) => { const s = ((stats[style] ||= {})[zoom] ||= { n: 0, bytes: 0 }); s.n++; s.bytes += bytes; };
const encode = (tile) => tile.clone().webp({ quality: 80, effort: 5, smartSubsample: true }).toBuffer();

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
const started = Date.now();

async function renderCombo(styleName, dpr = DPR) {
  const size = META * TILE + 2 * PAD;
  const context = await browser.newContext({ viewport: { width: size, height: size }, deviceScaleFactor: dpr });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  await page.goto(origin + "/");
  // "var-<id>" is a dark-map variant (tiles/variants.mjs): the dark style with a changed palette.
  const variant = styleName.startsWith("var-") ? variantPalette(styleName.slice(4)) : styleName === "dark" ? wideDark : null;
  const style = makeStyle(variant ? "dark" : styleName, { palette: variant || undefined, tilesUrl: `${origin}/tiles/{z}/{x}/{y}.mvt`, glyphsUrl: `${origin}/fonts/{fontstack}/{range}.pbf`, stopsUrl: `${origin}/stops.json`, smoothLabels: SMOOTH_PX > 0, forZoom17: process.env.Z17 === "1", textScale17: Z17_TEXT });
  await page.evaluate(([s, n]) => window.setup(s, n), [style, size]);
  let done = 0;
  for (const meta of metas.values()) {
    const lng = x2lon(meta.mx * META - META_OFF + META / 2, meta.z);
    const lat = y2lat(meta.my * META - META_OFF + META / 2, meta.z);
    await page.evaluate(([a, b, c]) => window.view(a, b, c), [lng, lat, meta.z - 1]);
    if (process.env.LABEL_REPORT) {
      const seen = await page.evaluate(() => {
        const ids = map.getStyle().layers.filter((l) => l.type === "symbol" && l.layout && l.layout["text-field"] !== undefined && l.id !== "parking").map((l) => l.id);
        return map.queryRenderedFeatures(undefined, { layers: ids }).map((f) => f.layer.id + "|" + (f.properties.name || f.properties.ref));
      });
      (labelSeen[styleName] ||= []).push(...seen.map((x) => `${meta.z}|${meta.mx},${meta.my}|${x}`));
    }
    const shot = await page.screenshot({ type: "png" });
    const img = sharp(shot);
    for (const t of meta.tiles) {
      const i = t.x - (meta.mx * META - META_OFF), j = t.y - (meta.my * META - META_OFF);
      const px = TILE * dpr;
      const tile = img.clone().extract({ left: (PAD + i * TILE) * dpr, top: (PAD + j * TILE) * dpr, width: px, height: px }).removeAlpha();
      const data = await encode(tile);
      const file = path.join(outDir, styleName, String(t.z), String(t.x), `${t.y}.webp`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
      bump(styleName, t.z, data.length);
    }
    done++;
    if (done % 10 === 0) console.log(`${styleName}: ${done}/${metas.size} meta renders`);
  }
  const errors = await page.evaluate(() => window.mapErrors);
  if (errors.length) console.log(`${styleName} ${dpr}x map errors (${errors.length}):`, [...new Set(errors)].slice(0, 5));
  await context.close();
}

await Promise.all(STYLES.map((s) => renderCombo(s)));
await browser.close();
server.close();
if (process.env.LABEL_REPORT) fs.writeFileSync(path.join(outDir, `labels-${shardIndex}.json`), JSON.stringify(labelSeen));
const renderSeconds = Math.round((Date.now() - started) / 1000);

const metrics = { renderSeconds, tilesInCoverage: wanted.length, dataTilesServed: served, dataTilesMissing: missing, avgBytesByStyleZoom: Object.fromEntries(Object.entries(stats).map(([st, byZ]) => [st, Object.fromEntries(Object.entries(byZ).map(([z, v]) => [z, Math.round(v.bytes / v.n)]))])) };
fs.writeFileSync(path.join(outDir, `metrics-${shardIndex}.json`), JSON.stringify(metrics, null, 2));
console.log(JSON.stringify(metrics, null, 1));
