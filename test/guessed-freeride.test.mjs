// The FreeRide's end from RTD's direction name, and where a guessed FreeRide is drawn: the same side-of-street
// position as a normal one once the relay has named its end, and exactly where it is while it has not.
import assert from "node:assert/strict";
import test from "node:test";
import { targetFromDirectionName, targetFromHeadsign } from "../public/freeride.mjs";
import { FREE_RIDE_SIDE_OFFSET_M, freeRideMapPosition } from "../public/map-core.mjs";
import { guessedFreeRideEnd } from "../public/display.mjs";

test("direction names: eastbound ends at Civic Center, westbound at Union Station (as the live rows say)", () => {
  assert.equal(targetFromDirectionName("Eastbound"), "civic");
  assert.equal(targetFromDirectionName("Westbound"), "union");
  assert.equal(targetFromDirectionName("East"), "civic");
  assert.equal(targetFromDirectionName("Unknown"), null);
  assert.equal(targetFromDirectionName(""), null);
  assert.equal(targetFromDirectionName(undefined), null);
  // Live rows 2026-12-21: Eastbound "Free MallRide Civic Center" (1657, 1671, 1677), Westbound "Free MallRide Union Station" (1664, 1669, 1682).
  for (const [name, headsign] of [["Eastbound", "Free MallRide Civic Center"], ["Westbound", "Free MallRide Union Station"]]) {
    assert.equal(targetFromDirectionName(name), targetFromHeadsign(headsign));
  }
});

const free = (extra) => ({ id: "1", routeId: "FREE", lat: 39.7473, lng: -104.99498, ...extra });
const guessedFree = (extra) => ({ id: "2", routeId: "", inferredRouteId: "FREE", lat: 39.7473, lng: -104.99498, freeRideTarget: "", ...extra });
const resolve = (vehicle) => (vehicle.routeId ? vehicle.freeRideTarget : guessedFreeRideEnd(vehicle) || "unknown");

test("a guessed FreeRide with an end sits on the same side of the street as a normal one", () => {
  const normal = freeRideMapPosition(free({ freeRideTarget: "union" }), resolve);
  const guessed = freeRideMapPosition(guessedFree({ freeRideTarget: "union" }), resolve);
  assert.deepEqual(guessed, normal);
  assert.ok(Math.abs(guessed[0] - 39.7473 - FREE_RIDE_SIDE_OFFSET_M / 111_320) < 1e-9, "north-east for Union Station");
  const civic = freeRideMapPosition(guessedFree({ freeRideTarget: "civic" }), resolve);
  assert.ok(civic[0] < 39.7473 && civic[1] < -104.99498, "south-west for Civic Center");
  assert.deepEqual(civic, freeRideMapPosition(free({ freeRideTarget: "civic" }), resolve));
});

test("a guessed FreeRide with no end yet stays exactly where it is, as does any other vehicle", () => {
  assert.deepEqual(freeRideMapPosition(guessedFree(), resolve), [39.7473, -104.99498]);
  assert.deepEqual(freeRideMapPosition(guessedFree({ inferredRouteId: "15", freeRideTarget: "union" }), resolve), [39.7473, -104.99498]);
  assert.deepEqual(freeRideMapPosition({ id: "3", routeId: "15", lat: 39.7, lng: -105 }, resolve), [39.7, -105]);
});
