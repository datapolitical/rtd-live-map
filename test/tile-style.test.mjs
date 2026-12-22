import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStyle } from "../tiles/style.mjs";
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
