// A page that stays open and loses its tiles (public/early-map.js in a stub browser). The tile set did not change (the same version
// is still deployed and its files still answer), the tiles failed for a passing reason (phone asleep, offline, a dropped connection),
// and Leaflet never asks for a failed tile again until the map moves. The page has to draw them again by itself, without a reload.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = new URL("..", import.meta.url).pathname;
const VERSION = "6ea1dc73ef";

function page(fetchImpl) {
  const layers = [], fetched = [], timers = [], windowEvents = {}, documentEvents = {};
  let clock = 1_000_000;
  const L = {
    TileLayer: {
      prototype: { createTile() { return { real: true }; } },
      extend(proto) {
        function Layer(url, options) { this.options = options; this.handlers = {}; this.redraws = 0; this._tiles = {}; this.removed = []; this.updates = 0; layers.push(this); }
        Layer.prototype = {
          ...proto,
          on(name, fn) { (this.handlers[name] = this.handlers[name] || []).push(fn); return this; },
          fire(name, e) { (this.handlers[name] || []).forEach((fn) => fn(e)); },
          addTo() { return this; },
          redraw() { this.redraws++; },
          // What Leaflet 1.9.4 does with a failed tile that is taken out: _update() puts back the tiles that are missing.
          _removeTile(key) { this.removed.push(key); delete this._tiles[key]; },
          _update() { this.updates++; (this.onUpdate || (() => {}))(this); }
        };
        return Layer;
      }
    }
  };
  const meta = { content: VERSION };
  const document = {
    hidden: false,
    querySelector: (q) => (q === 'meta[name="tile-version"]' ? meta : null),
    querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, removeAttribute() {} }),
    addEventListener: (n, fn) => { (documentEvents[n] = documentEvents[n] || []).push(fn); }
  };
  const sandbox = {
    RTD_TILE_COVERAGE: { zooms: {} }, document,
    location: { hostname: "live.example", search: "", origin: "https://live.example" }, performance: { mark() {} }, localStorage: { getItem: () => null },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    Date: { now: () => clock },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    fetch: (u, o) => { fetched.push(String(u)); return fetchImpl(String(u), o); }, Promise,
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} }, Blob: function () {},
    addEventListener: (n, fn) => { (windowEvents[n] = windowEvents[n] || []).push(fn); }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "public/early-map.js"), "utf8"), sandbox);
  sandbox.__rtdTiles(L, {});
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    layer: layers[0], layers, fetched, meta, document,
    versionFetches: () => fetched.filter((u) => u === "/tile-version.txt").length,
    // One tile of the layer failed (Leaflet fires tileerror with the tile's coordinates; the failed tile stays in layer._tiles).
    tileError: (key = "5:6:15") => { const [x, y, z] = key.split(":").map(Number); layers[0]._tiles[key] = { el: {} }; layers[0].fire("tileerror", { coords: { x, y, z }, error: new Error("tile") }); },
    tileLoad: (key) => { const [x, y, z] = key.split(":").map(Number); layers[0].fire("tileload", { coords: { x, y, z } }); },
    goodTiles: (...keys) => keys.forEach((k) => { layers[0]._tiles[k] = { el: {} }; }),
    advance: (ms) => { clock += ms; },
    // Runs the timers that are waiting (what the page asked setTimeout for), as many rounds as it takes, and lets the fetches finish.
    async flush(rounds = 1) {
      for (let i = 0; i < rounds; i++) {
        const due = timers.splice(0);
        due.forEach((t) => { clock += t.ms; t.fn(); });
        await settle(); await settle();
      }
    },
    fire: async (target, name) => { ((target === "window" ? windowEvents : documentEvents)[name] || []).forEach((fn) => fn()); await settle(); await settle(); },
    settle
  };
}
const answers = (text) => () => Promise.resolve({ ok: true, headers: { get: () => "text/plain" }, text: () => Promise.resolve(text) });

test("one tile fails among good ones: only that tile is asked for again, the good tiles are never taken out", async () => {
  const p = page(answers(VERSION));
  p.goodTiles("1:1:15", "2:1:15", "3:1:15");
  p.tileError("5:6:15");
  await p.settle(); await p.settle();
  assert.deepEqual(p.layer.removed, ["5:6:15"], "the failed tile is taken out so the layer asks for it again");
  assert.equal(p.layer.updates, 1, "and the layer is asked to fill in what is missing");
  assert.equal(p.layer.redraws, 0, "the whole layer is not redrawn");
  assert.deepEqual(Object.keys(p.layer._tiles).sort(), ["1:1:15", "2:1:15", "3:1:15"], "the good tiles are still there");
  assert.equal(p.meta.content, VERSION, "the tile set is still the same one");
});

test("a failed tile that is no longer in the layer is dropped: nothing is removed or asked for", async () => {
  const p = page(answers(VERSION));
  p.goodTiles("1:1:15");
  p.tileError("5:6:15");
  delete p.layer._tiles["5:6:15"]; // the map moved on and the layer pruned it before the version file answered
  await p.settle(); await p.settle();
  assert.deepEqual(p.layer.removed, []);
  assert.equal(p.layer.updates, 0);
  assert.equal(p.layer.redraws, 0);
  assert.deepEqual(Object.keys(p.layer._tiles), ["1:1:15"]);
});

const offlineThen = (state) => () => (state.online ? answers(VERSION)() : Promise.reject(new Error("offline")));

test("offline when the tiles failed: only the failed tiles are asked for again when the phone comes back online, with no reload", async () => {
  const state = { online: false };
  const p = page(offlineThen(state));
  p.goodTiles("1:1:15");
  p.tileError("5:6:15");
  await p.settle(); await p.settle();
  assert.equal(p.layer.updates, 0, "nothing is asked for while the version file does not answer");
  state.online = true;
  p.advance(20000);
  await p.fire("window", "online");
  assert.deepEqual(p.layer.removed, ["5:6:15"]);
  assert.equal(p.layer.updates, 1);
  assert.equal(p.layer.redraws, 0);
  assert.ok(p.layer._tiles["1:1:15"], "the good tile stayed");
});

test("offline when the tiles failed: the page keeps trying by itself and asks for the failed tiles when the network is back", async () => {
  const state = { online: false };
  const p = page(offlineThen(state));
  p.tileError("5:6:15");
  await p.settle(); await p.settle();
  await p.flush(2);
  assert.equal(p.layer.updates, 0);
  state.online = true;
  await p.flush(1);
  assert.deepEqual(p.layer.removed, ["5:6:15"], "a later try finds the version file and asks again");
  assert.equal(p.layer.updates, 1);
});

test("pageshow (the page comes back from the background) asks again for tiles that failed while it was away", async () => {
  const state = { online: false };
  const p = page(offlineThen(state));
  p.tileError("5:6:15");
  await p.settle(); await p.settle();
  state.online = true;
  p.advance(20000);
  await p.fire("window", "pageshow");
  assert.deepEqual(p.layer.removed, ["5:6:15"]);
});

test("waking the phone (the page becomes visible) asks again for tiles that failed while it slept", async () => {
  const state = { online: false };
  const p = page(offlineThen(state));
  p.tileError("5:6:15");
  await p.settle(); await p.settle();
  state.online = true;
  p.advance(20000);
  await p.fire("document", "visibilitychange");
  assert.deepEqual(p.layer.removed, ["5:6:15"]);
});

test("nothing is taken out or asked for when no tile failed (the check at the start only looks at the version)", async () => {
  const p = page(answers(VERSION));
  p.goodTiles("1:1:15");
  await p.flush(1);
  assert.ok(p.versionFetches() >= 1, "the start-up check ran");
  await p.fire("window", "online");
  await p.fire("document", "visibilitychange");
  assert.deepEqual(p.layer.removed, []);
  assert.equal(p.layer.updates, 0);
  assert.equal(p.layer.redraws, 0);
});

test("a new tile set still switches the page over and redraws the whole layer, as before", async () => {
  const p = page(answers("0123456789"));
  p.goodTiles("1:1:15");
  p.tileError("5:6:15");
  await p.settle(); await p.settle();
  assert.equal(p.meta.content, "0123456789");
  assert.equal(p.layer.redraws, 1);
  assert.deepEqual(p.layer.removed, [], "no tile is picked out: the layer is drawn again from the new address");
});

test("a tile that keeps failing is not retried for ever", async () => {
  const p = page(answers(VERSION));
  p.layer.onUpdate = (layer) => { // the retried tile is asked for and fails again
    const key = "5:6:15";
    queueMicrotask(() => p.tileError(key));
  };
  p.tileError("5:6:15");
  let seen = 0, quiet = 0;
  for (let i = 0; i < 80 && quiet < 5; i++) {
    await p.settle(); await p.settle();
    p.advance(11000);
    await p.flush(1);
    if (p.layer.updates > seen) { seen = p.layer.updates; quiet = 0; } else quiet++;
  }
  assert.ok(quiet >= 5, "it gives up: nothing asked for again in five rounds in a row");
  assert.ok(p.layer.updates <= 10, `asked again ${p.layer.updates} times`);
});

test("the count of tries starts over once a retried tile has loaded, so a page open for hours does not run out", async () => {
  const p = page(answers(VERSION));
  // Seven failed rounds of the same tile: just under the limit of eight.
  let rounds = 0;
  p.layer.onUpdate = () => { rounds++; if (rounds < 7) queueMicrotask(() => p.tileError("5:6:15")); };
  p.tileError("5:6:15");
  for (let i = 0; i < 30; i++) { await p.settle(); await p.settle(); p.advance(11000); await p.flush(1); }
  assert.equal(p.layer.updates, 7, "seven retries, then the tile loaded (no more failures)");
  p.tileLoad("5:6:15"); // the last retry loaded
  // Hours later another tile fails, and fails 7 times: it is still retried every time, because the count started over.
  rounds = 0;
  p.layer.onUpdate = () => { rounds++; if (rounds < 7) queueMicrotask(() => p.tileError("8:9:15")); };
  p.advance(3 * 3600 * 1000);
  p.tileError("8:9:15");
  const before = p.layer.updates;
  for (let i = 0; i < 30; i++) { await p.settle(); await p.settle(); p.advance(11000); await p.flush(1); }
  assert.equal(p.layer.updates - before, 7, `the second tile was retried ${p.layer.updates - before} times`);
});
