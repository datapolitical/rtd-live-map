import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COL } from "../public/relay.mjs";
import { OPENING, THRESHOLD, countInView, decideNoData, fetchControl, viewBounds } from "../scripts/live-control.mjs";

const row = ({ lat, lng, garage = 0 }) => { const r = new Array(23).fill(null); r[COL.id] = "v"; r[COL.lat] = lat; r[COL.lon] = lng; r[COL.atGarage] = garage; return r; };
const [lat0, lng0] = OPENING.center;

test("the opening view matches the page's own centre and zoom", () => {
  const src = readFileSync(new URL("../public/map.js", import.meta.url), "utf8");
  assert.ok(src.includes(`let initialCenter = [${lat0}, ${lng0}];`), "initialCenter in public/map.js changed");
  assert.ok(src.includes(`const initialZoom = ${OPENING.zoom};`), "initialZoom in public/map.js changed");
});
test("the view is a small box around the centre", () => {
  const b = viewBounds(OPENING);
  assert.ok(b.south < lat0 && lat0 < b.north && b.west < lng0 && lng0 < b.east);
  assert.ok(b.north - b.south > 0.04 && b.north - b.south < 0.07);
  assert.ok(b.east - b.west > 0.02 && b.east - b.west < 0.045);
});
test("counts only vehicles in view and not at a garage", () => {
  const rows = [row({ lat: lat0, lng: lng0 }), row({ lat: lat0 + 0.01, lng: lng0 }), row({ lat: lat0, lng: lng0, garage: 1 }), row({ lat: lat0 + 1, lng: lng0 }), row({ lat: lat0, lng: lng0 + 1 }), row({ lat: NaN, lng: lng0 }), "junk", null];
  assert.equal(countInView(rows), 2);
  assert.equal(countInView(undefined), 0);
});
test("decision: 3 or more in view fails the check", () => {
  assert.deepEqual([decideNoData({ count: THRESHOLD }).fail, decideNoData({ count: THRESHOLD }).exit], [true, 1]);
  assert.equal(decideNoData({ count: 65 }).fail, true);
});
test("decision: fewer than 3 is a warning (exit 3)", () => {
  for (const count of [0, 1, THRESHOLD - 1]) assert.deepEqual([decideNoData({ count }).fail, decideNoData({ count }).exit], [false, 3]);
});
test("decision: the feed cannot be read is a warning (exit 3)", () => {
  for (const control of [{ error: "could not connect" }, null, undefined, {}]) assert.deepEqual([decideNoData(control).fail, decideNoData(control).exit], [false, 3]);
});
test("fetchControl reports an error when the socket fails or cannot be built", async () => {
  class Boom { constructor() { throw new Error("nope"); } }
  assert.deepEqual(await fetchControl({ WebSocketImpl: Boom }), { error: "nope" });
  class Closes { constructor() { this.l = {}; setTimeout(() => this.l.close?.({}), 0); } addEventListener(t, f) { this.l[t] = f; } close() {} }
  assert.match((await fetchControl({ WebSocketImpl: Closes })).error, /closed/);
});
test("fetchControl counts the first snapshot's vehicles in view", async () => {
  let sent;
  class Feed { constructor(url, opts) { sent = { url, opts }; this.l = {}; setTimeout(() => this.l.message?.({ data: JSON.stringify({ v: 2, kind: "tick", at: 1 }) }), 0); setTimeout(() => this.l.message?.({ data: JSON.stringify({ v: 2, kind: "snapshot", at: 1, vehicles: { list: [row({ lat: lat0, lng: lng0 }), row({ lat: 0, lng: 0 })] } }) }), 5); }
    addEventListener(t, f) { this.l[t] = f; } close() {} }
  const r = await fetchControl({ url: "wss://x/live/stream", origin: "https://x", WebSocketImpl: Feed });
  assert.deepEqual(r, { count: 1, total: 2 });
  assert.deepEqual(sent, { url: "wss://x/live/stream", opts: { headers: { Origin: "https://x" } } });
});
