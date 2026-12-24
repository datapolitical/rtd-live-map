// The vehicle card lets go of its trip, the page's own zooms are not the rider's, and a route label is escaped
// in the marker's badge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPageMoves } from "../public/map-core.mjs";

const mapJs = readFileSync(new URL("../public/map.js", import.meta.url), "utf8");

test("a zoom the page makes inside byPage is not the rider's; one outside it is", () => {
  const moves = createPageMoves();
  assert.equal(moves.riderZoom(), true);
  let during = null;
  const result = moves.byPage(() => { during = moves.riderZoom(); return 7; });
  assert.equal(during, false);
  assert.equal(result, 7);
  assert.equal(moves.riderZoom(), true);
});

test("nested page moves, and one that throws, leave the rider's zooms counted afterwards", () => {
  const moves = createPageMoves();
  moves.byPage(() => { moves.byPage(() => {}); assert.equal(moves.riderZoom(), false); });
  assert.throws(() => moves.byPage(() => { throw new Error("x"); }));
  assert.equal(moves.riderZoom(), true);
});

test("map.js: the zoomstart handler ignores the page's own zooms, and the page's moves are marked", () => {
  const handler = mapJs.match(/map\.on\("zoomstart", \(\) => \{([\s\S]*?)\n\}\);/)[1];
  assert.match(handler, /pageMoves\.riderZoom\(\)/);
  assert.ok(handler.indexOf("riderZoom") < handler.indexOf("riderMovedMap = true"));
  for (const call of ["map.flyTo(center, zoom", "map.setView(lastKnownLocation, Math.max(map.getZoom(), 15)", "map.setView([vehicle.lat, vehicle.lng]", "map.setView(map.unproject(map.project([place.lat, place.lng], zoom)"]) {
    assert.match(mapJs, new RegExp(`pageMoves\\.byPage\\(\\(\\) => ${call.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), call);
  }
});

test("map.js: the card forgets its trip when it closes, changes vehicle or trip, and asks as its own owner", () => {
  const reset = mapJs.match(/function resetStopView\(\) \{([\s\S]*?)\n\}/)[1];
  assert.match(reset, /relay\.forgetTrip\(stopView\.tripId, "card"\)/);
  assert.ok(reset.indexOf("forgetTrip") < reset.indexOf('stopView.tripId = ""'));
  assert.match(mapJs, /relay\.requestTrip\(tripKey, "card"\)/);
  assert.match(mapJs, /forgetTrip: \(tripId\) => relay\.forgetTrip\(String\(tripId\), "find"\)/);
});

test("map.js: a route label in the marker badge is escaped", () => {
  const icon = mapJs.match(/function markerIcon\([\s\S]*?\n\}/)[0];
  assert.match(icon, /\$\{hubEscape\(label \|\| ""\)\}/);
  assert.doesNotMatch(icon, /\$\{label/);
});
