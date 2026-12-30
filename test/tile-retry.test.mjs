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
        function Layer(url, options) { this.options = options; this.handlers = {}; this.redraws = 0; layers.push(this); }
        Layer.prototype = {
          ...proto,
          on(name, fn) { (this.handlers[name] = this.handlers[name] || []).push(fn); return this; },
          fire(name) { (this.handlers[name] || []).forEach((fn) => fn()); },
          addTo() { return this; },
          redraw() { this.redraws++; }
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
    tileError: () => layers[0].fire("tileerror"),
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

test("a tile that failed while the tile set is unchanged is drawn again once the version file answers", async () => {
  const p = page(answers(VERSION));
  p.tileError();
  await p.settle(); await p.settle();
  assert.ok(p.layer.redraws >= 1, "the tiles are requested again");
  assert.equal(p.meta.content, VERSION, "the tile set is still the same one");
});

test("offline when the tiles failed: they are drawn again when the phone comes back online, with no reload", async () => {
  let online = false;
  const p = page(() => (online ? answers(VERSION)() : Promise.reject(new Error("offline"))));
  p.tileError();
  await p.settle(); await p.settle();
  assert.equal(p.layer.redraws, 0, "nothing can be drawn while the version file does not answer");
  online = true;
  p.advance(20000);
  await p.fire("window", "online");
  assert.ok(p.layer.redraws >= 1, "back online: the tiles are requested again");
});

test("offline when the tiles failed: the page keeps trying by itself and draws the tiles when the network is back", async () => {
  let online = false;
  const p = page(() => (online ? answers(VERSION)() : Promise.reject(new Error("offline"))));
  p.tileError();
  await p.settle(); await p.settle();
  await p.flush(2);
  assert.equal(p.layer.redraws, 0);
  online = true;
  await p.flush(1);
  assert.ok(p.layer.redraws >= 1, "a later try finds the version file and redraws");
});

test("waking the phone (the page becomes visible) redraws tiles that failed while it slept", async () => {
  let online = false;
  const p = page(() => (online ? answers(VERSION)() : Promise.reject(new Error("offline"))));
  p.tileError();
  await p.settle(); await p.settle();
  online = true;
  p.advance(20000);
  await p.fire("document", "visibilitychange");
  assert.ok(p.layer.redraws >= 1);
});

test("nothing is redrawn when no tile failed (the check at the start only looks at the version)", async () => {
  const p = page(answers(VERSION));
  await p.flush(1);
  assert.ok(p.versionFetches() >= 1, "the start-up check ran");
  assert.equal(p.layer.redraws, 0);
  await p.fire("window", "online");
  await p.fire("document", "visibilitychange");
  assert.equal(p.layer.redraws, 0);
});

test("a new tile set still switches the page over and redraws, as before", async () => {
  const p = page(answers("0123456789"));
  p.tileError();
  await p.settle(); await p.settle();
  assert.equal(p.meta.content, "0123456789");
  assert.ok(p.layer.redraws >= 1);
});

test("a tile that keeps failing is not retried for ever", async () => {
  const p = page(answers(VERSION));
  p.tileError();
  let seen = 0, quiet = 0;
  for (let i = 0; i < 60 && quiet < 5; i++) {
    await p.settle(); await p.settle();
    p.advance(11000);
    await p.flush(1);
    if (p.layer.redraws > seen) { seen = p.layer.redraws; quiet = 0; p.tileError(); } // the redraw asks for the tile, which fails again
    else quiet++;
  }
  assert.ok(quiet >= 5, "it gives up: no redraw for five rounds in a row");
  assert.ok(p.layer.redraws <= 10, `redrawn ${p.layer.redraws} times`);
});
