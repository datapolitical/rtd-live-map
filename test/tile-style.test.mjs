import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeStyle, PALETTES } from "../tiles/style.mjs";
import { variantPalette, VARIANTS, OLD_DARK } from "../tiles/variants.mjs";

const opts = { tilesUrl: "x/{z}/{x}/{y}", glyphsUrl: "x/{fontstack}/{range}", stopsUrl: "x/stops.json" };
const ids = (style) => style.layers.map((l) => l.id);

test("dark: bus stops are drawn under every name, with a white ring", () => {
  const styles = [["dark", makeStyle("dark", opts)], ...Object.keys(VARIANTS).map((id) => [`var-${id}`, makeStyle("dark", { ...opts, palette: variantPalette(id) })])];
  assert.equal(styles.length, 16);
  for (const [name, style] of styles) {
    const order = ids(style);
    const stop = order.indexOf("bus-stops");
    assert.ok(stop > 0, `${name}: has bus stops`);
    for (const l of style.layers.filter((x) => x.type === "symbol" && x.layout["text-field"])) assert.ok(stop < order.indexOf(l.id), `${name}: bus-stops under ${l.id}`);
    assert.ok(stop < order.indexOf("station-squares"), `${name}: bus stops under station squares`);
    const layer = style.layers[stop];
    assert.equal(layer.type, "circle");
    assert.equal(layer.paint["circle-stroke-color"], "#ffffff");
    assert.notEqual(layer.paint["circle-color"], "#ffffff");
  }
});

test("dark: the rail station squares are still the top layer", () => {
  assert.equal(ids(makeStyle("dark", opts)).at(-1), "station-squares");
});

test("light: bus stops stay last, as approved", () => {
  const light = makeStyle("light", opts);
  assert.equal(ids(light).at(-1), "bus-stops");
  assert.equal(light.layers.at(-1).paint["circle-stroke-color"], "#ffffff");
});

test("without a stops file there is no bus-stops layer", () => {
  assert.ok(!ids(makeStyle("dark", { ...opts, stopsUrl: undefined })).includes("bus-stops"));
});

const lum = (c) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return 0.299 * r + 0.587 * g + 0.114 * b; };
const chroma = (c) => { const v = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return Math.max(...v) - Math.min(...v); };

test("variant A is still the dark map as it was before the ratings, and O is the dark map as it is now", () => {
  assert.deepEqual(variantPalette("a"), OLD_DARK);
  assert.deepEqual(variantPalette("o"), PALETTES.dark);
  assert.notDeepEqual(PALETTES.dark, OLD_DARK);
  assert.deepEqual(Object.keys(VARIANTS), "abcdefghijklmno".split(""));
});

test("dark: quiet streets in order, near neutral, with parks and water still green and blue and below the main streets", () => {
  const d = PALETTES.dark, o = OLD_DARK;
  for (const k of Object.keys(d.road)) {
    assert.ok(lum(d.road[k][0]) <= 0.6 * lum(o.road[k][0]), `${k} is about half of its earlier brightness`);
    assert.ok(lum(d.road[k][0]) >= 0.45 * lum(o.road[k][0]), `${k} is still visible`);
    assert.ok(chroma(d.road[k][0]) <= 0.45 * chroma(o.road[k][0]) + 1, `${k} keeps about 40% of its colour`);
  }
  const r = (k) => lum(d.road[k][0]);
  assert.ok(r("primary") > r("tertiary") && r("tertiary") > r("residential") && r("residential") > r("service"), "arterials, collectors, side streets, service roads, quieter each step");
  const mainStreet = Math.min(r("primary"), r("secondary"), r("motorway"));
  for (const k of ["park", "water", "wild"]) assert.ok(lum(d[k]) < mainStreet, `${k} is dimmer than a main street`);
  const [pr, pg, pb] = [1, 3, 5].map((i) => parseInt(d.park.slice(i, i + 2), 16)), [wr, wg, wb] = [1, 3, 5].map((i) => parseInt(d.water.slice(i, i + 2), 16));
  assert.ok(pg > pr && pg > pb, "parks are green");
  assert.ok(wb > wg && wb > wr, "water is blue");
  const [lr, lg, lb] = [1, 3, 5].map((i) => parseInt(d.lightRail.slice(i, i + 2), 16));
  assert.ok(lb > lg && lr > lg, "light rail is violet");
  assert.ok(lum(d.lightRail) < lum(o.lightRail) && lum(d.rail) < lum(o.rail));
  assert.equal(d.land, "#000000");
  assert.equal(d.labelRoad, "#ffffff");
  assert.equal(d.halo, "#000000");
  assert.equal(d.haloW, o.haloW);
  assert.equal(d.labelBoost, o.labelBoost);
});

test("the options page lists the same variants as tiles/variants.mjs, in the same order", () => {
  const js = fs.readFileSync(new URL("../public/dark-options.js", import.meta.url), "utf8");
  const listed = [...js.slice(js.indexOf("const VARIANTS = ["), js.indexOf("const SPOTS")).matchAll(/^\s*\["([a-z])", "([^"]+)"/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(listed, Object.entries(VARIANTS).map(([id, v]) => [id, v.title]));
});

test("light: the approved style output is byte for byte what it was (JSON with one-space indent, sha256)", async () => {
  const { createHash } = await import("node:crypto");
  const text = JSON.stringify(makeStyle("light", opts), null, 1);
  assert.equal(createHash("sha256").update(text).digest("hex"), "3efe4980e712aa9d85af6ca244f680bdb03a2c07cb49cc3fb6d779fcacc7eb1a");
});
