// The wider set of the lowest zooms (9 and 10, and zoom 11 outside the district), so the land fills the screen when the map is zoomed all the way out.
// The ordinary tiles cover the RTD district only (tiles/make-coverage.py -> public/tile-coverage.js); this works out
// which zoom 9 and zoom 10 tiles a screen can show when it is centred anywhere in the district, and writes
//   wide-list.json   [{z,x,y}, ...] for tiles/render.mjs (TILE_LIST)
//   wide.json        the same tiles as coverage runs, [y, [[x0, x1], ...]] per zoom, read by the page (see
//                    scripts/inject-tile-index.mjs and public/early-map.js)
//   wide-plan.json   the numbers behind it: the area, the extract's bounding box, counts, and what zoom 11 would add
// Usage: node make-wide.mjs plan <outDir>      (writes the three files, prints the plan)
//        node make-wide.mjs bbox               (prints the Protomaps extract box: west,south,east,north)
// Everything is worked out in tile units of the zoom being drawn: a screen of W x H CSS pixels shows W/256 x H/256 tiles
// of that zoom (Leaflet's tiles are 256 CSS pixels at every zoom; zoom 9 is drawn from its own zoom 9 files).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PALETTES } from "./style.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// The screens that must show no missing tile (CSS pixels).
export const PHONE = { w: 430, h: 932 };
export const DESKTOP = { w: 1920, h: 1080 };
export const DOWNTOWN = { lat: 39.7455, lng: -104.9926 }; // where the map opens (public/early-map.js)
export const WIDE_ZOOMS = [9, 10];
// Zoom 11: only the tiles the ordinary set lacks are drawn (wide-list-11.json), in the ordinary dark palette, so the district's own
// zoom 11 tiles are not touched and the new ones meet them without a seam. wide.json names the whole rectangle (it contains the ordinary tiles).
export const OUTER_ZOOMS = [11];
// The ordinary set was drawn from an extract of this box (the tiles workflow's EXTRACT_BBOX: west, south, east, north): an
// ordinary tile that reaches past it (a quarter tile of label padding counted) has black where the data ran out, so it is
// drawn again from the wide extract with the added tiles. Tiles well inside the box are not touched.
export const DISTRICT_EXTRACT = [-105.36, 39.44, -104.54, 40.16];
export const reachesPastExtract = (z, x, y, pad = 0.25) => xToLon(x - pad, z) < DISTRICT_EXTRACT[0] || xToLon(x + 1 + pad, z) > DISTRICT_EXTRACT[2] || yToLat(y + 1 + pad, z) < DISTRICT_EXTRACT[1] || yToLat(y - pad, z) > DISTRICT_EXTRACT[3];

// The dark wide tiles (zoom 9 and 10 only) are drawn on a dark gray land, #131416, so the map does not end in black blocks
// on the page's lighter ground (--map-ground, #222326) where tiles stop, and without the jump to black land at zoom 11.
// Nothing else in the dark palette changes, and PALETTES.dark itself is not touched: zoom 11 and up, and the light style,
// are drawn exactly as before. "gray" (#222326, the page ground itself) was tried and is kept only for comparison.
export const WIDE_DARK_LAND = { soft: "#131416", gray: "#222326" };
export const WIDE_DARK_DEFAULT = "soft";
export const WIDE_DARK_MAXZOOM = 10;
/** The dark palette for the wide tiles: PALETTES.dark with the land colour of the named variant (soft, the default | gray). */
export function wideDarkPalette(variant = WIDE_DARK_DEFAULT, zooms = WIDE_ZOOMS) {
  if (!WIDE_DARK_LAND[variant]) throw new Error(`unknown wide dark variant ${variant}`);
  if (zooms.some((zoom) => zoom > WIDE_DARK_MAXZOOM)) throw new Error(`the wide dark land colour is for zoom ${WIDE_DARK_MAXZOOM} and below only`);
  return { ...PALETTES.dark, land: WIDE_DARK_LAND[variant] };
}
const TILE = 256;
const DISTRICT_ZOOM = 13; // the finest zoom whose coverage is the district itself; zoom 14 and up follow service lines

export const lonToX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
export const latToY = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };
export const xToLon = (x, z) => (x / 2 ** z) * 360 - 180;
export const yToLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export function readCoverage(file = path.join(here, "../public/tile-coverage.js")) {
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).zooms;
}

const tilesOf = (rows) => { const out = []; for (const [y, runs] of rows) for (const [a, b] of runs) for (let x = a; x <= b; x++) out.push({ x, y }); return out; };

/** The district's box in tile units of zoom z (edges, not tile indices), from the zoom 13 coverage. */
export function districtBox(coverage, z) {
  const tiles = tilesOf(coverage[DISTRICT_ZOOM]);
  const k = 2 ** (z - DISTRICT_ZOOM);
  return {
    x0: Math.min(...tiles.map((t) => t.x)) * k, x1: (Math.max(...tiles.map((t) => t.x)) + 1) * k,
    y0: Math.min(...tiles.map((t) => t.y)) * k, y1: (Math.max(...tiles.map((t) => t.y)) + 1) * k
  };
}

/**
 * The tiles of zoom z a screen can show: the district's box grown by half a phone screen on every side (the longer
 * side on all four, so a phone held either way is covered), joined with half a desktop window around downtown,
 * as one rectangle of whole tiles. Returns { box, x0, x1, y0, y1 } with inclusive tile indices.
 */
export function areaFor(z, coverage, { phone = PHONE, desktop = DESKTOP, downtown = DOWNTOWN } = {}) {
  const d = districtBox(coverage, z);
  const p = Math.max(phone.w, phone.h) / 2 / TILE;
  const cx = lonToX(downtown.lng, z), cy = latToY(downtown.lat, z);
  const hw = desktop.w / 2 / TILE, hh = desktop.h / 2 / TILE;
  const box = {
    x0: Math.min(d.x0 - p, cx - hw), x1: Math.max(d.x1 + p, cx + hw),
    y0: Math.min(d.y0 - p, cy - hh), y1: Math.max(d.y1 + p, cy + hh)
  };
  const eps = 1e-9;
  return { box, x0: Math.floor(box.x0), x1: Math.ceil(box.x1 - eps) - 1, y0: Math.floor(box.y0), y1: Math.ceil(box.y1 - eps) - 1, district: d };
}

const rowsOf = (a) => { const rows = []; for (let y = a.y0; y <= a.y1; y++) rows.push([y, [[a.x0, a.x1]]]); return rows; };
const count = (a) => (a.x1 - a.x0 + 1) * (a.y1 - a.y0 + 1);
const inCoverage = (rows, x, y) => { const r = rows?.find((row) => row[0] === y); return !!r && r[1].some(([a, b]) => x >= a && x <= b); };

/** The wide set for zoom 9 and 10, joined with what the ordinary set already has at those zooms. */
export function plan(coverage = readCoverage()) {
  const zooms = {};
  const areas = {};
  for (const z of WIDE_ZOOMS) {
    const a = areaFor(z, coverage);
    areas[z] = a;
    // Every tile the ordinary set has at this zoom lies inside the area; the plan asserts it rather than assuming it.
    for (const t of tilesOf(coverage[z] || [])) if (t.x < a.x0 || t.x > a.x1 || t.y < a.y0 || t.y > a.y1) throw new Error(`ordinary tile ${z}/${t.x}/${t.y} lies outside the wide area`);
    zooms[z] = rowsOf(a);
  }
  const outer = {}, outerList = [];
  for (const z of OUTER_ZOOMS) {
    const a = areaFor(z, coverage);
    areas[z] = a;
    for (const t of tilesOf(coverage[z] || [])) if (t.x < a.x0 || t.x > a.x1 || t.y < a.y0 || t.y > a.y1) throw new Error(`ordinary tile ${z}/${t.x}/${t.y} lies outside the wide area`);
    zooms[z] = rowsOf(a);
    for (const t of tilesOf(zooms[z])) if (!inCoverage(coverage[z], t.x, t.y) || reachesPastExtract(z, t.x, t.y)) outerList.push({ z, x: t.x, y: t.y });
    outer[z] = { x: [a.x0, a.x1], y: [a.y0, a.y1], tiles: count(a), alreadyInTheOrdinarySet: tilesOf(coverage[z] || []).length, added: count(a) - tilesOf(coverage[z] || []).length, drawn: outerList.filter((t) => t.z === z).length, redrawnAtTheEdge: outerList.filter((t) => t.z === z && inCoverage(coverage[z], t.x, t.y)).length };
  }
  const list = [];
  for (const z of WIDE_ZOOMS) for (const t of tilesOf(zooms[z])) list.push({ z, x: t.x, y: t.y });
  const perZoom = {};
  for (const z of WIDE_ZOOMS) {
    const a = areas[z];
    const old = tilesOf(coverage[z] || []).length;
    perZoom[z] = { x: [a.x0, a.x1], y: [a.y0, a.y1], tiles: count(a), alreadyInTheOrdinarySet: old, added: count(a) - old };
  }
  // The extract: whole meta renders (tiles/render.mjs draws 4 x 4 tiles at a time, aligned to multiples of 4) plus half
  // a zoom 9 tile for the renderer's padding, in degrees.
  const META = 4;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const z of [...WIDE_ZOOMS, ...OUTER_ZOOMS]) {
    const a = areas[z];
    const mx0 = Math.floor(a.x0 / META) * META, mx1 = (Math.floor(a.x1 / META) + 1) * META;
    const my0 = Math.floor(a.y0 / META) * META, my1 = (Math.floor(a.y1 / META) + 1) * META;
    w = Math.min(w, xToLon(mx0, z)); e = Math.max(e, xToLon(mx1, z));
    n = Math.max(n, yToLat(my0, z)); s = Math.min(s, yToLat(my1, z));
  }
  const padLon = 360 / 2 ** 9 / 2, padLat = 0.3;
  const bbox = [w - padLon, s - padLat, e + padLon, n + padLat].map((v) => Math.round(v * 100) / 100);
  const metas = (zs) => { const set = new Set(); for (const t of list.filter((t) => zs.includes(t.z))) set.add(`${t.z}/${Math.floor(t.x / META)}/${Math.floor(t.y / META)}`); return set.size; };
  return { zooms, list, outerList, plan: { phone: PHONE, desktop: DESKTOP, downtown: DOWNTOWN, perZoom, totalTiles: list.length, perStyle: list.length, metaRenders: metas(WIDE_ZOOMS), extractBbox: bbox.join(","), extractMaxZoom: 10, zoom11: outer[11], zoom11Drawn: outerList.length } };
}

export { rowsOf, inCoverage, tilesOf };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, outDir] = process.argv.slice(2);
  const result = plan();
  if (cmd === "bbox") console.log(result.plan.extractBbox);
  else if (cmd === "plan" && outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "wide-list.json"), JSON.stringify(result.list));
    fs.writeFileSync(path.join(outDir, "wide-list-11.json"), JSON.stringify(result.outerList));
    fs.writeFileSync(path.join(outDir, "wide.json"), JSON.stringify({ version: 1, note: "Zoom 9 and 10 tiles of the wide set, and the zoom 11 area (the ordinary zoom 11 tiles plus the added ones). Per zoom: [y, [[x0, x1], ...]] in Leaflet XYZ.", zooms: result.zooms }));
    fs.writeFileSync(path.join(outDir, "wide-plan.json"), JSON.stringify(result.plan, null, 2));
    console.log(JSON.stringify(result.plan, null, 2));
  } else { console.error("usage: node make-wide.mjs plan <outDir> | bbox"); process.exit(2); }
}
