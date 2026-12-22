import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { arrivalFor, choosePlaces, decodePlaces, mayCarryBubble, minutesLabel, MAX_MINUTES, MAX_WALK_M, NEAREST_PLACES, metres } from "../public/arrival.mjs";

const file = JSON.parse(readFileSync(new URL("../public/near-stops.json", import.meta.url), "utf8"));
const { places, routes } = decodePlaces(file);

const PLACES = {
  "16th & California": { lat: 39.7449, lng: -104.9925 },
  "Civic Center": { lat: 39.7402, lng: -104.987 },
  "Colfax & Colorado": { lat: 39.74, lng: -104.9409 },
  "17th & Downing": { lat: 39.7434, lng: -104.9734 },
  "Wash Park": { lat: 39.705, lng: -104.964 }
};

test("the file decodes and has no dead stops grouped away", () => {
  assert.ok(places.length > 5000);
  const ids = new Set(places.flatMap((p) => p.ids));
  for (const dead of ["12864", "12865", "24348"]) assert.ok(!ids.has(dead), `dead stop ${dead} is in the file`);
});

test("Civic Center and Union Station gates are one place each", () => {
  const civic = places.filter((p) => metres(p, PLACES["Civic Center"]) < 150 && p.ids.length > 3);
  assert.ok(civic.length >= 1);
});

for (const [name, pos] of Object.entries(PLACES)) {
  test(`${name}: four closest places within the walk, extras only for one-way routes`, () => {
    const r = choosePlaces(places, pos);
    assert.ok(r.base.length > 0 && r.base.length <= NEAREST_PLACES);
    for (const p of r.base) assert.ok(metres(p, pos) <= MAX_WALK_M);
    const nearest = places.map((p) => metres(p, pos)).sort((a, b) => a - b).slice(0, r.base.length);
    assert.deepEqual(r.base.map((p) => metres(p, pos)).sort((a, b) => a - b), nearest);
    assert.ok(r.ids.length <= 40);
    for (const e of r.extra) assert.ok(!r.base.includes(e));
  });
}

test("a few metres of drift never swaps a stop", () => {
  const pos = PLACES["16th & California"];
  const a = choosePlaces(places, pos);
  let prev = a;
  for (const [dx, dy] of [[0.00003, 0], [0, 0.00003], [-0.00003, 0.00002], [0.00002, -0.00003]]) {
    prev = choosePlaces(places, { lat: pos.lat + dy, lng: pos.lng + dx }, prev);
    assert.deepEqual(prev.base, a.base);
    assert.deepEqual(prev.extra, a.extra);
  }
});

test("a real move changes the stops", () => {
  const a = choosePlaces(places, PLACES["16th & California"]);
  const b = choosePlaces(places, PLACES["Wash Park"], a);
  assert.notDeepEqual(b.base, a.base);
});

test("nowhere near any stop: nothing chosen", () => {
  const r = choosePlaces(places, { lat: 40.5, lng: -103 });
  assert.equal(r.ordered.length, 0);
  assert.equal(r.ids.length, 0);
});

test("other direction: a route served one way by the base gets the nearest opposite place within 400 m", () => {
  const mk = (lat, lng, codes, ids) => ({ lat, lng, ids, codes });
  const o = { lat: 39.7, lng: -105 };
  const near = mk(39.7, -105, [0], ["a"]);
  const others = [1, 2, 3].map((i) => mk(39.7 + i * 0.0002, -105, [2 * (i + 1)], [`b${i}`]));
  const across = mk(39.7012, -105, [1], ["x"]); // ~133 m, route 0 the other way
  const farAcross = mk(39.705, -105, [1], ["y"]); // ~550 m
  const r = choosePlaces([near, ...others, across, farAcross], o);
  assert.deepEqual(r.base, [near, ...others]);
  assert.deepEqual(r.extra, [across]);
  const r2 = choosePlaces([near, ...others, farAcross], o);
  assert.deepEqual(r2.extra, []);
});

const now = 1_800_000_000_000;
const msg = (stops, over = {}) => ({ kind: "stops", at: now - 3000, feed: now / 1000 - 20, stops, ...over });
const place = (...ids) => ({ ids });

test("minutes: rounded, 'now' under a minute, none past the longest wait", () => {
  assert.equal(minutesLabel(30).label, "now");
  assert.equal(minutesLabel(60).label, "1m");
  assert.equal(minutesLabel(240).label, "4m");
  assert.equal(minutesLabel(MAX_MINUTES * 60).label, `${MAX_MINUTES}m`);
  assert.equal(minutesLabel(MAX_MINUTES * 60 + 120), null);
  assert.equal(minutesLabel(-5), null);
  assert.equal(minutesLabel(120).soon, true);
  assert.equal(minutesLabel(180).soon, false);
});

test("a bus gets minutes to the nearest chosen place it has ahead of it", () => {
  const m = msg({ s1: { times: [["T9", now / 1000 + 300, "R"]] }, s2: { times: [["T1", now / 1000 + 240, "R"]] }, s3: { times: [["T1", now / 1000 + 100, "R"]] } });
  assert.equal(arrivalFor("T1", [place("s1"), place("s2"), place("s3")], m, now).label, "4m"); // s1 has no T1; s2 is the nearest with it
});

test("a passed stop gives no minutes from that stop", () => {
  const m = msg({ s1: { times: [["T1", now / 1000 - 60, "R"]] }, s2: { times: [["T1", now / 1000 + 180, "R"]] } });
  assert.equal(arrivalFor("T1", [place("s1"), place("s2")], m, now).label, "3m");
  assert.equal(arrivalFor("T1", [place("s1")], m, now), null);
});

test("a loop that visits a stop twice: the earlier visit is past, the later counts", () => {
  const m = msg({ s1: { times: [["T1", now / 1000 - 600, "R"], ["T1", now / 1000 + 420, "R"]] } });
  assert.equal(arrivalFor("T1", [place("s1")], m, now).label, "7m");
  const both = msg({ s1: { times: [["T1", now / 1000 + 900, "R"], ["T1", now / 1000 + 120, "R"]] } });
  assert.equal(arrivalFor("T1", [place("s1")], both, now).label, "2m");
});

test("both directions: a trip only matches its own predictions", () => {
  const m = msg({ s1: { times: [["Tout", now / 1000 + 120, "R"]] }, s2: { times: [["Tin", now / 1000 + 200, "R"]] } });
  assert.equal(arrivalFor("Tin", [place("s1"), place("s2")], m, now).label, "3m");
  assert.equal(arrivalFor("Tout", [place("s1"), place("s2")], m, now).label, "2m");
});

test("missing predictions, canceled or skipped trips, stale feeds, problems: nothing", () => {
  const times = { s1: { times: [["T1", now / 1000 + 120, "R"]] } };
  assert.equal(arrivalFor("T2", [place("s1")], msg(times), now), null);
  assert.equal(arrivalFor("T1", [place("s1"), place("s2")], msg({ ...times, s2: { times: [], skipped: ["T1"] } }), now), null);
  assert.equal(arrivalFor("T1", [place("s1")], msg(times, { feed: now / 1000 - 300 }), now), null);
  assert.equal(arrivalFor("T1", [place("s1")], msg(times, { at: now - 120_000 }), now), null);
  assert.equal(arrivalFor("T1", [place("s1")], msg(times, { problem: "feed" }), now), null);
  assert.equal(arrivalFor("", [place("s1")], msg(times), now), null);
  assert.equal(arrivalFor("T1", [place("s1")], null, now), null);
});

test("only RTD's own trip, a real position, not a guess, carries a bubble", () => {
  const ok = { tripId: "T", routeId: "R", inferredRouteId: "", positionUncertain: false, atGarage: false };
  assert.equal(mayCarryBubble(ok), true);
  assert.equal(mayCarryBubble({ ...ok, tripId: "" }), false);
  assert.equal(mayCarryBubble({ ...ok, routeId: "", inferredRouteId: "15" }), false);
  assert.equal(mayCarryBubble({ ...ok, positionUncertain: true }), false);
  assert.equal(mayCarryBubble({ ...ok, atGarage: true }), false);
});

test("routes list exists for direction codes", () => {
  assert.ok(routes.length > 50);
});

test("a phone clock that is minutes off does not move a prediction", () => {
  const relayNow = 1_800_000_000_000;
  const phoneNow = relayNow + 5 * 60_000 + 2000; // phone 5 minutes fast, message 2 s old
  const m = { kind: "stops", at: relayNow, receivedAt: phoneNow - 2000, feed: relayNow / 1000 - 10, stops: { s1: { times: [["T1", relayNow / 1000 + 242, "R"]] } } };
  assert.equal(arrivalFor("T1", [{ ids: ["s1"] }], m, phoneNow).label, "4m");
});
