// Renders our own raster tiles from Protomaps vector data in headless Chromium (MapLibre GL JS),
// cuts them out of 4x4 "meta" renders so labels line up across tile edges, then writes every variant:
//   <out>/<style>/<res>/<fmt>/<z>/<x>/<y>.<ext>
//   style: dark | light   res: 1x (256 px) | 2x (512 px, same ground area)
//   fmt:   png (pngquant palette) | webp-ll (lossless) | webp-q80
// Usage: node render.mjs <extractsDir> <fontsDir> <outDir>
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { makeStyle, LAND } from "./style.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [extractsDir, fontsDir, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
const areas = JSON.parse(fs.readFileSync(path.join(here, "areas.json"), "utf8"));
const META = 4, PAD = 64, TILE = 256;
const STYLES = (process.env.STYLES || "dark,light").split(",");
const RES = [1, 2];
const FORMATS = [
  { dir: "png", ext: "png" },
  { dir: "webp-ll", ext: "webp" },
  { dir: "webp-q80", ext: "webp" }
];

// ---- tile math (Leaflet / slippy scheme) ----
const lon2x = (lon, zoom) => Math.floor(((lon + 180) / 360) * 2 ** zoom);
const lat2y = (lat, zoom) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** zoom);
};
const x2lon = (x, zoom) => (x / 2 ** zoom) * 360 - 180;
const y2lat = (y, zoom) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** zoom))) * 180) / Math.PI;
const range = (bbox, zoom) => ({ x0: lon2x(bbox[0], zoom), x1: lon2x(bbox[2], zoom), y0: lat2y(bbox[3], zoom), y1: lat2y(bbox[1], zoom) });
const count = (bbox, zoom) => { const r = range(bbox, zoom); return (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1); };

const wanted = []; // {z,x,y}
for (const area of areas.areas) {
  for (const zoom of area.zooms) {
    const r = range(area.bbox, zoom);
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) wanted.push({ z: zoom, x, y });
  }
}
const metas = new Map();
for (const t of wanted) {
  const key = `${t.z}/${Math.floor(t.x / META)}/${Math.floor(t.y / META)}`;
  if (!metas.has(key)) metas.set(key, { z: t.z, mx: Math.floor(t.x / META), my: Math.floor(t.y / META), tiles: [] });
  metas.get(key).tiles.push(t);
}
console.log(`tiles per style/res: ${wanted.length}, meta renders: ${metas.size}`);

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
const archives = {};
for (const e of areas.extracts) archives[e.name] = { maxzoom: e.maxzoom, pm: new PMTiles(new FileSource(path.join(extractsDir, `${e.name}.pmtiles`))) };
const archiveFor = (zoom) => (zoom <= archives.district.maxzoom ? archives.district : zoom <= archives.metro.maxzoom ? archives.metro : archives.downtown);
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
      const r = await archiveFor(zoom).pm.getZxy(zoom, x, y);
      let body = r ? Buffer.from(r.data) : Buffer.alloc(0);
      if (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) body = zlib.gunzipSync(body);
      if (r) served++; else missing++;
      res.writeHead(200, { "content-type": "application/x-protobuf", "access-control-allow-origin": "*" });
      return res.end(body);
    }
    res.writeHead(404); res.end();
  } catch (e) { console.error("server:", e.message); res.writeHead(500); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- encoders ----
function pngquant(buf) {
  return new Promise((resolve) => {
    const p = spawn("pngquant", ["--quality=55-92", "--speed", "1", "--strip", "-"]);
    const chunks = [];
    p.stdout.on("data", (d) => chunks.push(d));
    p.on("error", () => resolve(buf));
    p.on("close", (code) => resolve(code === 0 && chunks.length ? Buffer.concat(chunks) : buf));
    p.stdin.on("error", () => {});
    p.stdin.end(buf);
  });
}
async function encode(tile, fmt) {
  if (fmt === "png") return pngquant(await tile.clone().png({ compressionLevel: 9 }).toBuffer());
  if (fmt === "webp-ll") return tile.clone().webp({ lossless: true, effort: 5 }).toBuffer();
  return tile.clone().webp({ quality: 80, effort: 5, smartSubsample: true }).toBuffer();
}

// stats[style][res][fmt][z] = {n, bytes}
const stats = {};
const bump = (style, res, fmt, zoom, bytes) => {
  const s = ((((stats[style] ||= {})[res] ||= {})[fmt] ||= {})[zoom] ||= { n: 0, bytes: 0 });
  s.n++; s.bytes += bytes;
};

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
const started = Date.now();

async function renderCombo(styleName, dpr) {
  const size = META * TILE + 2 * PAD;
  const context = await browser.newContext({ viewport: { width: size, height: size }, deviceScaleFactor: dpr });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  await page.goto(origin + "/");
  const style = makeStyle(styleName, { tilesUrl: `${origin}/tiles/{z}/{x}/{y}.mvt`, glyphsUrl: `${origin}/fonts/{fontstack}/{range}.pbf` });
  await page.evaluate(([s, n]) => window.setup(s, n), [style, size]);
  let done = 0;
  for (const meta of metas.values()) {
    const lng = x2lon(meta.mx * META + META / 2, meta.z);
    const lat = y2lat(meta.my * META + META / 2, meta.z);
    await page.evaluate(([a, b, c]) => window.view(a, b, c), [lng, lat, meta.z - 1]);
    const shot = await page.screenshot({ type: "png" });
    const img = sharp(shot);
    for (const t of meta.tiles) {
      const i = t.x - meta.mx * META, j = t.y - meta.my * META;
      const px = TILE * dpr;
      const tile = img.clone().extract({ left: (PAD + i * TILE) * dpr, top: (PAD + j * TILE) * dpr, width: px, height: px }).removeAlpha();
      for (const f of FORMATS) {
        const data = await encode(tile, f.dir);
        const file = path.join(outDir, styleName, `${dpr}x`, f.dir, String(t.z), String(t.x), `${t.y}.${f.ext}`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
        bump(styleName, `${dpr}x`, f.dir, t.z, data.length);
      }
    }
    done++;
    if (done % 10 === 0) console.log(`${styleName} ${dpr}x: ${done}/${metas.size} meta renders`);
  }
  const errors = await page.evaluate(() => window.mapErrors);
  if (errors.length) console.log(`${styleName} ${dpr}x map errors (${errors.length}):`, [...new Set(errors)].slice(0, 5));
  await context.close();
}

await Promise.all(STYLES.flatMap((s) => RES.map((r) => renderCombo(s, r))));
await browser.close();
server.close();
const renderSeconds = Math.round((Date.now() - started) / 1000);

// ---- metrics + estimate for the whole district ----
const est = areas.districtForEstimate;
const perVariant = {};
for (const [style, byRes] of Object.entries(stats)) for (const [res, byFmt] of Object.entries(byRes)) for (const [fmt, byZ] of Object.entries(byFmt)) {
  const key = `${style}/${res}/${fmt}`;
  const avgByZ = {};
  let totalFiles = 0, totalBytes = 0;
  for (const [zoom, s] of Object.entries(byZ)) { avgByZ[zoom] = Math.round(s.bytes / s.n); totalFiles += s.n; totalBytes += s.bytes; }
  const estimate = (maxZ) => {
    let tiles = 0, bytes = 0;
    for (let zoom = 10; zoom <= maxZ; zoom++) { const n = count(est, zoom); tiles += n; bytes += n * avgByZ[zoom]; }
    return { tiles, mb: Math.round(bytes / 1048576) };
  };
  perVariant[key] = { files: totalFiles, kb: Math.round(totalBytes / 1024), avgBytesByZoom: avgByZ, districtZ10to15: estimate(15), districtZ10to16: estimate(16) };
}
const metrics = { renderSeconds, tilesPerVariant: wanted.length, dataTilesServed: served, dataTilesMissing: missing, variants: perVariant };
fs.writeFileSync(path.join(outDir, "metrics.json"), JSON.stringify(metrics, null, 2));
console.log(JSON.stringify(metrics, null, 1));
