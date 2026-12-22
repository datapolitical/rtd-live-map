import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { makeStyle, PALETTES } from "../tiles/style.mjs";
import { SLIDERS, KEYS, PRESETS, DEFAULTS, CHOSEN, BEFORE, presetById, presetOf, settingsToPalette, settingsToStyle, normalize, formatHash, parseHash, settingsText } from "../tiles/tuner.mjs";

const urls = { tilesUrl: "x/{z}/{x}/{y}", glyphsUrl: "x/{fontstack}/{range}", stopsUrl: "x/stops.json" };
const lum = (c) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return 0.299 * r + 0.587 * g + 0.114 * b; };
const chroma = (c) => { const v = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return Math.max(...v) - Math.min(...v); };

const HIS_HASH = "m=44&s=76&h=50&c=48&p=120&r=75&b=100&n=83&z=87&l=95";

test("the Before preset gives the baseline dark style byte for byte, and the light style is untouched", () => {
  assert.deepEqual(settingsToPalette(BEFORE), PALETTES.darkBaseline);
  assert.equal(JSON.stringify(settingsToStyle(BEFORE, makeStyle, urls)), JSON.stringify(makeStyle("dark", { ...urls, palette: PALETTES.darkBaseline })));
  const light = JSON.stringify(makeStyle("light", urls), null, 1);
  assert.equal(createHash("sha256").update(light).digest("hex"), "cd8f035e67a66996ac7c73c44adcdbe8d1175d6e24cb9152ad35d1cd0a676046");
  // the dark style as it was before the tuner existed: the baseline (hashes renewed when the street-name text-max-angle went from 55 to 30)
  const dark = JSON.stringify(makeStyle("dark", { ...urls, palette: PALETTES.darkBaseline }), null, 1);
  assert.equal(createHash("sha256").update(dark).digest("hex"), "e9767be838fbb45bfc1c36e73204085cab69fd75cc2dbe4ade6799f69be9b922");
});

test("the dark map that is drawn is the tuner's output for the chosen settings, layer by layer", () => {
  assert.deepEqual(CHOSEN, parseHash(HIS_HASH).settings);
  assert.equal(formatHash(CHOSEN), HIS_HASH);
  assert.equal(presetOf(CHOSEN).id, "chosen");
  assert.deepEqual(PALETTES.dark, settingsToPalette(CHOSEN));
  assert.notDeepEqual(PALETTES.dark, PALETTES.darkBaseline);
  const drawn = makeStyle("dark", urls), tuned = settingsToStyle(CHOSEN, makeStyle, urls);
  assert.deepEqual(drawn.layers.map((l) => l.id), tuned.layers.map((l) => l.id));
  for (const [i, layer] of drawn.layers.entries()) assert.deepEqual(layer, tuned.layers[i], `layer ${layer.id}`);
  assert.deepEqual(drawn, tuned);
  assert.equal(JSON.stringify(drawn), JSON.stringify(tuned));
  // spot checks of what the settings do to the drawn map
  const paint = (id, prop) => drawn.layers.find((l) => l.id === id).paint[prop];
  assert.equal(paint("primary", "line-color"), "#353330");
  assert.equal(paint("residential", "line-color"), "#3a3c3f");
  assert.equal(paint("motorway", "line-color"), "#443a2b");
  assert.equal(paint("water", "fill-color"), "#102943");
  assert.equal(paint("rail", "line-color"), "#2e2c34");
  assert.equal(paint("bus-stops", "circle-color"), PALETTES.darkBaseline.stop, "bus stops stay at 100%");
  assert.equal(paint("street-names-local", "text-color"), "#d4d4d4");
  assert.equal(drawn.layers.find((l) => l.id === "street-names-local").layout["text-size"], (10.5 + 1.75) * 0.87);
});

test("every slider changes the style, and only what it names", () => {
  const base = JSON.stringify(settingsToStyle(BEFORE, makeStyle, urls));
  for (const { key, min, max } of SLIDERS) {
    const value = BEFORE[key] === min ? max : min;
    const changed = JSON.stringify(settingsToStyle({ ...BEFORE, [key]: value }, makeStyle, urls));
    assert.notEqual(changed, base, `${key} does nothing`);
  }
  const road = (s, k) => settingsToPalette(s).road[k][0];
  assert.equal(road({ ...BEFORE, main: 50 }, "residential"), PALETTES.darkBaseline.road.residential[0], "main streets leave side streets alone");
  assert.equal(road({ ...BEFORE, side: 50 }, "primary"), PALETTES.darkBaseline.road.primary[0]);
  assert.equal(road({ ...BEFORE, highways: 50 }, "tertiary"), PALETTES.darkBaseline.road.tertiary[0]);
  assert.notEqual(road({ ...BEFORE, side: 50 }, "service"), PALETTES.darkBaseline.road.service[0], "service roads follow side streets");
  assert.equal(settingsToPalette({ ...BEFORE, parks: 50 }).road.primary[0], PALETTES.darkBaseline.road.primary[0]);
  assert.equal(settingsToPalette({ ...BEFORE, colour: 0 }).park, PALETTES.darkBaseline.park, "colour is for roads only");
  assert.equal(settingsToPalette({ ...BEFORE, names: 60 }).halo, "#000000");
  assert.equal(settingsToPalette({ ...BEFORE, size: 110 }).labelScale, 1.1);
  const sizes = settingsToStyle({ ...BEFORE, size: 110 }, makeStyle, urls).layers.filter((l) => l.id.startsWith("street-names-")).map((l) => l.layout["text-size"]);
  const sizes0 = makeStyle("dark", { ...urls, palette: PALETTES.darkBaseline }).layers.filter((l) => l.id.startsWith("street-names-")).map((l) => l.layout["text-size"]);
  assert.deepEqual(sizes, sizes0.map((n) => n * 1.1));
});

test("percentages are relative to the baseline dark map, as on /dark-options", () => {
  // option H (streets 55%) and E (everything 60%) are presets of the same arithmetic
  const h = settingsToPalette(presetById("h").values);
  assert.equal(h.road.primary[0], "#454038"); // 0x7d7466 * 0.55
  assert.equal(h.park, PALETTES.darkBaseline.park);
  const e = settingsToPalette(presetById("e").values);
  assert.equal(e.park, "#09190e"); // 0x0f2a17 * 0.6
  assert.equal(e.land, "#000000");
});

test("Best: quiet streets in order, near neutral, parks and water green and blue and below the main streets, rail violet", () => {
  const d = settingsToPalette(presetById("best").values), o = PALETTES.darkBaseline;
  for (const k of Object.keys(d.road)) {
    assert.ok(lum(d.road[k][0]) <= 0.6 * lum(o.road[k][0]) && lum(d.road[k][0]) >= 0.4 * lum(o.road[k][0]), `${k} is about half of the baseline's brightness`);
    assert.ok(chroma(d.road[k][0]) <= 0.45 * chroma(o.road[k][0]) + 1, `${k} keeps about 40% of its colour`);
  }
  const r = (k) => lum(d.road[k][0]);
  assert.ok(r("primary") > r("tertiary") && r("tertiary") > r("residential") && r("residential") > r("service"));
  for (const k of ["park", "water", "wild"]) assert.ok(lum(d[k]) < Math.min(r("primary"), r("secondary"), r("motorway")), `${k} is dimmer than a main street`);
  const [pr, pg, pb] = [1, 3, 5].map((i) => parseInt(d.park.slice(i, i + 2), 16)), [wr, wg, wb] = [1, 3, 5].map((i) => parseInt(d.water.slice(i, i + 2), 16));
  assert.ok(pg > pr && pg > pb && wb > wg && wb > wr);
  const [lr, lg, lb] = [1, 3, 5].map((i) => parseInt(d.lightRail.slice(i, i + 2), 16));
  assert.ok(lb > lg && lr > lg, "light rail is violet");
  assert.ok(lum(d.lightRail) < lum(o.lightRail));
  assert.equal(d.land, "#000000");
  assert.equal(d.labelRoad, "#ffffff");
  assert.equal(d.stopLine, "#ffffff");
});

test("presets are complete, in range, and found again from their values", () => {
  assert.deepEqual(PRESETS.map((p) => p.id), ["chosen", "best", "darker", "darkest", "colour", "nocolour", "e", "h", "j", "before"]);
  for (const p of PRESETS) {
    assert.deepEqual(Object.keys(p.values).sort(), [...KEYS].sort(), p.id);
    assert.deepEqual(normalize(p.values), p.values, `${p.id} is in range`);
    assert.equal(presetOf(p.values).id, p.id);
  }
  assert.deepEqual(DEFAULTS, presetById("best").values);
  const m = (id) => presetById(id).values.main;
  assert.ok(m("best") > m("darker") && m("darker") > m("darkest") && m("darkest") >= 25);
  assert.equal(presetById("colour").values.colour, 80);
  assert.equal(presetById("nocolour").values.colour, 0);
});

test("the settings round-trip through the URL hash, and junk falls back", () => {
  const s = { ...DEFAULTS, main: 42, names: 77, size: 90 };
  const hash = formatHash(s, { at: "colfax", v: "39.74,-104.98,15.00" });
  const back = parseHash(`#${hash}`);
  assert.deepEqual(back.settings, s);
  assert.equal(back.extra.at, "colfax");
  assert.equal(back.fromHash, true);
  assert.deepEqual(parseHash("").settings, DEFAULTS);
  assert.equal(parseHash("").fromHash, false);
  assert.deepEqual(parseHash("#m=abc&s=-5&n=1000").settings, { ...DEFAULTS, side: 0, names: 100 });
  assert.deepEqual(normalize({ main: 999, names: 0, size: 1 }), { ...normalize({}), main: 120, names: 50, size: 80 });
});

test("the copied text names every slider with its value", () => {
  const text = settingsText({ ...DEFAULTS, main: 42 }, { link: "https://example.test/dark-tuner#m=42" });
  for (const { label } of SLIDERS) assert.ok(text.includes(`${label}: `), label);
  assert.match(text, /Main streets: 42%/);
  assert.match(text, /^Dark map settings\n/);
  assert.ok(text.endsWith("https://example.test/dark-tuner#m=42"));
});

test("the tuner page loads the map library from /tuner-data on its own page only, and the main page never does", () => {
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  assert.match(read("public/dark-tuner.html"), /\/tuner-data\/maplibre-gl-csp\.js/);
  for (const f of ["public/index.html", "public/map.js", "public/early-map.js", "public/dark-options.html", "public/sw.js"]) assert.doesNotMatch(read(f), /tuner-data|maplibre/i, f);
  assert.match(read("public/_headers"), /script-src 'self' 'sha256-[A-Za-z0-9+/=]+';/, "the page's CSP is not loosened");
  assert.doesNotMatch(read("public/_headers"), /unsafe-eval|worker-src/);
  const js = read("public/dark-tuner.js");
  assert.doesNotMatch(js, /#[0-9a-fA-F]{6}\b[^\n]*(road|park|water)/, "no palette is copied into the page");
});
