// Options for the dark map's brightness, drawn as real tiles (labels are never dimmed) for the page /dark-options.
//   node variants.mjs list <tile-list.json>    the tiles render.mjs must draw (TILE_LIST) for both spots, zoom 14-16
// render.mjs draws style "var-<id>" with variantPalette(<id>). Ids a..o, in the order the page shows them.
// Options a..n are changes to OLD_DARK, the dark map as it was when they were rated (kept here unchanged, so A still shows it);
// o is the dark map as it is now, PALETTES.dark, which combines what was rated best.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { PALETTES } from "./style.mjs";

export const SPOTS = [
  { name: "downtown", lat: 39.7449, lng: -104.9925 }, // 16th Street / California Station, RTD GTFS stop 34114 (39.744864, -104.992508)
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

// The dark palette as it was when options a..n were drawn and rated. Do not edit.
export const OLD_DARK = {
  land: "#000000", urban: "#050505", park: "#0f2a17", wild: "#0b1d11", water: "#0d2238",
  building: "#101010", buildingLine: "#101010", buildingMin: 16, hospital: "#0a0a0a", school: "#0a0a0a", commercial: "#080808", industrial: "#070707", pedestrian: "#0a0a0a", path: "#2a2a2a", pathMin: 17,
  road: {
    motorway: ["#9a7230", "#000000"], trunk: ["#9a7230", "#000000"], primary: ["#7d7466", "#000000"], secondary: ["#7d7466", "#000000"],
    tertiary: ["#5f646d", "#000000"], residential: ["#4a4f57", "#000000"], service: ["#2e3136", "#000000"]
  },
  wscale: { motorway: 1.15, trunk: 1.1, primary: 1.05, secondary: 0.95, tertiary: 0.85, residential: 0.7, service: 0.7 },
  serviceMin: 16, casingExtra: 0.8,
  rail: "#3d3a45", railTie: "#000000", lightRail: "#7a5fb0", lightRailTie: "#000000", railScale: 0.65,
  labelRoad: "#ffffff", labelHighway: "#ffffff", halo: "#000000", haloSoft: "#000000", haloW: 1.1, haloBlur: 0, streetFontLocal: "Noto Sans Medium", labelBoost: 1.75,
  place: "#9a9a9a", neighbourhood: "#8a8a8a", poi: "#8a8a8a", waterLabel: "#5f8db8", parkLabel: "#5e8a68", stationLabel: "#7a5fb0", station: "#7a5fb0",
  stop: "#6b6b6b", stopLine: "#ffffff", stopScale: 0.8, dimStation: true, stopsUnderNames: true
};

const GROUND = ["land", "urban", "park", "wild", "water", "building", "buildingLine", "hospital", "school", "commercial", "industrial", "pedestrian", "path", "rail", "lightRail", "station", "stop"];
const ROADS = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "service"];

/** A copy of a dark palette (OLD_DARK unless given) with `fn(colour, kind)` applied to every non-label colour; kind: ground, road-<class>. Casings stay as they are. */
function remap(fn, base = OLD_DARK) {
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
  a: { title: "Previous dark map", note: "The dark map before the ratings: the starting point for every option here.", fn: (c) => c },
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
  n: { title: "Recommended: buses pop, streets read", note: "Arterials about 88%, collectors 78%, side streets 62%, service 50%, highways 74%, slightly less saturated. The quiet grid lets badges pop; every street and name still reads.", fn: PICK },
  // The dark map as it is now (PALETTES.dark), not a change to the old one.
  o: { title: "Your ratings combined", note: "Streets at about half of A's brightness (side streets and service roads a step quieter) and 40% of its colour, parks and water a little lifted, rail quieter. Names and bus stops as in A.", fn: (c) => c, base: () => PALETTES.dark }
};

export const variantPalette = (id) => {
  if (!VARIANTS[id]) throw new Error(`unknown variant ${id}`);
  return remap(VARIANTS[id].fn, VARIANTS[id].base?.());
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
