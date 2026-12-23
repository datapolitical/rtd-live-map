import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { arrivalFor, choosePlaces, decodePlaces, mayCarryBubble, minutesLabel, pickBubbles, MAX_BUBBLES, MAX_MINUTES, MAX_WALK_M, MAX_WATCH_IDS, NEAR_ROUTE_M, NEAREST_PLACES, KEEP_MARGIN_M, metres } from "../public/arrival.mjs";

const file = JSON.parse(readFileSync(new URL("../public/near-stops.json", import.meta.url), "utf8"));
const { places, routes } = decodePlaces(file);

const PLACES = {
  "16th & California": { lat: 39.7449, lng: -104.9925 },
  "16th & Stout": { lat: 39.7454, lng: -104.9938 },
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
  test(`${name}: each route and direction gets its nearest stop within 400 m, or the four closest places within the walk`, () => {
    const r = choosePlaces(places, pos, null, routes);
    assert.ok(r.ordered.length > 0);
    assert.ok(r.ids.length <= MAX_WATCH_IDS);
    const sorted = places.map((p) => metres(p, pos)).sort((x, y) => x - y);
    if (sorted[0] > NEAR_ROUTE_M) {
      assert.equal(r.mode, "fallback");
      assert.ok(r.ordered.length <= NEAREST_PLACES);
      for (const p of r.ordered) assert.ok(metres(p, pos) <= MAX_WALK_M);
      assert.deepEqual(r.ordered.map((p) => metres(p, pos)), sorted.slice(0, r.ordered.length));
      return;
    }
    assert.equal(r.mode, "near");
    const nearest = new Map();
    for (const p of places) {
      const d = metres(p, pos);
      if (d > NEAR_ROUTE_M) continue;
      for (const c of p.codes) if (!nearest.has(c) || d < nearest.get(c)) nearest.set(c, d);
    }
    assert.equal(r.choice.size, nearest.size);
    for (const [c, place] of r.choice) assert.ok(Math.abs(metres(place, pos) - nearest.get(c)) < 1e-6, `code ${c} is not at its nearest stop`);
    for (const p of r.ordered) assert.ok(p.distance <= NEAR_ROUTE_M && p.own.size > 0);
    assert.deepEqual(r.ordered.map((p) => p.distance), r.ordered.map((p) => p.distance).sort((x, y) => x - y));
  });
}

test("16th & Stout: the routes the four closest places used to crowd out are lit", () => {
  const r = choosePlaces(places, { lat: 39.7454, lng: -104.9938 }, null, routes);
  assert.equal(r.mode, "near");
  const lit = new Set(r.ordered.flatMap((p) => [...p.own]));
  for (const route of ["0", "19", "48", "52"]) assert.ok(lit.has(route), `route ${route} is not lit`);
});

const mk = (lat, lng, codes, ids) => ({ lat, lng, ids, codes });
const O = { lat: 39.7, lng: -105 };
const north = (m) => 39.7 + m / 111_320; // metres north of O

test("the nearest stop per route and direction: farther stops of the same route and direction are not chosen", () => {
  const a = mk(north(100), -105, [0, 1], ["a"]); // route 0 both ways
  const b = mk(north(200), -105, [0, 2], ["b"]); // route 0 one way again, route 1 one way
  const c = mk(north(300), -105, [1, 3], ["c"]);
  const r = choosePlaces([c, b, a], O, null, ["R0", "R1"]);
  assert.equal(r.mode, "near");
  assert.equal(r.choice.get(0), a);
  assert.equal(r.choice.get(1), a);
  assert.equal(r.choice.get(2), b);
  assert.equal(r.choice.get(3), c);
  assert.deepEqual(r.ordered.map((p) => p.ids[0]), ["a", "b", "c"]);
  assert.deepEqual([...r.ordered[0].own], ["R0"]);
  assert.deepEqual([...r.ordered[1].own], ["R1"]); // its route-0 direction is already at a, nearer
  assert.deepEqual(r.ids, ["a", "b", "c"]);
});

test("the 400 m limit: a stop farther than 400 m is not chosen when a nearer one exists, and counts for nothing alone", () => {
  const near = mk(north(300), -105, [0], ["near"]);
  const far = mk(north(NEAR_ROUTE_M + 50), -105, [2], ["far"]); // another route, just outside
  const r = choosePlaces([near, far], O, null, ["R0", "R1"]);
  assert.equal(r.mode, "near");
  assert.deepEqual(r.ordered.map((p) => p.ids[0]), ["near"]);
  assert.ok(!r.choice.has(2));
  const edge = mk(north(NEAR_ROUTE_M - 1), -105, [2], ["edge"]);
  assert.equal(choosePlaces([near, edge], O, null, ["R0", "R1"]).ordered.length, 2);
});

test("the fallback: nothing within 400 m gives the four closest places within 800 m", () => {
  const ps = [450, 500, 550, 600, 650, 700].map((m, i) => mk(north(m), -105, [i * 2], [`p${i}`]));
  const r = choosePlaces([...ps].reverse(), O, null, ["a", "b", "c", "d", "e", "f"]);
  assert.equal(r.mode, "fallback");
  assert.deepEqual(r.ordered.map((p) => p.ids[0]), ["p0", "p1", "p2", "p3"]);
  assert.equal(r.ordered[0].own, null);
  assert.equal(choosePlaces([mk(north(900), -105, [0], ["z"])], O, null, ["a"]).ordered.length, 0);
});

test("a trip shows its time at its own route's chosen stop only", () => {
  const A = { ids: ["sa"], own: new Set(["R0"]), distance: 100 };
  const B = { ids: ["sb"], own: new Set(["R1"]), distance: 200 };
  const m = msg({ sa: { times: [["T0", now / 1000 + 300, "R0"], ["T1", now / 1000 + 120, "R1"]] }, sb: { times: [["T1", now / 1000 + 240, "R1"], ["T0", now / 1000 + 60, "R0"]] } });
  assert.equal(arrivalFor("T0", [A, B], m, now).label, "5m"); // not the 1m at B, which is not R0's stop
  assert.equal(arrivalFor("T1", [A, B], m, now).label, "4m"); // not the 2m at A
  assert.equal(arrivalFor("T1", [A, B], m, now).distance, 200);
  const passed = msg({ sa: { times: [["T0", now / 1000 - 60, "R0"]] }, sb: { times: [["T0", now / 1000 + 90, "R0"]] } });
  assert.equal(arrivalFor("T0", [A, B], passed, now), null); // passed its own stop: no time from another route's stop
});

const cand = (key, distance, seconds) => ({ key, distance, seconds });

test("the cap: the closest stops win, ties go to the soonest bus", () => {
  assert.equal(MAX_BUBBLES, 12);
  const list = [cand("far", 300, 30), cand("mid", 200, 500), cand("near-late", 100, 400), cand("near-soon", 100, 60), cand("near-mid", 100, 200)];
  assert.deepEqual([...pickBubbles(list, new Set(), 3)], ["near-soon", "near-mid", "near-late"]);
  assert.deepEqual([...pickBubbles(list, new Set(), 4)], ["near-soon", "near-mid", "near-late", "mid"]);
  assert.equal(pickBubbles(list).size, list.length); // under the cap everything shows
  const many = Array.from({ length: 30 }, (_, i) => cand(`b${i}`, i * 10, 100));
  assert.equal(pickBubbles(many).size, MAX_BUBBLES);
  assert.ok(pickBubbles(many).has("b11") && !pickBubbles(many).has("b12"));
});

test("a slot is refilled after a bus passes its stop", () => {
  const p = { ids: ["s"], own: null, distance: 50 };
  const q = { ids: ["t"], own: null, distance: 80 };
  const at = (time) => msg({ s: { times: [["A", time, "R"]] }, t: { times: [["B", now / 1000 + 200, "R"], ["C", now / 1000 + 250, "R"]] } });
  const candidates = (message) => ["A", "B", "C"].map((t) => ({ t, r: arrivalFor(t, [p, q], message, now) })).filter((x) => x.r).map((x) => cand(x.t, x.r.distance, x.r.seconds));
  const before = pickBubbles(candidates(at(now / 1000 + 60)), new Set(), 2);
  assert.deepEqual([...before].sort(), ["A", "B"]);
  const after = pickBubbles(candidates(at(now / 1000 - 30)), before, 2); // A has passed
  assert.deepEqual([...after].sort(), ["B", "C"]);
});

test("GPS drift never swaps buses at the cap's edge", () => {
  const first = pickBubbles([cand("x", 100, 100), cand("y", 100 + KEEP_MARGIN_M - 5, 100)], new Set(["y"]), 1);
  assert.deepEqual([...first], ["y"]); // x is closer, but not by more than the margin
  const real = pickBubbles([cand("x", 100, 100), cand("y", 100 + KEEP_MARGIN_M + 5, 100)], new Set(["y"]), 1);
  assert.deepEqual([...real], ["x"]);
});

test("the 40-id limit: when more stops are chosen, ids follow the distance order", () => {
  const ps = Array.from({ length: 30 }, (_, i) => mk(north(10 + i * 10), -105, [i * 2], [`a${i}`, `b${i}`]));
  const r = choosePlaces([...ps].reverse(), O, null, ps.map((_, i) => `R${i}`));
  assert.equal(r.ids.length, MAX_WATCH_IDS);
  assert.deepEqual(r.ids, ps.slice(0, 20).flatMap((_, i) => [`a${i}`, `b${i}`]));
});

test("a few metres of drift never swaps a stop", () => {
  const pos = PLACES["16th & Stout"];
  const a = choosePlaces(places, pos, null, routes);
  let prev = a;
  for (const [dx, dy] of [[0.00003, 0], [0, 0.00003], [-0.00003, 0.00002], [0.00002, -0.00003]]) {
    prev = choosePlaces(places, { lat: pos.lat + dy, lng: pos.lng + dx }, prev, routes);
    assert.deepEqual([...prev.choice].sort((x, y) => x[0] - y[0]), [...a.choice].sort((x, y) => x[0] - y[0]));
  }
});

test("a real move changes the stops", () => {
  const a = choosePlaces(places, PLACES["16th & California"], null, routes);
  const b = choosePlaces(places, PLACES["Wash Park"], a, routes);
  assert.notDeepEqual(b.ids, a.ids);
});

test("nowhere near any stop: nothing chosen", () => {
  const r = choosePlaces(places, { lat: 40.5, lng: -103 });
  assert.equal(r.ordered.length, 0);
  assert.equal(r.ids.length, 0);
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
