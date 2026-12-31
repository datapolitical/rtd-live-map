import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { nearVehicles } from "../public/arrival.mjs";
import { KEPT_KEY, byRoute, connectingStops, connectionNow, connections, idsToWatch, keptPair, keptText, meetingOf, mineHtml, lineAhead, nextAfter, stopsAhead, theirsHtml, verdictOf, walkSeconds, watchHtml } from "../public/connection.mjs";
import { decodeStops } from "../public/stops.mjs";

const NOW = 1_700_000_000;
const MS = NOW * 1000;
const look = (route) => ({ color: "#000", textColor: "#fff", label: route });
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

// Colfax runs east along 39.74: the 15 stops at A (Broadway), B (York) and C (Colorado). The 24 crosses at York, 40 m away; the 40 at Colorado.
// Trips 100-109: 15 east; 200-209: 24 to University, ending at 903; 210-219: 24 to Smith Rd; 400-409: 40.
const stops = decodeStops({
  v: 1, feed: "f", routes: ["15", "24", "40", "FREE"], heads: ["Aurora", "University", "Smith <Rd>", "Southmoor"], names: ["York"], dirs: [""],
  places: [[0, 0, 3974036, -10496000, ["902"], [1]]], patterns: [[0, 0, "z", []], [1, 1, "903", []], [1, 2, "904", []], [2, 3, "940", ["942"]]],
  trips: [100, 10, 0, 90, 10, 1, 0, 10, 2, 180, 10, 3]
});
const near = {
  routes: ["15", "24", "40", "FREE"],
  places: [
    { lat: 39.74, lng: -104.98, ids: ["a"], codes: [0, 6] },
    { lat: 39.74, lng: -104.96, ids: ["b"], codes: [0] },
    { lat: 39.74036, lng: -104.96, ids: ["902"], codes: [2] },
    { lat: 39.7415, lng: -104.96, ids: ["905"], codes: [2] }, // the same way, further off
    { lat: 39.7397, lng: -104.96, ids: ["911"], codes: [3] },
    { lat: 39.74, lng: -104.94, ids: ["c"], codes: [0, 4] }
  ]
};
const call = (stopId, stopName, seq, lng, seconds, extra = {}) => ({ stopId, stopName, stopSequence: seq, lat: 39.74, lng, predictedArrivalTime: MS + seconds * 1000, status: "SCHEDULED", ...extra });
const mine = [call("start", "Start", 1, -105, 5), call("a", "Broadway", 2, -104.98, 60), call("b", "York", 3, -104.96, 300), call("c", "Colorado", 4, -104.94, 600)];
const ahead = stopsAhead(mine, MS);
const message = (perStop, extra = {}) => ({ kind: "stops", at: MS, receivedAt: MS, feed: NOW - 10, stops: perStop, ...extra });
const reach = connectingStops({ ahead, places: near.places, routes: near.routes, own: "15" });

test("the bus somebody is on: beside them, an old position reaching further, the one going the other way last", () => {
  const at = { lat: 39.74, lng: -104.98, accuracy: 10 };
  const bus = (id, metresEast, extra = {}) => ({ id, tripId: `t${id}`, routeId: "15", directionName: "Eastbound", timestamp: MS, lat: at.lat, lng: at.lng + metresEast / 85_600, ...extra });
  const list = [bus("far", 300), bus("old", 300, { timestamp: MS - 40_000 }), bus("near", 20), bus("back", 5, { directionName: "Westbound" }), bus("none", 1, { tripId: null }), bus("yard", 1, { atGarage: true })];
  assert.deepEqual(nearVehicles(list, at, MS).map((r) => r.vehicle.id), ["back", "near", "old"], "standing still, only the distance counts");
  assert.deepEqual(nearVehicles(list, { ...at, heading: 90, speed: 9 }, MS).map((r) => r.vehicle.id), ["near", "old", "back"]);
  assert.deepEqual(nearVehicles(list, null, MS), []);
});

test("the stops ahead: not one passed, skipped or without a place, nor the one the trip starts at", () => {
  assert.deepEqual(ahead.map((s) => s.stopId), ["a", "b", "c"]);
  const other = stopsAhead([...mine.slice(0, 2), call("b", "York", 3, -104.96, 300, { status: "SKIPPED" }), call("x", "Nowhere", 5, null, 700), call("y", "Gone", 6, -104.9, -5)], MS);
  assert.deepEqual(other.map((s) => s.stopId), ["a"]);
  assert.deepEqual(stopsAhead(null, MS), []);
});

test("each other route and direction, at its closest stop, in the order they are reached", () => {
  assert.deepEqual(reach.map((r) => [r.route, r.stop.stopId, r.place.ids[0]]), [["24", "b", "911"], ["24", "b", "902"], ["40", "c", "c"]], "not the own route, not the free one, not the further stop");
  assert.deepEqual(idsToWatch(reach), ["911", "902", "c"]);
  assert.deepEqual(idsToWatch(reach, "40"), ["c"]);
  assert.equal(idsToWatch([{ route: "1", place: { ids: Array.from({ length: 60 }, (_, i) => `s${i}`) } }]).length, 40, "the relay's limit");
});

test("the walk: none at the same stop, never less than a crossing, a minute between a station's gates", () => {
  const a = { stopId: "a", lat: 39.74, lng: -104.98 };
  assert.equal(walkSeconds(a, { ...a }), 0);
  assert.equal(walkSeconds(a, { ...a, stopId: "b" }), 30);
  assert.equal(walkSeconds(a, { ...a, stopId: "b", station: true }), 60);
  assert.equal(walkSeconds(a, { stopId: "b", lat: 39.742, lng: -104.98 }), 232);
});

test("what can be caught: a line per route and destination, with the time to spare after the walk", () => {
  const list = connections({ reach, stops, nowMs: MS, trip: "100", liveTrips: new Set(["200"]), message: message({
    902: { times: [["200", NOW + 520], ["201", NOW + 1500], ["202", NOW + 150], ["203", NOW + 250], ["777", NOW + 700]] }, // 202 is long gone by then; nobody knows 777
    911: { times: [["210", NOW + 400]], skipped: ["210"] }, // canceled
    c: { times: [["400", NOW + 700], ["100", NOW + 600]] }
  }) });
  assert.deepEqual(list.map((g) => [g.route, g.head, g.deps.map((d) => [d.trip, d.spare])]), [["24", "University", [["203", -92], ["200", 178], ["201", 1158]]], ["40", "Southmoor", [["400", 100]]]]);
  assert.equal(list[0].deps[1].live, true);
  assert.equal(list[1].deps[0].live, false);
  const waits = connections({ reach, stops, nowMs: MS, trip: "100", message: message({ 902: { times: [["200", NOW + 3000]] }, c: { times: [["400", NOW + 700]] } }) });
  assert.deepEqual(waits.map((g) => g.route), ["40", "24"], "a long wait is listed last, though it is reached first");
  assert.equal(connections({ reach, stops, nowMs: MS + 60_000, trip: "100", message: message({}) }), null, "an old answer is no answer");
  assert.deepEqual(connections({ reach, stops, nowMs: MS, trip: "100", route: "40", message: message({ 902: { times: [["200", NOW + 520]] } }) }), []);
});

test("nobody boards where a trip ends or where it is closed", () => {
  const place = (id) => ({ route: id === "903" ? "24" : "40", stop: ahead[1], place: { ids: [id], lat: 39.74, lng: -104.96 } });
  assert.deepEqual(connections({ reach: [place("903"), place("942")], stops, nowMs: MS, trip: "100", message: message({ 903: { times: [["200", NOW + 900]] }, 942: { times: [["400", NOW + 900]] } }) }), []);
});

test("a bus picked on the map: where the two meet, the first spot with a minute to spare", () => {
  const theirs = (offset) => stopsAhead([{ ...call("s0", "Start", 1, -104.96, -300), lat: 39.75 }, { ...call("902", "York & Colfax", 2, -104.96, offset), lat: 39.74036 }, { ...call("903", "End", 3, -104.96, offset + 300), lat: 39.70 }], MS);
  const meet = meetingOf(ahead, theirs(520));
  assert.deepEqual([meet.stop.stopId, meet.to.stopId, meet.walk, meet.spare], ["b", "902", 42, 178]);
  assert.equal(meetingOf(ahead, theirs(520), { closed: new Set(["902"]) }), null);
  assert.equal(meetingOf(ahead, []), null);
  // The same road: a bus right behind is caught at the next stop; one that is ahead all the way, where it comes closest to working.
  const behind = [call("a", "Broadway", 2, -104.98, 180), call("b", "York", 3, -104.96, 420), call("c", "Colorado", 4, -104.94, 720), call("d", "Far", 5, -104.9, 900)];
  assert.equal(meetingOf(ahead, stopsAhead([mine[0], ...behind], MS)).stop.stopId, "a");
  const faster = behind.map((s, i) => ({ ...s, predictedArrivalTime: ahead[Math.min(i, 2)].eta - [40, 20, 30, 0][i] * 1000 }));
  assert.equal(meetingOf(ahead, faster.map((s) => ({ ...s, eta: s.predictedArrivalTime }))).stop.stopId, "b");
});

const pair = (extra = {}) => ({ mine: { trip: "100", route: "15", head: "Aurora", rail: false }, theirs: { trip: "200", route: "24", head: "University" }, at: { stopId: "b", stopName: "York <St>", lat: 39.74, lng: -104.96 }, to: { stopId: "902", lat: 39.74036, lng: -104.96, gate: "" }, walk: 42, arrive: NOW + 300, leave: NOW + 520, ...extra });
const at = (perStop, extra, later = 0) => connectionNow(pair(extra), message(perStop), MS + later);

test("following both: every answer moves the times, and neither is guessed at", () => {
  assert.deepEqual(at({ b: { times: [["100", NOW + 400]] }, 902: { times: [["200", NOW + 500]] } }), { state: "coming", who: null, arrive: NOW + 400, leave: NOW + 500, spare: 58 });
  assert.equal(at({ b: { times: [["100", NOW + 400], ["100", NOW + 2000]] }, 902: { times: [["200", NOW + 500]] } }).arrive, NOW + 400, "a loop's second visit is not the one");
  const there = at({ b: { times: [] }, 902: { times: [["200", NOW + 200]] } }, { arrive: NOW + 20 });
  assert.deepEqual([there.state, there.wait], ["there", 200], "their own stop has gone from the feed at about its time");
  assert.equal(at({ 902: { times: [["200", NOW + 500]] } }).state, "unknown", "gone five minutes early is not there");
  assert.equal(at({ 902: { times: [["200", NOW + 500]] } }).who, "mine");
  assert.equal(at({ b: { times: [["100", NOW + 300]] } }, { leave: NOW + 30 }).state, "left");
  assert.equal(at({ b: { times: [["100", NOW + 300]] } }).who, "theirs");
  assert.deepEqual([at({ b: { times: [["100", NOW + 300]] }, 902: { times: [], skipped: ["200"] } })].map((r) => [r.state, r.who])[0], ["skipped", "theirs"]);
  assert.deepEqual([at({ b: { times: [], skipped: ["100"] }, 902: { times: [["200", NOW + 500]] } })].map((r) => [r.state, r.who])[0], ["skipped", "mine"]);
  assert.equal(at({ b: { times: [["100", NOW + 400]] }, 902: { times: [["200", NOW + 500]] } }, {}, 60_000).state, "waiting", "old data gives no answer");
  assert.equal(connectionNow(pair(), null, MS).state, "waiting");
});

test("the words for a spare", () => {
  const say = (s) => { const v = verdictOf(s); return `${v.text}: ${v.left} (${v.tone})`; };
  assert.equal(say(240), "You should make it: 4 min to spare (good)");
  assert.equal(say(179), "You'll probably make it: 2 min to spare (good)");
  assert.equal(say(59), "It will be close: no time to spare (close)");
  assert.equal(say(-30), "It will be close: no time to spare (close)");
  assert.equal(say(-31), "You'll probably miss it: about 1 min short (bad)");
  assert.equal(say(-130), "You'll probably miss it: about 2 min short (bad)");
});

test("the next one of the same line, not another destination, a canceled one or the one being followed", () => {
  const m = message({ 902: { times: [["200", NOW + 520], ["210", NOW + 600], ["201", NOW + 900], ["202", NOW + 800], ["203", NOW + 100]], skipped: ["202"] } });
  assert.deepEqual(nextAfter(pair(), m, MS, stops), { trip: "201", time: NOW + 900 });
  assert.equal(nextAfter(pair(), m, MS, null), null);
});

test("kept over a reload, until it is over; anything else under the name is not read", () => {
  assert.deepEqual(keptPair(keptText(pair()), MS), pair());
  assert.equal(keptPair(keptText(pair()), MS + 1_200_000), null);
  for (const junk of [null, "", "{", '{"v":2}', '{"v":1,"pair":{}}', JSON.stringify({ v: 1, pair: { ...pair(), arrive: "x" } })]) assert.equal(keptPair(junk, MS), null, String(junk));
  assert.ok(readFileSync(new URL("../public/map.js", import.meta.url), "utf8").includes(`"${KEPT_KEY}"`), "map.js looks for it by the same name");
});

test("the cards: names are escaped, and each state says what it is", () => {
  const card = (state, extra = {}) => text(watchHtml({ pair: pair({ walk: 60 }), now: { arrive: NOW + 300, leave: NOW + 520, spare: 178, ...state }, ...extra }, look));
  assert.match(card({ state: "coming" }), /^You'll probably make it 2 min to spare 15 gets to York &lt;St&gt; \S+ [AP]M 24 leaves 1 min walk \S+ [AP]M Change$/);
  assert.match(text(watchHtml({ pair: pair({ to: { ...pair().to, gate: "Gate C" } }), now: { state: "coming", arrive: NOW, leave: NOW + 90, spare: 90 } }, look)), /24 leaves Gate C \S+ [AP]M/);
  assert.match(text(watchHtml({ pair: pair(), now: { state: "coming", arrive: NOW, leave: NOW + 90, spare: 90 } }, look)), /24 leaves \S+ [AP]M/);
  assert.match(card({ state: "coming" }, { reporting: false }), / leaves 1 min walk · not on the map yet /);
  const next = { trip: "201", time: NOW + 900 };
  assert.match(card({ state: "coming" }, { next }), /Next 24: /);
  assert.doesNotMatch(card({ state: "coming", spare: 200 }, { next }), /Next 24/, "with time enough the one after is not in the way");
  assert.doesNotMatch(card({ state: "coming" }), /Show both/);
  assert.match(card({ state: "coming" }, { moved: true }), /Show both/);
  assert.match(card({ state: "there", wait: 200 }), /^You're there The 24 leaves in 3 min 24 leaves \S+ [AP]M Change$/, "their own bus is no longer listed");
  assert.match(card({ state: "left" }), /^The 24 has left Change$/);
  assert.match(card({ state: "skipped", who: "mine" }), /^Your bus won't stop there/);
  assert.match(card({ state: "skipped", who: "theirs" }), /^The 24 isn't coming/);
  assert.match(card({ state: "waiting" }), /^Updating… Getting live times 15 gets to .* [AP]M 24 leaves .* [AP]M Change$/, "opened again: the last known times, and no answer yet");
  assert.match(watchHtml({ pair: pair(), now: { state: "waiting", arrive: NOW, leave: NOW } }, look), /connect-old/);
  assert.doesNotMatch(card({ state: "waiting" }), /make it|to spare/);
  assert.match(card({ state: "waiting" }, { late: true }), /^No live times right now/);
  assert.doesNotMatch(card({ state: "waiting" }, { late: true }), /\d [AP]M/);
  for (const state of ["unknown", "left", "skipped"]) assert.doesNotMatch(card({ state, who: "mine" }), /make it|to spare|\d [AP]M/, state);
  const group = { route: "24", head: "Smith <Rd>", deps: [{ trip: "210", route: "24", head: "Smith <Rd>", time: NOW + 500, spare: -60, stop: ahead[1] }, { trip: "211", route: "24", head: "Smith <Rd>", time: NOW + 900, spare: 300, stop: ahead[1] }] };
  const one = theirsHtml({ mine: pair().mine, routes: ["24", "40"], list: [group] }, look);
  assert.equal(one.match(/data-connect-trip/g).length, 1, "one line per destination: the one there is time for");
  assert.match(one, /data-connect-trip="211"/);
  assert.ok(!one.includes("<Rd>"));
  assert.equal(theirsHtml({ mine: pair().mine, routes: ["24", "40"], route: "24", list: [group] }, look).match(/data-connect-trip/g).length, 2, "a picked route shows the ones after it too");
  assert.match(text(theirsHtml({ mine: pair().mine, list: null }, look)), /aren't available right now/);
  assert.doesNotMatch(one, /data-connect-not/);
  assert.match(theirsHtml({ mine: pair().mine, list: [group], guessed: true }, look), /data-connect-not/, "a bus the page guessed can be refused");
  assert.match(text(mineHtml([], look, { located: false })), /Tap it on the map/);
});

test("the line on the map: only what a bus has still to drive", () => {
  const line = [[39.7, -105], [39.71, -105], [39.72, -105], [39.72, -104.99]];
  assert.deepEqual(lineAhead(line, { lat: 39.714, lng: -105.0001 }), [[39.714, -105.0001], [39.72, -105], [39.72, -104.99]]);
  assert.deepEqual(lineAhead(line, { lat: 39.69, lng: -105 }), [[39.69, -105], ...line.slice(1)], "not on its way yet");
  assert.deepEqual(lineAhead(line, { lat: 39.72, lng: -104.98 }), [[39.72, -104.98], line[3]], "past the end");
  assert.deepEqual(lineAhead([[39.7, -105]], { lat: 39.7, lng: -105 }), []);
});

test("a route along the same street comes after the ones that cross it", () => {
  const street = [0, 1, 2, 3, 4].map((i) => ({ stopId: `s${i}`, stopName: `Stop ${i}`, stopSequence: i + 2, lat: 39.74, lng: -105 + i * 0.01, eta: MS + (i + 1) * 60_000 }));
  const places = street.map((s, i) => ({ lat: s.lat, lng: s.lng, ids: [s.stopId], codes: i === 3 ? [0, 2] : [0] }));
  const reach = connectingStops({ ahead: street, places, routes: ["15", "40"], own: "15L" });
  assert.deepEqual(reach.map((r) => [r.route, r.stop.stopId, r.along]), [["40", "s3", false], ["15", "s0", true]]);
  assert.equal(connectingStops({ ahead: street.slice(2), places, routes: ["15", "40"], own: "15L" })[0].route, "15", "a short stretch in common is no matter");
});

const order = (html, attribute) => [...html.matchAll(new RegExp(`data-${attribute}="([^"]*)"`, "g"))].map((m) => m[1]);
const NUMBERED = ["0", "0L", "1", "6", "8", "10", "12", "15L", "16", "19", "20", "24", "28", "32", "38", "40", "43", "44", "48", "52", "65", "73", "83D", "83L", "121", "153", "A", "B", "N", "W"];

test("the route buttons are in number order, however the routes were reached", () => {
  const scrambled = ["1", "28", "19", "48", "32", "121", "W", "44", "38", "43", "0", "A", "153", "83L", "15L", "0L", "83D", "N", "6", "8", "10", "12", "16", "20", "24", "40", "52", "65", "73", "B"];
  assert.deepEqual([...scrambled].sort(byRoute), NUMBERED);
  const group = { route: "1", head: "Downtown", deps: [{ trip: "t1", route: "1", head: "Downtown", time: NOW + 300, spare: 120, stop: ahead[1] }] };
  assert.deepEqual(order(theirsHtml({ mine: pair().mine, routes: scrambled, list: [group] }, look), "connect-route"), NUMBERED);
  assert.deepEqual(order(theirsHtml({ mine: pair().mine, routes: [...scrambled].reverse(), route: "28", list: [group] }, look), "connect-route"), NUMBERED, "a picked route does not move the others");
  assert.equal(scrambled.length, NUMBERED.length, "none is lost or added");
});

test("the list is by the time on each row: a line's next bus decides, not one about to be missed", () => {
  const dep = (route, head, trip, seconds, spare) => ({ trip, route, head, time: NOW + seconds, spare, stop: ahead[1] });
  // The 28 has a bus about to be missed, then one with 49 min to spare; the 43 has one with 5 min. The row shown for the 28 is its next bus.
  const g28 = { route: "28", head: "Federal", deps: [dep("28", "Federal", "t28a", 200, -100), dep("28", "Federal", "t28b", 3200, 49 * 60 + 5)] };
  const g43 = { route: "43", head: "Wadsworth", deps: [dep("43", "Wadsworth", "t43a", 560, 5 * 60 + 5)] };
  const html = theirsHtml({ mine: pair().mine, routes: ["28", "43"], list: [g28, g43] }, look);
  assert.deepEqual(order(html, "connect-trip"), ["t43a", "t28b"]);
  assert.match(text(html), /5 min to spare.*49 min to spare/);
  assert.match(html, /connect-long">49 min to spare/, "a long wait is still gray");
  assert.deepEqual(order(theirsHtml({ mine: pair().mine, routes: ["28", "43"], list: [g43, g28] }, look), "connect-trip"), ["t43a", "t28b"], "the order the lines come in does not matter");
  // The same minute: the lower number first, then the destination. Rows in different minutes keep their time.
  const same = [dep("24", "University", "t24", 900, 60), dep("8", "Zuni", "t8z", 910, 60), dep("8", "Alameda", "t8a", 915, 60), dep("1", "Late", "t1", 960, 60)];
  const tied = theirsHtml({ mine: pair().mine, routes: ["1", "8", "24"], list: same.map((d) => ({ route: d.route, head: d.head, deps: [d] })) }, look);
  assert.deepEqual(order(tied, "connect-trip"), ["t8a", "t8z", "t24", "t1"], "one printed minute: number, then destination");
  // A picked route: all its rows in time order, whatever the destination.
  const picked = theirsHtml({ mine: pair().mine, routes: ["24", "40"], route: "24", list: [
    { route: "24", head: "University", deps: [dep("24", "University", "u1", 600, 100), dep("24", "University", "u2", 1500, 900)] },
    { route: "24", head: "Smith Rd", deps: [dep("24", "Smith Rd", "s1", 1000, 400), dep("24", "Smith Rd", "s2", 1200, 600)] }
  ] }, look);
  assert.deepEqual(order(picked, "connect-trip"), ["u1", "s1", "s2", "u2"]);
});
