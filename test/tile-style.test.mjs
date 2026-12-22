import { test } from "node:test";
import assert from "node:assert/strict";
import { PALETTES, makeStyle } from "../tiles/style.mjs";
import { variantPalette, VARIANTS } from "../tiles/variants.mjs";

const opts = { tilesUrl: "x/{z}/{x}/{y}", glyphsUrl: "x/{fontstack}/{range}", stopsUrl: "x/stops.json" };
const ids = (style) => style.layers.map((l) => l.id);

test("dark: bus stops are drawn under every name, with a white ring", () => {
  const styles = [["dark", makeStyle("dark", opts)], ...Object.keys(VARIANTS).map((id) => [`var-${id}`, makeStyle("dark", { ...opts, palette: variantPalette(id) })])];
  assert.equal(styles.length, 15);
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

test("the ground behind the tiles follows light and dark in app.css, and dark ground can be told from the black land", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  const grounds = [...css.matchAll(/--map-ground:\s*(#[0-9a-f]{6})/g)].map((m) => m[1]);
  assert.equal(grounds.length, 2);
  assert.equal(grounds[0], PALETTES.light.land);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\s*:root \{ --map-ground:/);
  assert.ok(parseInt(grounds[1].slice(1, 3), 16) >= 0x1c, `dark ground ${grounds[1]} is too close to the land ${PALETTES.dark.land}`);
  // Set by script it would arrive late: a beige screen, then a dark one.
  assert.doesNotMatch(readFileSync(new URL("../public/early-map.js", import.meta.url), "utf8"), /style\.background/);
});
