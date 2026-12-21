// Options for the dark map's brightness, drawn as real tiles (labels are never dimmed) for the page /dark-options.
//   node variants.mjs list <tile-list.json>    the tiles render.mjs must draw (TILE_LIST) for both spots, zoom 14-16
// render.mjs draws style "var-<id>" with variantPalette(<id>). Ids a..n, in the order the page shows them.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { PALETTES } from "./style.mjs";

export const SPOTS = [
  { name: "downtown", lat: 39.7450, lng: -104.9940 }, // 16th & California
  { name: "colfax", lat: 39.7400, lng: -104.9877 } // Colfax & Broadway
];
export const ZOOMS = [14, 15, 16];

const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const out = (r, g, b) => `#${hex(r)}${hex(g)}${hex(b)}`;
/** Brightness: every channel times k. */
export const bright = (c, k) => { const [r, g, b] = rgb(c); return out(r * k, g * k, b * k); };
/** Saturation: each channel moved toward the colour's gray by (1 - s). */
export const sat = (c, s) => { const [r, g, b] = rgb(c); const y = 0.299 * r + 0.587 * g + 0.114 * b; return out(y + s * (r - y), y + s * (g - y), y + s * (b - y)); };

const GROUND = ["land", "urban", "park", "wild", "water", "building", "buildingLine", "hospital", "school", "commercial", "industrial", "pedestrian", "path", "rail", "lightRail", "station", "stop"];
const ROADS = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "service"];

/** A copy of the dark palette with `fn(colour, kind)` applied to every non-label colour; kind: ground, road-<class>. Casings stay as they are. */
function remap(fn, base = PALETTES.dark) {
  const c = structuredClone(base);
  for (const k of GROUND) if (c[k]) c[k] = fn(c[k], k);
  for (const k of ROADS) c.road[k] = [fn(c.road[k][0], `road-${k}`), c.road[k][1]];
  return c;
}
const chain = (...fns) => (col, kind) => fns.reduce((v, f) => f(v, kind), col);
const all = (k) => (col) => bright(col, k);
const roadsOnly = (k) => (col, kind) => (kind.startsWith("road-") ? bright(col, k) : col);
const satAll = (s) => (col) => sat(col, s);
const only = (names, k) => (col, kind) => (names.includes(kind) ? bright(col, k) : col);

// The best pick (N): arterials stay at 90%, collectors 80%, locals and service roads recede to 62% and 50%, amber highways
// a little calmer, whole map at 85% saturation, parks and water a touch lifted so the green and blue still read.
const PICK = chain(
  (col, kind) => bright(col, { "road-motorway": 0.74, "road-trunk": 0.74, "road-primary": 0.86, "road-secondary": 0.86, "road-tertiary": 0.78, "road-residential": 0.62, "road-service": 0.5 }[kind] ?? 0.82),
  satAll(0.85),
  only(["park", "water", "wild"], 1.12)
);

export const VARIANTS = {
  a: { title: "Current", note: "The dark map as it is now.", fn: (c) => c },
  b: { title: "Everything 90%", note: "All colours at 90% brightness. Street names untouched.", fn: all(0.9) },
  c: { title: "Everything 80%", note: "All colours at 80% brightness. Street names untouched.", fn: all(0.8) },
  d: { title: "Everything 70%", note: "All colours at 70% brightness. Street names untouched.", fn: all(0.7) },
  e: { title: "Everything 60%", note: "All colours at 60% brightness. Street names untouched.", fn: all(0.6) },
  f: { title: "Streets 85%", note: "Road fills at 85%. Land, parks and water as now.", fn: roadsOnly(0.85) },
  g: { title: "Streets 70%", note: "Road fills at 70%. Land, parks and water as now.", fn: roadsOnly(0.7) },
  h: { title: "Streets 55%", note: "Road fills at 55%. Land, parks and water as now.", fn: roadsOnly(0.55) },
  i: { title: "Saturation 70%, brightness 80%", note: "Colours 30% closer to gray, then 80% brightness.", fn: chain(satAll(0.7), all(0.8)) },
  j: { title: "Saturation 40%, brightness 80%", note: "Colours 60% closer to gray, then 80% brightness.", fn: chain(satAll(0.4), all(0.8)) },
  k: { title: "80% with quieter side streets", note: "Everything 80%; local streets 55% and service roads 40%, so the arterials stand out more.", fn: chain(all(0.8), only(["road-residential"], 0.69), only(["road-service"], 0.5)) },
  l: { title: "80% with calmer highways", note: "Everything 80%; the amber highways and trunks a further 25% down.", fn: chain(all(0.8), only(["road-motorway", "road-trunk"], 0.75)) },
  m: { title: "80% with parks and water lifted", note: "Everything 80%, then parks and water 35% brighter than that.", fn: chain(all(0.8), only(["park", "wild", "water"], 1.35)) },
  n: { title: "Recommended: buses pop, streets read", note: "Arterials 86-90%, collectors 78%, side streets 62%, service roads 50%; highways 74%; colours 15% less saturated; parks and water lifted a little. Badges stand out against the quiet grid, yet every street and its name stays easy to follow.", fn: PICK }
};

export const variantPalette = (id) => {
  if (!VARIANTS[id]) throw new Error(`unknown variant ${id}`);
  return remap(VARIANTS[id].fn);
};

const centreTile = (lat, lng, z) => {
  const r = (lat * Math.PI) / 180;
  return { x: Math.floor(((lng + 180) / 360) * 2 ** z), y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z) };
};
/** 3 wide, 5 tall around each spot: more than a phone-sized panel shows. */
export const tileList = () => SPOTS.flatMap((s) => ZOOMS.flatMap((z) => {
  const c = centreTile(s.lat, s.lng, z), list = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -1; dx <= 1; dx++) list.push({ z, x: c.x + dx, y: c.y + dy });
  return list;
}));

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "list") {
  const list = tileList();
  fs.writeFileSync(process.argv[3], JSON.stringify(list));
  console.log(`${list.length} tiles`);
}
