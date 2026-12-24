import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeStops, searchStops, stopCardHtml, stopDepartures, stopRowHtml, stopSubText, tripOf } from "../public/stops.mjs";

// Routes 15 and 101E; three places. Trips 100-109: 15 to Union Station, ending at stop 40; 110-119: 15 to Aurora, ending at 30;
// 130-131: the E line, nobody may board at 20.
const FILE = {
  v: 1, feed: "f", routes: ["15", "101E"], heads: ["Union Station", "Aurora <b>", "E-Line RidgeGate"], names: ["E Colfax Ave & Broadway", "Broadway Station", "Main St & 1st Ave"], dirs: ["", "eastbound", "westbound"],
  places: [[0, 1, 3974000, -10498700, ["20001"], [0]], [0, 2, 3974020, -10498700, ["20002"], [0]], [1, 0, 3970000, -10499000, ["30", "40"], [0, 1], ["Gate A", "Track 2"]], [2, 0, 4000000, -10500000, ["50005"], [0]]],
  patterns: [[0, 0, "40", []], [0, 1, "30", []], [1, 2, "99", ["20001"]]],
  trips: [100, 10, 0, 1, 10, 1, 11, 2, 2]
};
const stops = decodeStops(FILE);
const at = (id) => stops.byStop.get(id);
const NOW = 1_700_000_000;
const message = (perStop, extra = {}) => ({ kind: "stops", at: NOW * 1000, receivedAt: NOW * 1000, feed: NOW - 10, stops: perStop, ...extra });
const due = (id, perStop, extra = {}) => stopDepartures({ stops, place: at(id), message: message(perStop), nowMs: NOW * 1000, ...extra });
const look = (route) => ({ color: "#000", textColor: "#fff", label: route });

test("trips: every number of a run is its trip, the numbers between runs are nobody's", () => {
  assert.equal(tripOf(stops, "100").head, "Union Station");
  assert.equal(tripOf(stops, "109").head, "Union Station");
  assert.equal(tripOf(stops, "110").head, "Aurora <b>");
  assert.equal(tripOf(stops, "119").last, "30");
  for (const none of ["99", "120", "129", "132", "", "x100", "100x", "1e2"]) assert.equal(tripOf(stops, none), null, none);
  assert.equal(tripOf(stops, "130").head, "RidgeGate", "the badge already says the line");
  assert.equal(decodeStops({ v: 2 }), null);
  assert.equal(decodeStops(null), null);
});

test("search by name: whole words before beginnings, then the closest; streets typed in full; the way the buses go", () => {
  const near = { lat: 39.74, lng: -104.987 };
  const names = (q, from = near) => searchStops(stops, q, from).map((r) => r.place.id);
  assert.deepEqual(names("colfax broadway"), ["20001", "20002"]);
  assert.deepEqual(names("broadway and colfax", { lat: 39.7403, lng: -104.987 }), ["20002", "20001"], "the closest to where the map is");
  assert.deepEqual(names("colfax westbound"), ["20002"]);
  assert.deepEqual(names("broadway station"), ["30"]);
  assert.deepEqual(names("main street"), ["50005"]);
  assert.deepEqual(names("broadw"), ["20001", "20002", "30"]);
  assert.deepEqual(names("colfax main"), []);
  assert.deepEqual(names("c"), [], "one letter is no search");
  assert.deepEqual(names("15"), [], "a short number is a route or a bus");
  assert.deepEqual(names(""), []);
  assert.deepEqual(searchStops(null, "colfax", near), [], "the file is not in yet");
});

test("search by the stop's number", () => {
  assert.deepEqual(searchStops(stops, "20002").map((r) => r.place.id), ["20002"]);
  assert.deepEqual(searchStops(stops, "2000").map((r) => r.number), ["20001", "20002"]);
  assert.deepEqual(searchStops(stops, "200"), []);
});

test("what comes next: soonest first, with its own destination, and only what can be boarded", () => {
  const list = due("20001", { 20001: { times: [["111", NOW + 600, "15"], ["110", NOW + 120, "15"], ["130", NOW + 60, "101E"]] } }, { liveTrips: new Set(["110"]) });
  assert.deepEqual(list.map((d) => [d.trip, d.route, d.head, d.live]), [["110", "15", "Aurora <b>", true], ["111", "15", "Aurora <b>", false]], "nobody may board trip 130 here");
  assert.deepEqual(due("30", { 30: { times: [["112", NOW + 60, "15"]] }, 40: { times: [["113", NOW + 90, "15"], ["101", NOW + 30, "15"]] } }).map((d) => d.trip), ["113"], "112 ends at 30 and 101 at 40");
  assert.deepEqual(due("30", { 40: { times: [["101", NOW + 60, "15"], ["101", NOW + 900, "15"]] } }).map((d) => d.seconds), [60], "a loop's first call boards, its last does not");
  assert.deepEqual(due("20001", { 20001: { times: [["110", NOW + 60, "15"], ["111", NOW + 90, "15"]], skipped: ["110"] } }).map((d) => d.trip), ["111"], "canceled");
  assert.deepEqual(due("20001", { 20001: { times: [["110", NOW - 5, "15"], ["111", NOW + 91 * 60, "15"]] } }), [], "gone, and too far ahead");
  assert.deepEqual(due("20001", {}), []);
  const twoStops = { ...at("20001"), ids: ["20001", "20002"] };
  const both = stopDepartures({ stops, place: twoStops, message: message({ 20001: { times: [["110", NOW + 90, "15"]] }, 20002: { times: [["110", NOW + 60, "15"]] } }), nowMs: NOW * 1000 });
  assert.deepEqual(both.map((d) => [d.stop, d.seconds]), [["20002", 60]], "a bus calling at two stops of a station is one bus");
});

test("at a station: where each one leaves from, and a line for each gate", () => {
  const list = due("30", { 30: { times: [["130", NOW + 60, "101E"], ["131", NOW + 900, "101E"]] }, 40: { times: [["113", NOW + 90, "15"], ["131", NOW + 600, "101E"]] } }, { liveTrips: new Set(["113"]) });
  assert.deepEqual(list.map((d) => [d.trip, d.gate]), [["130", "Gate A"], ["113", "Track 2"], ["131", "Track 2"]]);
  const html = stopCardHtml(at("30"), list, look);
  assert.equal(html.match(/class="dep-row"/g).length, 3, "the E line leaves from two places: two lines");
  assert.match(html, /RidgeGate<\/span><span class="dep-gate">Gate A</);
  assert.match(html, /aria-label="15 to Aurora &lt;b&gt;, Track 2, 2m: show the vehicle"/);
  assert.doesNotMatch(stopCardHtml(at("20001"), due("20001", { 20001: { times: [["110", NOW + 20, "15"]] } }), look), /dep-gate/, "a stop on the street has none");
});

test("nothing to trust: an old message, or a file older than RTD's schedule", () => {
  assert.equal(stopDepartures({ stops, place: at("20001"), message: message({}), nowMs: (NOW + 60) * 1000 }), null);
  assert.equal(stopDepartures({ stops, place: at("20001"), message: null, nowMs: NOW * 1000 }), null);
  assert.equal(due("20001", { 20001: { times: [["900", NOW + 60, "15"], ["901", NOW + 90, "15"], ["110", NOW + 90, "15"]] } }), null);
  assert.deepEqual(due("20001", { 20001: { times: [["900", NOW + 60, "15"], ["110", NOW + 90, "15"]] } }).map((d) => d.trip), ["110"], "one extra trip is only left out");
});

test("the card and the search row: words for every case, RTD's text escaped", () => {
  assert.match(stopCardHtml(at("20001"), undefined, look), /E Colfax Ave &amp; Broadway.*Eastbound · stop 20001.*Loading/s);
  assert.match(stopCardHtml(at("20001"), null, look), /aren't available for this stop right now/);
  assert.match(stopCardHtml(at("20001"), [], look), /nothing coming here yet/);
  const list = due("20001", { 20001: { times: [["110", NOW + 20, "15"], ["111", NOW + 600, "15"], ["112", NOW + 1200, "15"], ["113", NOW + 1800, "15"]] } }, { liveTrips: new Set(["111"]) });
  const html = stopCardHtml(at("20001"), list, look);
  assert.match(html, /dep-plan">now<.*dep-live">10m<.*dep-plan">20m</);
  assert.doesNotMatch(html, /30m/, "three times a line");
  assert.match(html, /data-stop-trip="111"/, "opens the bus that is on the map");
  assert.doesNotMatch(html, /Aurora <b>/);
  assert.doesNotMatch(stopCardHtml(at("20001"), due("20001", { 20001: { times: [["110", NOW + 20, "15"]] } }), look), /data-stop-trip/, "no bus on the map, nothing to open");
  assert.doesNotMatch(html, /data-stop-photo/, "no photo, no button");
  assert.match(stopCardHtml(at("20001"), list, look, { photo: true }), /stop 20001<button type="button" class="stop-card-photo" data-stop-photo aria-label="See a photo of this stop">See photo ›<\/button><\/span>/);
  assert.equal(stopSubText(at("30")), "", "a station of several stops has no one number");
  assert.equal(stopSubText(at("30"), { routes: 1 }), "15 …");
  assert.match(stopRowHtml({ place: at("30") }), /data-stop="30".*Broadway Station.*15, E/s);
});

test("the real file: every place has a name, a number and a route; Colfax & Broadway is found", () => {
  const real = decodeStops(JSON.parse(readFileSync(new URL("../public/stops.json", import.meta.url), "utf8")));
  assert.ok(real.places.length > 5000);
  assert.ok(real.places.every((p) => p.name && p.ids.length && p.ids.length <= 40 && p.routes.length));
  assert.ok(real.runs.length > 1000 && real.runs.every(([a, b, what], i) => a <= b && what && (i === 0 || a > real.runs[i - 1][1])));
  assert.equal(searchStops(real, "colfax & broadway station", { lat: 39.74, lng: -104.99 })[0].place.name, "Colfax & Broadway Station");
  assert.equal(searchStops(real, "union station", { lat: 39.6, lng: -104.9 })[0].place.name, "Union Station");
  const union = searchStops(real, "union station", { lat: 39.75, lng: -105 })[0].place;
  const gates = JSON.parse(readFileSync(new URL("../public/station-trips.json", import.meta.url), "utf8")).gates;
  const both = union.ids.filter((id) => gates[id]);
  assert.ok(both.length >= 10);
  for (const id of both) assert.equal(union.where.get(id).split(" ")[1], gates[id].split(" ").at(-1), `stop ${id}: the gate the station's own box shows`);
  assert.equal(searchStops(real, "10007")[0].place.name, "W 100th Ave & Pecos St");
});
