// When RTD's app feed (GraphQL) fails, the relay serves a whole cycle from RTD's public feed. Those rows say less and say
// it differently: rail lines by RTD's internal ids (101E), trains by a long id, no direction name, no headsign.
// The page must go on showing line letters and direction pointers through it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTripMemory, vehicleFromRow } from "../public/relay.mjs";

// Rows as the relay sent them on 2026-12-30: the same trains and buses from the app feed, then from the public feed.
const APP = [
  ["31", "E", "116058494", null, -104.86541, 39.5206, 207, 1000, null, "35212", null, 1, "E-Line Union Station", "Northbound", null, null, null, null, false, null, null, 0, false],
  ["15", "C", "116058773", null, -105.02219, 39.5901, 187, 1000, null, "25439", null, 12, "C-Line to Mineral", "Southbound", null, null, null, null, false, null, null, 876, false],
  ["9301", "15", "T15E", null, -104.95, 39.74, 90, 1000, 1, "1", 2, 4, "Aurora", "Eastbound", null, null, null, null, false, null, null, 0, false],
  ["8001", "BOUND", "TBOUND", null, -105.25, 40.01, 0, 1000, 1, "1", 2, 4, "Moorhead", "Southbound", null, null, null, null, false, null, null, 0, false]
];
const plain = (id, route, trip, direction) => [id, route, trip, direction, -104.9, 39.7, 90, 1030, 7, "1", 2, null, null, null, null, null, null, null, false, null, null, null, false];
const PUBLIC = [plain("20261230_101E_31", "101E", "116058494", 0), plain("20261230_101C_15", "101C", "116058773", 1), plain("9301", "15", "T15E", 0), plain("8001", "BOND", "TBOUND", 1)];
const vehicles = (rows) => rows.map((row) => vehicleFromRow(row));
const said = (list) => list.map((v) => [v.label, v.routeId, v.directionName, v.headsign]);

test("a rail row from the public feed reads as the line's letter and the train's number", () => {
  const letters = { "101C": "C", "101D": "D", "101E": "E", "101T": "T", "103W": "W", "107R": "R", "113B": "B", "113G": "G", "117N": "N", A: "A" };
  for (const [id, letter] of Object.entries(letters)) assert.equal(vehicleFromRow(plain("x", id, "t", 0)).routeId, letter);
  for (const bus of ["116X", "120X", "104L", "15L", "FF1", "FREE"]) assert.equal(vehicleFromRow(plain("x", bus, "t", 0)).routeId, bus);
  assert.equal(vehicleFromRow(PUBLIC[0]).label, "31");
  assert.equal(vehicleFromRow(PUBLIC[0]).id, "20261230_101E_31", "the id itself stays the relay's");
  assert.equal(vehicleFromRow(plain("21~0k3ax", "G", "t", 0)).label, "21");
  assert.equal(vehicleFromRow(plain("9301", "15", "t", 0)).label, "9301");
});

test("a row with no route or trip still reads as having none", () => {
  const v = vehicleFromRow(plain("9301", null, null, null));
  assert.equal(v.routeId, "");
  assert.equal(v.directionId, null);
});

test("a cycle from the public feed keeps each trip's route name, direction and headsign", () => {
  const complete = createTripMemory();
  const before = said(complete(vehicles(APP)));
  assert.deepEqual(said(complete(vehicles(PUBLIC))), before);
  assert.deepEqual(said(complete(vehicles(APP))), before, "and the app feed's own rows are never altered");
});

test("a trip that begins during the fallback takes its direction from another trip of the same route and direction", () => {
  const complete = createTripMemory();
  complete(vehicles(APP));
  const [, , , , next, other, unseen] = complete(vehicles([...PUBLIC, plain("9302", "15", "T15E-next", 0), plain("9303", "15", "T15W", 1), plain("9304", "20", "T20", 0)]));
  assert.equal(next.directionName, "Eastbound");
  assert.equal(next.headsign, "", "a headsign belongs to a trip: it is not borrowed");
  assert.equal(other.directionName, "", "nothing is known about the other direction, so nothing is shown");
  assert.equal(unseen.directionName, "");
});

test("a page opened during the fallback shows no direction rather than a wrong one", () => {
  assert.deepEqual(createTripMemory()(vehicles(PUBLIC)).map((v) => v.directionName), ["", "", "", ""]);
});

test("Unknown, and vehicles with no trip, teach nothing and are left alone", () => {
  const complete = createTripMemory();
  const unknown = [...APP[2]]; unknown[13] = "Unknown";
  const noTrip = [...APP[2]]; noTrip[1] = null; noTrip[2] = null;
  assert.deepEqual(complete(vehicles([unknown, noTrip])).map((v) => v.directionName), ["Unknown", "Eastbound"]);
  assert.equal(complete(vehicles([PUBLIC[2]]))[0].directionName, "");
});

test("the memory is bounded, oldest trips first", () => {
  const complete = createTripMemory({ max: 2 });
  complete(vehicles(APP.slice(0, 3)));
  assert.deepEqual(complete(vehicles(PUBLIC.slice(0, 3))).map((v) => v.directionName), ["", "Southbound", "Eastbound"]);
});

test("the map draws every relay state through the memory", () => {
  const map = readFileSync(new URL("../public/map.js", import.meta.url), "utf8");
  assert.match(map, /const completeTrips = createTripMemory\(\);/);
  assert.match(map, /lastVehiclePayload = completeTrips\(state\.vehicles\.list/);
});
