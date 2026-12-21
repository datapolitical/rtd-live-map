import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_COLOUR, DELAY_COLOURS, DIM_COLOUR, NO_ROUTE_COLOUR, badgeStyle, cardHeadHtml, delayBand, delayText, destinationLabel,
  displayRouteId, inferenceEvidenceText, inferredRouteOf, isRail, lightState, routeColours, routeLineLatLngs, routeLongName, routeNamesFrom
} from "../public/display.mjs";
import { ROUTE_COLOURS } from "../public/routes.mjs";

const bus = (extra = {}) => ({ id: "1515", label: "1515", routeId: "15", tripId: "t1", lat: 39.74, lng: -104.99, timestamp: 100_000, headsign: "Union Station", occupancyLabel: "Few seats available", positionUncertain: false, directionName: "West", inferredRouteId: "", inferredHeadsign: "", inference: null, delayMin: null, ...extra });
const guessed = (extra = {}) => bus({ routeId: "", tripId: "", headsign: "", inferredRouteId: "101E", inferredHeadsign: "Union Station", inference: { source: "gtfs-block", startsInMin: 3, previousRouteId: "15" }, ...extra });

test("colour is the page's: a listed route gets its colour, an unknown route the default, none the dim one", () => {
  assert.deepEqual(routeColours("15"), { color: `#${ROUTE_COLOURS["15"][0]}`, textColor: `#${ROUTE_COLOURS["15"][1]}` });
  assert.deepEqual(routeColours("NEWROUTE"), DEFAULT_COLOUR);
  assert.deepEqual(routeColours(""), NO_ROUTE_COLOUR);
});

test("route names come from the relay's table by id; the page's list is only a fallback", () => {
  const table = {
    columns: ["id", "shortName", "longName", "routeType", "mode", "kind", "of"],
    rows: [["C", "C", "Union Station to Mineral Station", 0, "rail", "", null], ["101C", "C", "C Line", 0, "rail", "alias", "C"], ["15", "15", "Colfax Avenue", 3, "bus", "", null], ["MLX", "MLX", "MOG Loop Extra", 3, "bus", "loop-extra", null]]
  };
  const names = routeNamesFrom(table);
  assert.equal(routeLongName("C", names), "Union Station to Mineral Station");
  assert.equal(routeLongName("101C", names), "C Line");
  assert.equal(routeLongName("15", names), "Colfax Avenue");
  assert.equal(routeLongName("MLX", names), "MOG Loop Extra", "a Loop Extra division no colour table lists");
  assert.equal(routeLongName("15", new Map()), ROUTE_COLOURS["15"][2], "no relay table: the fallback name");
  assert.equal(routeLongName("NEWROUTE", names), "", "unknown everywhere: no invented name");
  assert.equal(isRail("C", names), true);
  assert.equal(isRail("15", names), false);
  assert.equal(routeNamesFrom([{ id: "7", longName: "Seven" }]).get("7").longName, "Seven");
  assert.equal(routeNamesFrom(null).size, 0);
  assert.deepEqual(routeColours("ZZ9"), DEFAULT_COLOUR, "an unknown route: default colour (its name would still come from the relay)");
});

test("inferred display: the likely route with a question mark, outlined as a guess; a real route is never overwritten", () => {
  const v = guessed();
  assert.equal(inferredRouteOf(v), "101E");
  assert.equal(displayRouteId(v), "101E");
  const style = badgeStyle(v);
  assert.equal(style.label, "101E?");
  assert.equal(style.inferred, true);
  assert.equal(badgeStyle(bus()).label, "15");
  assert.equal(badgeStyle(bus()).inferred, false);
  const both = bus({ inferredRouteId: "20" }); // the feed's route wins
  assert.equal(inferredRouteOf(both), "");
  assert.equal(badgeStyle(both).label, "15");
  assert.equal(badgeStyle(bus({ routeId: "" })).label, "");
});

test("card text: route name from the relay, destination, delay, occupancy", () => {
  const html = cardHeadHtml(bus({ delayMin: 4 }), { longName: "Colfax Avenue", details: { near: "Colfax & Broadway" }, now: 130_000 });
  assert.match(html, /15 — to Union Station/);
  assert.match(html, /Vehicle 1515/);
  assert.match(html, /near Colfax &amp; Broadway &middot; 4 min late/);
  assert.match(html, /Few seats available &middot; 30s ago/);
  const noHeadsign = cardHeadHtml(bus({ headsign: "" }), { longName: "Colfax Avenue", now: 100_000 });
  assert.match(noHeadsign, /15 — Colfax Avenue/);
  assert.match(cardHeadHtml(bus({ headsign: "" }), { details: { destination: "Aurora" }, now: 100_000 }), /15 — to Aurora/);
  assert.match(cardHeadHtml(bus({ routeId: "", headsign: "" }), { now: 100_000 }), /Unassigned vehicle/);
  assert.match(cardHeadHtml(bus({ positionUncertain: true }), { now: 999_999 }), /position age unknown/);
  assert.doesNotMatch(cardHeadHtml(bus({ headsign: "<b>x</b>" }), {}), /<b>x/, "relay text is escaped");
});

test("card text for an inferred bus: Likely Route X to Y, with the relay's evidence in words", () => {
  const html = cardHeadHtml(guessed(), { now: 100_000 });
  assert.match(html, /Likely Route 101E to Union Station/);
  assert.match(html, /vehicle-card-inference/);
  assert.match(html, /Its last trip was Route 15; the next trip in that block is this Route 101E trip, which starts in 3 min, and the bus is at it\./);
  assert.doesNotMatch(html, /Unassigned/);
  assert.match(inferenceEvidenceText(guessed({ inference: { source: "gtfs-rt-tripupdate", fleet: "7712" } })), /lists bus 7712 on this Route 101E trip/);
  assert.match(inferenceEvidenceText(guessed({ inference: { source: "movement", followedKm: 2.4, deviationMin: -3, tripHasNoVehicle: true } })), /followed Route 101E for 2\.4 km, 3 min early on a trip with no bus/);
  assert.match(inferenceEvidenceText(guessed({ inference: null })), /some distance, on schedule/);
});

test("rail headsigns lose the line prefix", () => {
  assert.equal(destinationLabel({ routeId: "E", headsign: "E-Line Union Station" }), "Union Station");
  assert.equal(destinationLabel({ routeId: "15", headsign: "Union Station" }), "Union Station");
  assert.equal(destinationLabel({ routeId: "15", headsign: " " }), null);
});

test("delay bands: within a minute is on time, later is late, earlier is early, no delay is unknown", () => {
  assert.equal(delayBand(0), "ontime");
  assert.equal(delayBand(1), "ontime");
  assert.equal(delayBand(-1), "ontime");
  assert.equal(delayBand(2), "late");
  assert.equal(delayBand(-2), "early");
  assert.equal(delayBand(null), null);
  assert.equal(delayBand(undefined), null);
  assert.equal(delayText(5), "5 min late");
  assert.equal(delayText(-3), "3 min early");
  assert.equal(delayText(0), "on time");
  assert.equal(delayText(null), "");
});

test("delay colours: the option swaps the badge colour for the band's; the label never changes", () => {
  assert.deepEqual({ ...badgeStyle(bus({ delayMin: 0 }), { byDelay: true }) }.color, DELAY_COLOURS.ontime.color);
  assert.equal(badgeStyle(bus({ delayMin: 6 }), { byDelay: true }).color, DELAY_COLOURS.late.color);
  assert.equal(badgeStyle(bus({ delayMin: -4 }), { byDelay: true }).color, DELAY_COLOURS.early.color);
  assert.equal(badgeStyle(bus({ delayMin: null }), { byDelay: true }).color, DIM_COLOUR.color, "no delay from the relay: grey, not a guess");
  assert.equal(badgeStyle(bus({ delayMin: 6 }), { byDelay: true }).label, "15");
  assert.equal(badgeStyle(bus({ delayMin: 6 })).color, routeColours("15").color, "option off: the route colour");
  assert.equal(badgeStyle(bus({ routeId: "", delayMin: 6 }), { byDelay: true }).color, NO_ROUTE_COLOUR.color, "a bus with no route stays the no-route colour");
  const inferred = badgeStyle(guessed({ delayMin: 3 }), { byDelay: true });
  assert.equal(inferred.label, "101E?");
  assert.equal(inferred.color, DELAY_COLOURS.late.color);
});

test("route lighting: nothing tapped leaves all normal; a tap lights its route and fades the rest", () => {
  const a = bus({ id: "a", routeId: "15" });
  const b = bus({ id: "b", routeId: "20" });
  const c = guessed({ id: "c" });
  assert.equal(lightState(a, ""), "normal");
  assert.equal(lightState(a, "15"), "lit");
  assert.equal(lightState(b, "15"), "faded");
  assert.equal(lightState(c, "101E"), "lit", "a guessed bus lights with its likely route");
  assert.equal(lightState(c, "15"), "faded");
});

test("route line: the trip's stops in order, skipping stops with no position", () => {
  const stops = [
    { stopSequence: 3, lat: 39.3, lng: -104.3 },
    { stopSequence: 1, lat: 39.1, lng: -104.1 },
    { stopSequence: 2, lat: null, lng: null },
    { stopSequence: 4, lat: 39.4, lng: -104.4 }
  ];
  assert.deepEqual(routeLineLatLngs(stops), [[39.1, -104.1], [39.3, -104.3], [39.4, -104.4]]);
  assert.deepEqual(routeLineLatLngs(undefined), []);
});

test("hub expansion: toggle is per hub, and only expanded hubs release their vehicles to the map", async () => {
  const { toggleHub, drawnVehicles } = await import("../public/display.mjs");
  const expanded = new Set();
  const vs = [bus({ id: "a" }), bus({ id: "b" }), bus({ id: "c" }), bus({ id: "d" })];
  const keyOf = (v) => v.id;
  const assignments = new Map([["a", { hub: { id: "union" } }], ["b", { hub: { id: "union" } }], ["c", { hub: { id: "civic" } }]]);
  const ids = () => drawnVehicles(vs, assignments, expanded, keyOf).map(keyOf);
  assert.deepEqual(ids(), ["d"], "collapsed: only vehicles outside every hub");
  assert.equal(toggleHub(expanded, "union"), true);
  assert.deepEqual(ids(), ["a", "b", "d"], "union open, civic still one aggregate");
  assert.equal(toggleHub(expanded, "civic"), true);
  assert.deepEqual(ids(), ["a", "b", "c", "d"], "both can stay open");
  assert.equal(toggleHub(expanded, "union"), false);
  assert.deepEqual(ids(), ["c", "d"], "tap again collapses just that hub");
  const next = [...vs, bus({ id: "e" })];
  assignments.set("e", { hub: { id: "civic" } });
  assert.deepEqual(drawnVehicles(next, assignments, expanded, keyOf).map(keyOf), ["c", "d", "e"], "a vehicle arriving at an open hub is drawn; state survives updates");
});

test("a pinned vehicle (open card, or a tapped station-box badge) keeps its marker inside a collapsed hub", async () => {
  const { drawnVehicles } = await import("../public/display.mjs");
  const vs = [bus({ id: "a" }), bus({ id: "b" }), bus({ id: "d" })];
  const keyOf = (v) => v.id;
  const assignments = new Map([["a", { hub: { id: "union" } }], ["b", { hub: { id: "union" } }]]);
  const expanded = new Set();
  assert.deepEqual(drawnVehicles(vs, assignments, expanded, keyOf, "b").map(keyOf), ["b", "d"]);
  assert.deepEqual(drawnVehicles(vs, assignments, expanded, keyOf, null).map(keyOf), ["d"]);
  assert.deepEqual(drawnVehicles(vs, assignments, expanded, keyOf, "nope").map(keyOf), ["d"]);
});

test("status pill: nothing while fresh, age when stale, reconnecting when the socket is down; never the count", async () => {
  const { statusPill } = await import("../public/display.mjs");
  assert.equal(statusPill({ ageSeconds: 3, shown: 269, total: 355 }), null);
  assert.equal(statusPill({ ageSeconds: 30, shown: 1, total: 1 }), null, "30 s is still fresh");
  const stale = statusPill({ ageSeconds: 45, shown: 269, total: 355 });
  assert.equal(stale.text, "Updated 45s ago");
  assert.match(stale.title, /269 of 355 vehicles/);
  assert.doesNotMatch(stale.text, /\d+ ?(of|\/) ?\d+|vehicles/);
  assert.equal(statusPill({ ageSeconds: 200, shown: 2, total: 2 }).text, "Updated 3m ago");
  const down = statusPill({ ageSeconds: 2, socketDown: true, shown: 5, total: 5 });
  assert.equal(down.text, "Reconnecting…");
  assert.equal(down.state, "error");
});
