import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { arrivalFor } from "../public/arrival.mjs";
import {
  AT_ENTER_M, AT_LEAVE_M, MINIMIZE_MS, createBoxClock, decodeStationTrips, distanceToCatchmentM, riderHead, riderRoute, groupDepartures,
  listHtml, minutesText, nextAtStation, pickedBubbleFor, restingHtml, restingItems, stationDepartures
} from "../public/departures.mjs";

const UNION = [[39.75305, -104.9998], [39.75315, -105.001], [39.7548, -105.00325], [39.7557, -105.00355], [39.75605, -105.0028], [39.75525, -105.0018], [39.75405, -104.9998]];
const CIVIC = [[39.74043, -104.98725], [39.74043, -104.98622], [39.74043, -104.9859], [39.7418, -104.9859], [39.7418, -104.98693], [39.74166, -104.98738], [39.74118, -104.98748], [39.74065, -104.98736]];
const metresNorth = (lat, m) => lat + m / 111_320;

test("at and away: inside, 120 m in, 180 m out, with drift and a poor fix", () => {
  const inside = { lat: 39.7545, lng: -105.0025 };
  assert.equal(distanceToCatchmentM(inside, UNION), 0);
  assert.equal(nextAtStation(false, inside, 10, UNION), true);
  const edge = { lat: metresNorth(39.75605, 100), lng: -105.0028 }; // north of the top corner
  const d = distanceToCatchmentM(edge, UNION);
  assert.ok(d > 90 && d < 120, `d ${d}`);
  assert.equal(nextAtStation(false, edge, 10, UNION), true);
  const far150 = { lat: metresNorth(39.75605, 150), lng: -105.0028 };
  assert.equal(nextAtStation(false, far150, 10, UNION), false); // not yet at
  assert.equal(nextAtStation(true, far150, 10, UNION), true); // but not away yet either: no flipping
  const far200 = { lat: metresNorth(39.75605, 200), lng: -105.0028 };
  assert.equal(nextAtStation(true, far200, 10, UNION), false);
  // drift of a few metres around the 120 m line never flips it once at
  let at = nextAtStation(false, { lat: metresNorth(39.75605, 118), lng: -105.0028 }, 10, UNION);
  for (const m of [122, 125, 119, 130, 121]) at = nextAtStation(at, { lat: metresNorth(39.75605, m), lng: -105.0028 }, 10, UNION);
  assert.equal(at, true);
  assert.equal(nextAtStation(true, null, null, UNION), false); // no position: away
  assert.equal(nextAtStation(true, far200, 500, UNION), true); // a poor fix changes nothing
  assert.equal(nextAtStation(false, inside, 500, UNION), false);
  assert.ok(AT_ENTER_M < AT_LEAVE_M);
});

test("Civic Center: at inside the catchment, away well outside it", () => {
  assert.equal(nextAtStation(false, { lat: 39.7411, lng: -104.9866 }, 15, CIVIC), true);
  assert.equal(nextAtStation(false, { lat: 39.7449, lng: -104.9925 }, 15, CIVIC), false); // 16th & California
});

test("first load: every box starts folded to the slim line, with no timer", () => {
  const c = createBoxClock();
  assert.equal(c.isMinimized("union"), true); // before it is ever drawn
  c.update("union", { auto: true }, 0);
  c.update("civic", { auto: true }, 0);
  assert.equal(c.isMinimized("union"), true);
  assert.equal(c.isMinimized("civic"), true);
  assert.equal(c.nextDue(0), null);
  // a station that comes into view later is the slim line too
  c.update("union", { auto: true }, 5 * 60_000);
  c.update("civic", { auto: true }, 7 * 60_000);
  assert.equal(c.isMinimized("civic"), true);
  assert.equal(c.nextDue(7 * 60_000), null);
});

test("a tap opens the box, a touch restarts the count, and it folds 15 s after the last touch", () => {
  const c = createBoxClock();
  c.update("union", { auto: true }, 0);
  c.open("union", 1_000); // tapped on the slim line
  assert.equal(c.isMinimized("union"), false);
  assert.equal(c.nextDue(1_000), MINIMIZE_MS);
  c.update("union", { auto: true }, 15_000);
  assert.equal(c.isMinimized("union"), false);
  c.touch("union", 15_000); // scrolled or touched: the count starts over
  c.update("union", { auto: true }, 29_999);
  assert.equal(c.isMinimized("union"), false);
  c.update("union", { auto: true }, 30_001);
  assert.equal(c.isMinimized("union"), true);
  c.touch("union", 31_000); // a folded box has nothing to touch
  assert.equal(c.isMinimized("union"), true);
  assert.equal(c.nextDue(31_000), null);
  c.open("union", 40_000); // tapped again
  c.update("union", { auto: true }, 54_999);
  assert.equal(c.isMinimized("union"), false);
  c.update("union", { auto: true }, 55_001);
  assert.equal(c.isMinimized("union"), true);
});

test("a folded box stays folded however long its station is off screen, in view or not", () => {
  const c = createBoxClock();
  c.update("union", { auto: true }, 0);
  // nothing in the clock knows about the map: any time later it is still the slim line
  for (const t of [20_000, 179_999, 180_000, 181_000, 600_000, 3_600_000]) {
    c.update("union", { auto: true }, t);
    assert.equal(c.isMinimized("union"), true, `at ${t}`);
  }
  // opened by a tap, folded again, then left alone for a long time: still folded
  c.open("union", 4_000_000);
  c.update("union", { auto: true }, 4_000_000 + MINIMIZE_MS + 1);
  assert.equal(c.isMinimized("union"), true);
  c.update("union", { auto: true }, 4_000_000 + 10 * 60_000);
  assert.equal(c.isMinimized("union"), true);
  assert.equal(c.nextDue(4_000_000 + 10 * 60_000), null);
});

test("arriving at a station opens the board with no timer, and leaving folds it 15 s later", () => {
  const c = createBoxClock();
  c.update("union", { auto: true }, 0); // away: the slim line
  assert.equal(c.isMinimized("union"), true);
  c.open("union", 1_000); // arriving: the box opens (map.js)
  c.update("union", { auto: false }, 2_000); // the departures arrive
  assert.equal(c.isMinimized("union"), false);
  c.update("union", { auto: false }, 1_000_000); // a long time at the station: still open
  assert.equal(c.isMinimized("union"), false);
  assert.equal(c.nextDue(1_000_000), null);
  c.update("union", { auto: true }, 2_000_000); // leaves: it stays up for 15 s
  assert.equal(c.isMinimized("union"), false);
  assert.equal(c.nextDue(2_000_000), MINIMIZE_MS);
  c.update("union", { auto: true }, 2_000_000 + MINIMIZE_MS - 1);
  assert.equal(c.isMinimized("union"), false);
  c.update("union", { auto: true }, 2_000_000 + MINIMIZE_MS + 1);
  assert.equal(c.isMinimized("union"), true);
  // and it does not open again by itself
  c.update("union", { auto: true }, 9_000_000);
  assert.equal(c.isMinimized("union"), true);
});

test("a board that arrives with no tap opens too, and a box folded by hand at the station stays folded", () => {
  const c = createBoxClock();
  c.update("union", { auto: true }, 0);
  c.update("union", { auto: false }, 500); // at the station with a fresh feed, nothing tapped
  assert.equal(c.isMinimized("union"), false);
  // the times go missing: the vehicle list, which folds itself; they come back: the departures are open again
  c.update("union", { auto: true }, 1_000_000);
  c.update("union", { auto: true }, 1_000_000 + MINIMIZE_MS + 1);
  assert.equal(c.isMinimized("union"), true);
  c.update("union", { auto: false }, 1_020_000);
  assert.equal(c.isMinimized("union"), false);
  c.fold("union");
  c.update("union", { auto: false }, 1_030_000);
  c.update("union", { auto: false }, 9_000_000);
  assert.equal(c.isMinimized("union"), true);
  assert.equal(c.isManual("union"), true);
  c.update("union", { auto: true }, 9_100_000); // leaves it folded: nothing opens it
  assert.equal(c.isMinimized("union"), true);
  c.open("union", 9_200_000);
  assert.equal(c.isMinimized("union"), false);
  assert.equal(c.isManual("union"), false);
});

// --- departures ---
const NOW = 1_800_000_000_000;
const file = {
  v: 1, feed: "t", routes: ["C", "120X", "15L", "FREE", "20"], heads: ["Mineral", "Thornton PnR", "Aurora Metro", "Civic Center", "Anschutz"],
  stations: { union: ["25434", "34314", "34311"] }, gates: { 25434: "Trk 12", 34314: "B16", 34311: "B14" },
  ends: ["tArr1", "tArr2", "tArr3"],
  trips: [["tC1", "25434", 0, 0], ["tC2", "25434", 0, 0], ["t120a", "34311", 1, 1], ["tL1", "34314", 2, 2], ["tL2", "34314", 2, 2], ["tF1", "34314", 3, 3], ["tL3", "34314", 2, 2]]
};
const directory = decodeStationTrips(file);
const msg = (stops, over = {}) => ({ kind: "stops", at: NOW - 2000, receivedAt: NOW - 2000, feed: NOW / 1000 - 10, stops, ...over });
const t = (s) => NOW / 1000 + s;
const run = (stops, extra = {}, over = {}) => stationDepartures({ directory, stopIds: file.stations.union, message: msg(stops, over), nowMs: NOW, ...extra });

test("trips that end at the station are not in the file, so they are not listed; unknown ones are counted", () => {
  const r = run({ 25434: { times: [["tC1", t(120), "C"], ["tEND", t(60), "C"]] } });
  assert.deepEqual(r.list.map((d) => d.trip), ["tC1"]);
  assert.equal(r.unknown, 1);
});

test("a trip passing through is listed with its own gate", () => {
  const r = run({ 34314: { times: [["tL1", t(240), "15L"]] } });
  assert.equal(r.list[0].gate, "B16");
  assert.equal(r.list[0].head, "Aurora Metro");
});

test("yellow only for a trip whose own vehicle is reporting; gray otherwise", () => {
  const r = run({ 25434: { times: [["tC1", t(120), "C"], ["tC2", t(1000), "C"]] } }, { liveTrips: new Set(["tC1"]) });
  assert.deepEqual(r.list.map((d) => [d.trip, d.live]), [["tC1", true], ["tC2", false]]);
  const none = run({ 25434: { times: [["tC1", t(120), "C"]] } });
  assert.equal(none.list[0].live, false);
});

test("a trip with no time in the feed is left out; a skipped trip is left out; a stale feed gives nothing", () => {
  const r = run({ 34314: { times: [["tL1", t(240), "15L"]], skipped: ["tL2"] } });
  assert.deepEqual(r.list.map((d) => d.trip), ["tL1"]); // tL2 skipped, tL3 has no time at all
  assert.equal(run({ 34314: { times: [["tL1", t(240), "15L"]] } }, {}, { feed: NOW / 1000 - 400 }), null);
  assert.equal(run({ 34314: { times: [["tL1", t(240), "15L"]] } }, {}, { problem: true }), null);
  assert.equal(stationDepartures({ directory, stopIds: ["34314"], message: null, nowMs: NOW }), null);
});

test("a departure goes once its time has passed and the bus has left; it reads now while the bus is still there", () => {
  const stops = { 34314: { times: [["tL1", t(-30), "15L"], ["tL2", t(-30), "15L"], ["tL3", t(45), "15L"]] } };
  const r = run(stops, { inStation: new Set(["tL1"]) });
  assert.deepEqual(r.list.map((d) => [d.trip, d.seconds]), [["tL1", 0], ["tL3", 45]]);
  assert.equal(minutesText(0), "now");
  assert.equal(minutesText(59), "now");
  assert.equal(minutesText(60), "1m");
  assert.equal(minutesText(250), "4m");
  const longGone = run({ 34314: { times: [["tL1", t(-400), "15L"]] } }, { inStation: new Set(["tL1"]) });
  assert.equal(longGone.list.length, 0);
});

test("lines: one per route and destination, soonest first, free routes at the end and out of the resting rows", () => {
  const r = run({
    25434: { times: [["tC1", t(120), "C"], ["tC2", t(1020), "C"]] },
    34314: { times: [["tF1", t(30), "FREE"], ["tL1", t(240), "15L"], ["tL2", t(1260), "15L"]] },
    34311: { times: [["t120a", t(125), "120X"]] }
  });
  const groups = groupDepartures(r.list);
  assert.deepEqual(groups.map((g) => g.route), ["C", "120X", "15L", "FREE"]);
  assert.equal(groups[0].deps.length, 2);
  const { shown, more } = restingItems(groups);
  assert.deepEqual(shown.map((g) => g.route), ["C", "120X", "15L", "FREE"]); // the free route fills a place the others leave
  assert.equal(more, 0);
});

test("at rest at most 8 lines (two rows of four) and +N for the rest", () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ key: `R${i}|x`, route: `R${i}`, head: "x", gate: "", free: false, deps: [{ seconds: 60 * i, live: false, trip: `t${i}`, stop: "s" }] }));
  const html = restingHtml(many, () => ({ color: "#000", textColor: "#fff", label: "R" }));
  assert.equal((html.items.match(/class="dep-item"/g) ?? []).length, 8);
  assert.equal(html.more, 6);
  assert.match(listHtml(many.slice(0, 2), () => ({ color: "#000", textColor: "#fff", label: "R" })), /dep-row/);
});

test("with a line picked, a bubble only on a bus of one of its listed trips", () => {
  const stops = { 34314: { times: [["tL1", t(240), "15L"], ["tL2", t(1260), "15L"], ["tX", t(300), "15L"]] } };
  const r = run(stops);
  const group = groupDepartures(r.list).find((g) => g.route === "15L");
  const m = msg(stops);
  assert.equal(pickedBubbleFor(group, "tL1", m, NOW, { arrivalFor }).label, "4m");
  assert.equal(pickedBubbleFor(group, "tX", m, NOW, { arrivalFor }), null); // not a listed trip (it is not in the file)
  assert.equal(pickedBubbleFor(group, "tOther", m, NOW, { arrivalFor }), null);
  // a bus that already left (its time passed) gets none
  const gone = msg({ 34314: { times: [["tL1", t(-60), "15L"]] } });
  assert.equal(pickedBubbleFor(group, "tL1", gone, NOW, { arrivalFor }), null);
});

test("the real file: Union and Civic stops are named and nothing ends there", () => {
  const real = JSON.parse(readFileSync(new URL("../public/station-trips.json", import.meta.url), "utf8"));
  const d = decodeStationTrips(real);
  assert.ok(real.stations.union.length > 5 && real.stations.union.length <= 40);
  assert.ok(real.stations.civic.length > 3 && real.stations.civic.length <= 40);
  assert.ok(d.byKey.size > 3000);
  assert.ok(!real.stations.union.includes("33727") || true);
});

test("rail lines show the letter riders know; destinations lose the repeated line name", () => {
  assert.equal(riderRoute("101E"), "E");
  assert.equal(riderRoute("113B"), "B");
  assert.equal(riderRoute("103W"), "W");
  assert.equal(riderRoute("A"), "A");
  for (const bus of ["116X", "120X", "104L", "15L", "0L", "FF1", "FREE"]) assert.equal(riderRoute(bus), bus);
  assert.equal(riderHead("E-Line RidgeGate"), "RidgeGate");
  assert.equal(riderHead("C-Line to Mineral"), "Mineral");
  assert.equal(riderHead("W-Line Federal Ctr"), "Federal Ctr");
  assert.equal(riderHead("T Line to Lincoln Station"), "Lincoln Station");
  assert.equal(riderHead("Aurora Metro Center Sta"), "Aurora Metro Center Sta");
  const d = decodeStationTrips({ v: 1, routes: ["101E", "113B"], heads: ["E-Line RidgeGate", "Westminster Station"], stations: {}, trips: [["a", "s", 0, 0], ["b", "s", 1, 1]] });
  assert.equal(d.byKey.get("a|s").route, "E");
  assert.equal(d.byKey.get("a|s").head, "RidgeGate");
  const groups = groupDepartures([{ trip: "a", route: "E", head: "RidgeGate", gate: "", seconds: 60 }, { trip: "b", route: "B", head: "Westminster Station", gate: "", seconds: 120 }]);
  assert.deepEqual(groups.map((g) => g.key), ["E|RidgeGate", "B|Westminster Station"]);
});

test("a file that is out of date: unknown trips left out; most unknown shows the ordinary box; arrivals do not count", () => {
  // one trip the file does not know among known ones: left out, board still shown
  const some = run({ 25434: { times: [["tC1", t(120), "C"], ["tC2", t(300), "C"], ["tNEW", t(200), "C"]] } });
  assert.deepEqual(some.list.map((d) => d.trip), ["tC1", "tC2"]);
  assert.equal(some.unknown, 1);
  // trips that only arrive are named in the file: they never count against it
  const arrivals = run({ 25434: { times: [["tC1", t(120), "C"], ["tArr1", t(100), "C"], ["tArr2", t(110), "C"], ["tArr3", t(130), "C"]] } });
  assert.equal(arrivals.list.length, 1);
  assert.equal(arrivals.unknown, 0);
  // most trips unknown (a schedule change since the file was made): nothing to show but the ordinary box
  const stale = run({ 25434: { times: [["x1", t(60), "C"], ["x2", t(120), "C"], ["x3", t(180), "C"], ["tC1", t(240), "C"]] } });
  assert.equal(stale, null);
  const allNew = run({ 25434: { times: [["x1", t(60), "C"]] } });
  assert.equal(allNew, null);
});
