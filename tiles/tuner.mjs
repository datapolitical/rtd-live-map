// The dark map tuner (page /dark-tuner): a handful of numbers (settings) turned into a dark palette, and from it into the
// same MapLibre style the tiles are drawn with (makeStyle in style.mjs). Percentages are relative to the baseline dark
// palette in style.mjs (PALETTES.darkBaseline, the dark map before its settings were chosen; 100 = unchanged), the same
// meaning as on /dark-options. The dark map that is drawn is the baseline with the CHOSEN settings below. No imports beyond the style and colour helpers, so
// the page loads this file as it is.
import { PALETTES } from "./style.mjs";
import { bright, sat } from "./color.mjs";

/** The sliders, in the order the page shows them. */
export const SLIDERS = [
  { key: "main", label: "Main streets", hint: "arterials and collectors, brightness", min: 0, max: 120 },
  { key: "side", label: "Side streets", hint: "local streets and service roads, brightness", min: 0, max: 120 },
  { key: "highways", label: "Highways", hint: "motorways and trunk roads, brightness", min: 0, max: 120 },
  { key: "colour", label: "Colour", hint: "saturation of all roads", min: 0, max: 120 },
  { key: "parks", label: "Parks and water", hint: "brightness", min: 0, max: 120 },
  { key: "rail", label: "Rail lines", hint: "rail, light rail and station squares, brightness", min: 0, max: 120 },
  { key: "stops", label: "Bus stops", hint: "dot and ring, brightness", min: 0, max: 120 },
  { key: "names", label: "Street names", hint: "brightness", min: 50, max: 100 },
  { key: "size", label: "Street name size", hint: "relative to the baseline", min: 80, max: 120 },
  { key: "land", label: "Buildings and land", hint: "brightness of buildings, land use and paths", min: 0, max: 120 }
];
export const KEYS = SLIDERS.map((s) => s.key);

const flat = (v) => Object.fromEntries(KEYS.map((k) => [k, 100]).map(([k, x]) => [k, v[k] ?? x]));
const make = (over) => flat(over);
/** The settings chosen for the dark map (the hash m=44&s=76&h=50&c=48&p=120&r=75&b=100&n=83&z=87&l=95). PALETTES.dark in style.mjs equals settingsToPalette(CHOSEN). */
export const CHOSEN = make({ main: 44, side: 76, highways: 50, colour: 48, parks: 120, rail: 75, stops: 100, names: 83, size: 87, land: 95 });
const BEST = make({ main: 55, side: 50, highways: 50, colour: 40, parks: 110, rail: 75 });

/** Presets: each is a full set of slider values. `exact` says whether /dark-options drew this look with the same maths. */
export const PRESETS = [
  { id: "chosen", name: "Chosen", values: CHOSEN, note: "The settings chosen for the dark map: this is what the map draws." },
  { id: "best", name: "Best", values: BEST, note: "Streets at about half of the baseline's brightness, side streets a step quieter, roads at 40% colour, parks and water lifted, rail quieter." },
  { id: "darker", name: "Darker", values: make({ main: 40, side: 36, highways: 36, colour: 40, parks: 105, rail: 60 }), note: "Streets at about 40%." },
  { id: "darkest", name: "Darkest", values: make({ main: 30, side: 27, highways: 27, colour: 40, parks: 100, rail: 50 }), note: "Streets at about 30%: just visible." },
  { id: "colour", name: "More colour", values: { ...BEST, colour: 80 }, note: "Best with roads at 80% colour." },
  { id: "nocolour", name: "No colour", values: { ...BEST, colour: 0 }, note: "Best with gray roads." },
  { id: "e", name: "E", values: make({ main: 60, side: 60, highways: 60, parks: 60, rail: 60, stops: 60, land: 60 }), note: "Everything 60% (option E on /dark-options)." },
  { id: "h", name: "H", values: make({ main: 55, side: 55, highways: 55 }), note: "Streets 55% (option H)." },
  { id: "j", name: "J", values: make({ main: 80, side: 80, highways: 80, colour: 40, parks: 80, rail: 80, stops: 80, land: 80 }), note: "Roads at 40% colour, everything 80% (option J; there parks and water also lost colour, here they keep it)." },
  { id: "before", name: "Before", values: make({}), note: "The dark map before its settings were chosen: every slider at 100%." }
];
export const presetById = (id) => PRESETS.find((p) => p.id === id);
export const DEFAULTS = { ...BEST };
export const BEFORE = presetById("before").values;

const MAIN = ["primary", "secondary", "tertiary"], SIDE = ["residential", "service"], HIGH = ["motorway", "trunk"];
const LAND = ["urban", "building", "buildingLine", "hospital", "school", "commercial", "industrial", "pedestrian", "path"];

const clamp = (s) => {
  const out = {};
  for (const { key, min, max } of SLIDERS) { const n = Number(s?.[key]); out[key] = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : 100; }
  return out;
};
export const normalize = clamp;

/** The baseline dark palette (style.mjs) with the settings applied. 100 on every slider is the baseline itself, untouched. */
export function settingsToPalette(settings, base = PALETTES.darkBaseline) {
  const s = clamp(settings);
  const c = structuredClone(base);
  const br = (col, v) => (v === 100 ? col : bright(col, v / 100));
  const sa = (col, v) => (v === 100 ? col : sat(col, v / 100));
  for (const [group, key] of [[MAIN, "main"], [SIDE, "side"], [HIGH, "highways"]]) {
    for (const k of group) c.road[k][0] = br(sa(base.road[k][0], s.colour), s[key]);
  }
  for (const k of ["park", "wild", "water"]) c[k] = br(base[k], s.parks);
  for (const k of ["rail", "lightRail", "station"]) c[k] = br(base[k], s.rail);
  for (const k of ["stop", "stopLine"]) c[k] = br(base[k], s.stops);
  for (const k of ["labelRoad", "labelHighway"]) c[k] = br(base[k], s.names);
  for (const k of LAND) if (base[k]) c[k] = br(base[k], s.land);
  if (s.size !== 100) c.labelScale = s.size / 100;
  return c;
}

/** The MapLibre style for these settings: the very function that draws the tiles. */
export function settingsToStyle(settings, makeStyle, urls) {
  return makeStyle("dark", { ...urls, palette: settingsToPalette(settings) });
}

/** The preset these settings equal, or null. */
export const presetOf = (settings) => { const s = clamp(settings); return PRESETS.find((p) => KEYS.every((k) => p.values[k] === s[k])) || null; };

// ---- the URL hash and the copied text ----
const SHORT = { main: "m", side: "s", highways: "h", colour: "c", parks: "p", rail: "r", stops: "b", names: "n", size: "z", land: "l" };
/** "m=55&s=50&..." for the settings. */
export const formatHash = (settings, extra = {}) => {
  const s = clamp(settings);
  const q = new URLSearchParams(KEYS.map((k) => [SHORT[k], String(s[k])]));
  for (const [k, v] of Object.entries(extra)) if (v != null) q.set(k, String(v));
  return q.toString();
};
/** { settings, extra } from a hash (with or without "#"); settings that are missing or junk fall back to Best. */
export function parseHash(hash) {
  const q = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const raw = {}; let found = 0;
  for (const k of KEYS) { const v = q.get(SHORT[k]); if (v !== null && v !== "" && Number.isFinite(Number(v))) { raw[k] = Number(v); found++; } else raw[k] = DEFAULTS[k]; }
  const extra = {};
  for (const [k, v] of q) if (!Object.values(SHORT).includes(k)) extra[k] = v;
  return { settings: clamp(raw), extra, fromHash: found > 0 };
}
/** Plain text with every value, for copying. */
export function settingsText(settings, { name = null, link = null } = {}) {
  const s = clamp(settings);
  const preset = presetOf(s);
  const lines = [`Dark map settings${name ? `: ${name}` : preset ? `: ${preset.name}` : ""}`];
  for (const { label, key, hint } of SLIDERS) lines.push(`${label}: ${s[key]}% (${hint})`);
  lines.push("100% is the dark map before its settings were chosen.");
  if (link) lines.push(link);
  return lines.join("\n");
}
