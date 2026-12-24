// The vehicle card lets go of its trip, and a route label is escaped in the marker's badge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const mapJs = readFileSync(new URL("../public/map.js", import.meta.url), "utf8");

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
