import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMessage, tripStopsFrom, vehicleFromRow } from "../public/relay.mjs";
import { ROUTE_COLOURS } from "../public/routes.mjs";

const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url)));
const f = read("shared/fixtures/fleet-v2.json");
const base = applyMessage(null, f.snapshot);

test("iPhone fixture agrees with the web decoder on motion, removal, a new vehicle and a timestamp-only fix", () => {
  const state = applyMessage(base, f.update);
  assert.deepEqual(state, applyMessage(base, f.complete));
  const [bus, train, added] = state.vehicles.list.map(row => vehicleFromRow(row));
  assert.equal(bus.lng, -104.98739);
  assert.equal(bus.lat, 39.73981);
  assert.equal(bus.delayMin, 4);
  assert.equal(train.timestamp, 1798586904000);
  assert.equal(added.id, "6110");
  assert.equal(base.vehicles.list[2][0], "6304");
  assert.equal(state.vehicles.list.some(r => r[0] === "6304"), false);
});

test("a missed change requires a snapshot and the next revision can explicitly clear a trip", () => {
  assert.equal(applyMessage(null, f.update), null);
  assert.equal(applyMessage(base, f.skip), null);
  const healed = applyMessage(null, f.complete);
  assert.equal(applyMessage(healed, f.tick), healed);
  const bus = vehicleFromRow(applyMessage(healed, f.skip).vehicles.list[0]);
  assert.equal(bus.tripId, "");
  assert.equal(bus.routeId, "");
});

test("trip predictions and schedule stay distinct and both time units decode", () => {
  const [first, second] = tripStopsFrom(f.trip);
  assert.equal(first.predictedArrivalTime, 1798586960000);
  assert.equal(second.predictedArrivalTime, null);
  assert.equal(second.scheduledArrivalTime, 1798587080000);
});

test("trip stops carry the id and position the iPhone map draws, and a stop with no time is kept", () => {
  const [broadway, lincoln, marion] = tripStopsFrom(f.trip);
  assert.deepEqual([broadway.stopId, broadway.lat, broadway.lng], ["100", 39.7401, -104.9877]);
  assert.deepEqual([lincoln.stopId, lincoln.lat, lincoln.lng], ["101", 39.7402, -104.9863]);
  assert.deepEqual([marion.stopSequence, marion.stopId, marion.lat, marion.lng, marion.predictedArrivalTime,
    marion.scheduledArrivalTime], [10, "", null, null, null, null]);
});

test("the direction the iPhone points a badge comes from the service direction name, column 13", () => {
  const [bus, train, added] = applyMessage(base, f.update).vehicles.list.map(row => vehicleFromRow(row));
  assert.deepEqual([bus.directionName, train.directionName, added.directionName], ["Eastbound", "Eastbound", "Eastbound"]);
  assert.equal(vehicleFromRow(base.vehicles.list[2]).directionName, "Unknown");
});

test("iPhone palette mirrors the web palette (refresh with node scripts/ios-colors.mjs)", () => {
  assert.deepEqual(read("ios/RTDLiveMap/RouteColors.json"),
    Object.fromEntries(Object.entries(ROUTE_COLOURS).map(([id, row]) => [id, row.slice(0, 2)])));
});
