// Zoom 17 on the page (public/early-map.js in a stub browser): a second layer from zoom 16.5 that asks for nothing until a zoom 17
// tile is wanted, leaves the stretched zoom 16 tile showing where a tile is missing, and is not there on *.pages.dev.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = new URL("..", import.meta.url).pathname;

function page(hostname, fetchImpl) {
  const layers = [], fetched = [];
  const L = {
    TileLayer: {
      prototype: { createTile() { return { real: true }; } },
      extend(proto) {
        function Layer(url, options) { this.options = options; layers.push(this); }
        Layer.prototype = { ...proto, on() { return this; }, addTo() { return this; }, redraw() {} };
        return Layer;
      }
    }
  };
  const sandbox = {
    RTD_TILE_COVERAGE: { zooms: {} },
    document: { querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ setAttribute() {}, removeAttribute() {} }) },
    location: { hostname, search: "", origin: "https://" + hostname }, performance: { mark() {} }, localStorage: { getItem: () => null },
    setTimeout: () => 0, matchMedia: () => ({ matches: false, addEventListener() {} }),
    fetch: (u, o) => { fetched.push(String(u)); return (fetchImpl || (() => Promise.reject(new Error("offline"))))(u, o); }, Promise,
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} }, Blob: function () {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "public/early-map.js"), "utf8"), sandbox);
  sandbox.__rtdTiles(L, {});
  return { layers, fetched };
}

test("there is a zoom 17 layer above the main one, from zoom 17 (shown from 16.5 as Leaflet rounds), native zoom 17 only", () => {
  const { layers } = page("live.example");
  assert.equal(layers.length, 2);
  assert.equal(layers[0].options.maxNativeZoom, 16);
  assert.equal(layers[1].options.minZoom, 16.5);
  assert.equal(layers[1].options.minNativeZoom, 17);
  assert.equal(layers[1].options.maxNativeZoom, 17);
});

test("nothing about zoom 17 is fetched when the map opens, only when a zoom 17 tile is wanted", async () => {
  const { layers, fetched } = page("live.example");
  assert.deepEqual(fetched.filter((u) => /17/.test(u)), []);
  const img = layers[1].createTile({ z: 17, x: 1, y: 2 }, () => {});
  assert.ok(img, "the tile element comes back at once");
  await new Promise((r) => setImmediate(r));
  assert.ok(fetched.some((u) => /\/tiles\/manifest\/(light|dark)-17\.json/.test(u)), fetched.join(" "));
});

test("a zoom 17 tile that cannot be had finishes without error and without a picture, so the stretched zoom 16 tile shows", async () => {
  const { layers } = page("live.example", () => Promise.resolve({ ok: true, headers: { get: () => "text/html" }, json: () => Promise.resolve({}) }));
  const results = [];
  const img = layers[1].createTile({ z: 17, x: 1, y: 2 }, (err, el) => results.push([err, el]));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(results.length, 1);
  assert.equal(results[0][0], null);
  assert.equal(results[0][1], img);
  assert.equal(img.src, undefined, "no picture is set");
});

test("on *.pages.dev (no range requests) there is no zoom 17 layer", () => {
  assert.equal(page("rtd-live-map.pages.dev").layers.length, 1);
});

import { makeStyle } from "../tiles/style.mjs";
const urls = { tilesUrl: "x/{z}/{x}/{y}", glyphsUrl: "x/{fontstack}/{range}", stopsUrl: "x/stops.json" };
test("the zoom 17 style differs from the ordinary one only where the zoom 16 look is held: bus stop size and the dark map's later paths", () => {
  for (const name of ["dark", "light"]) {
    const a = makeStyle(name, urls), b = makeStyle(name, { ...urls, forZoom17: true });
    const diff = a.layers.filter((l, i) => JSON.stringify(l) !== JSON.stringify(b.layers[i])).map((l) => l.id);
    const TEXT = ["places", "neighbourhoods", "poi-nature", "poi-major", "street-names-local", "street-names-collector", "street-names-arterial", "road-refs", "water-names"];
    assert.deepEqual([...diff].sort(), [...(name === "dark" ? ["paths"] : []), "bus-stops", ...TEXT].sort());
    // all text 1.5 times larger (halo, spacing and padding with it), the parking "P" and the lines untouched; scale 1 changes nothing of the text
    const c = makeStyle(name, { ...urls, forZoom17: true, textScale17: 1 });
    assert.deepEqual(c.layers.filter((l, i) => JSON.stringify(l) !== JSON.stringify(a.layers[i])).map((l) => l.id), name === "dark" ? ["paths", "bus-stops"] : ["bus-stops"]);
    for (const id of TEXT) {
      const la = a.layers.find((l) => l.id === id), lb = b.layers.find((l) => l.id === id);
      assert.ok(Math.abs(lb.layout["text-size"] - la.layout["text-size"] * 1.5) < 0.01, id + " text size");
      assert.ok(Math.abs(lb.paint["text-halo-width"] - la.paint["text-halo-width"] * 1.5) < 0.01, id + " halo");
      assert.equal(lb.layout["text-max-angle"], la.layout["text-max-angle"]);
    }
    assert.deepEqual(a.layers.find((l) => l.id === "parking"), b.layers.find((l) => l.id === "parking"));
    const stops = b.layers.find((l) => l.id === "bus-stops").paint["circle-radius"];
    const pairs = stops.slice(3); // zoom, radius, zoom, radius ... in MapLibre zooms (Leaflet zoom - 1)
    assert.equal(pairs[pairs.length - 1], pairs[3], "the radius at the last stop equals the radius at zoom 16");
  }
});

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
test("the zoom 17 list is the four children of every zoom 16 tile", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "l17-")), "list.json");
  execFileSync("node", ["tiles/make-list17.mjs", out]);
  const list = JSON.parse(fs.readFileSync(out, "utf8"));
  const text = fs.readFileSync("public/tile-coverage.js", "utf8");
  const cov = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).zooms["16"];
  let n = 0; for (const [, runs] of cov) for (const [a, b] of runs) n += b - a + 1;
  assert.equal(list.length, n * 4);
  assert.equal(new Set(list.map((t) => t.x + "/" + t.y)).size, list.length);
  assert.ok(list.every((t) => t.z === 17));
});
