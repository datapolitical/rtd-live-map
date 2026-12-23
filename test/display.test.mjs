import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_COLOUR, DELAY_COLOURS, DIM_COLOUR, NO_ROUTE_COLOUR, badgeStyle, cardBarHtml, cardHeadHtml, cardTripId, clockTime, delayBand, delayText, destinationLabel,
  displayRouteId, guessedFreeRideEnd, inferenceEvidenceText, inferredRouteOf, isGuessed, isRail, lightState, markerLook, routeColours, routeLineLatLngs, routeLongName, routeNamesFrom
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

test("inferred display: the likely route as its own label, flagged as a guess; a real route is never overwritten", () => {
  const v = guessed();
  assert.equal(inferredRouteOf(v), "101E");
  assert.equal(displayRouteId(v), "101E");
  const style = badgeStyle(v);
  assert.equal(style.label, "101E", "no trailing question mark: the page rings guesses in orange instead");
  assert.equal(style.inferred, true);
  assert.equal(badgeStyle(bus()).label, "15");
  assert.equal(badgeStyle(bus()).inferred, false);
  const both = bus({ inferredRouteId: "20" }); // the feed's route wins
  assert.equal(inferredRouteOf(both), "");
  assert.equal(badgeStyle(both).label, "15");
  assert.equal(badgeStyle(bus({ routeId: "" })).label, "");
});

test("the bar: route badge, destination, lateness, next stop and its time", () => {
  const next = { name: "Colfax & Broadway", time: "9:35 PM" };
  const html = cardBarHtml(bus({ delayMin: 4 }), { longName: "Colfax Avenue", next, now: 130_000 });
  assert.match(html, /vehicle-card-badge"[^>]*>15</);
  assert.match(html, /vehicle-card-title">Union Station</);
  assert.match(html, /vehicle-card-delay-late">4 min late</);
  assert.match(html, /Colfax &amp; Broadway.*9:35 PM/);
  assert.match(cardBarHtml(bus({ delayMin: 0 }), { now: 100_000 }), /vehicle-card-delay-ontime">On time</);
  assert.match(cardBarHtml(bus({ headsign: "" }), { longName: "Colfax Avenue", now: 100_000 }), /title">Colfax Avenue</);
  assert.match(cardBarHtml(bus({ headsign: "" }), { details: { destination: "Aurora" }, now: 100_000 }), /title">Aurora</);
  assert.match(cardBarHtml(bus({ routeId: "", headsign: "" }), { now: 100_000 }), /No route given.*Vehicle 1515/);
  assert.match(cardBarHtml(bus(), { loading: true, now: 100_000 }), /Loading stops/);
  assert.doesNotMatch(cardBarHtml(bus({ headsign: "<b>x</b>" }), { next: { name: "<b>y</b>", time: "" } }), /<b>/, "relay text is escaped");
});

test("the bar says when a position is old or the vehicle has gone, and leaves a fresh one alone", () => {
  assert.doesNotMatch(cardBarHtml(bus(), { now: 160_000 }), /ago/);
  assert.match(cardBarHtml(bus(), { now: 400_000 }), /Seen 5m ago/);
  const gone = cardBarHtml(bus({ delayMin: 4 }), { next: { name: "Colfax", time: "9:35 PM" }, now: 400_000, gone: { seenAt: 100_000 } });
  assert.match(gone, /No longer reporting &middot; last seen 5m ago/);
  assert.doesNotMatch(gone, /Colfax|late/, "no predictions for a vehicle that left");
});

test("the opened card: vehicle, occupancy, age, near which stop", () => {
  const html = cardHeadHtml(bus({ delayMin: 4 }), { details: { near: "Colfax & Broadway" }, now: 130_000 });
  assert.match(html, /Vehicle 1515<\/span> &middot; Few seats available &middot; 30s ago/);
  assert.match(html, /near Colfax &amp; Broadway/);
  assert.match(cardHeadHtml(bus({ positionUncertain: true }), { now: 999_999 }), /position age unknown/);
  assert.doesNotMatch(cardHeadHtml(bus({ label: "<b>x</b>" }), {}), /<b>x/, "relay text is escaped");
});

test("an inferred bus: the bar says likely, the opened card gives the relay's evidence in words", () => {
  const bar = cardBarHtml(guessed(), { now: 100_000 });
  assert.match(bar, /vehicle-card-badge-guess"[^>]*>101E</, "ringed, and the route alone");
  assert.match(bar, /Likely to Union Station/);
  assert.match(cardBarHtml(guessed({ inferredHeadsign: "" }), { now: 100_000 }), /Likely Route 101E/);
  const html = cardHeadHtml(guessed(), { now: 100_000 });
  assert.match(html, /vehicle-card-inference/);
  assert.match(html, /Its last trip was Route 15; the next trip in that block is this Route 101E trip, which starts in 3 min, and the bus is at it\./);
  assert.doesNotMatch(html, /isn't saying/);
  assert.match(inferenceEvidenceText(guessed({ inference: { source: "gtfs-rt-tripupdate", fleet: "7712" } })), /lists bus 7712 on this Route 101E trip/);
  assert.match(inferenceEvidenceText(guessed({ inference: { source: "movement", followedKm: 2.4, deviationMin: -3, tripHasNoVehicle: true } })), /followed Route 101E for 2\.4 km, 3 min early on a trip with no bus/);
  assert.match(inferenceEvidenceText(guessed({ inference: null })), /some distance, on schedule/);
});

test("a vehicle RTD gives no route: the card says so in words, and no stops are asked for", () => {
  assert.match(cardHeadHtml(bus({ routeId: "" }), { now: 100_000 }), /RTD isn't saying which route this vehicle is on\./);
  assert.doesNotMatch(cardHeadHtml(bus(), { now: 100_000 }), /isn't saying/);
  assert.equal(cardTripId(bus({ tripId: "t1" })), "t1");
  assert.equal(cardTripId(bus({ routeId: "", tripId: "t1" })), "", "RTD has no stops for a trip it gives no route for");
  assert.equal(cardTripId(guessed({ tripId: "t1" })), "");
  assert.equal(cardTripId(null), "");
});

test("stop times are Denver's, summer and winter, wherever the phone is", () => {
  assert.equal(clockTime(Date.UTC(2026, 11, 23, 23, 5)).replace(/\s/g, " "), "4:05 PM");
  assert.equal(clockTime(Date.UTC(2026, 6, 1, 23, 5)).replace(/\s/g, " "), "5:05 PM");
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
  assert.equal(inferred.label, "101E");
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

test("status bar words: age always, reconnecting when the socket is down, never the count", async () => {
  const { statusPill } = await import("../public/display.mjs");
  assert.equal(statusPill({ ageSeconds: 3, shown: 269, total: 355 }).text, "now");
  const old = statusPill({ ageSeconds: 45, shown: 269, total: 355 });
  assert.equal(old.text, "45s ago");
  assert.match(old.title, /updated 45s ago/);
  assert.match(old.title, /269 of 355 vehicles/);
  assert.doesNotMatch(old.text, /\d+ ?(of|\/) ?\d+|vehicles/);
  const down = statusPill({ ageSeconds: 2, socketDown: true, shown: 5, total: 5 });
  assert.equal(down.text, "Retrying…");
  assert.equal(down.state, "error");
});

// --- Guessed vehicles: the orange ring and the FreeRide circle ---------------------------------------------

const guessedFree = (extra = {}) => guessed({ inferredRouteId: "FREE", inferredHeadsign: "Free MallRide Union Station", directionName: "Unknown", freeRideTarget: "", ...extra });

test("a vehicle is guessed when RTD sent no route and the relay named one; a known trip or RTD's route never is", () => {
  assert.equal(isGuessed(guessed()), true);
  assert.equal(isGuessed(guessedFree()), true);
  assert.equal(isGuessed(bus()), false);
  assert.equal(isGuessed(bus({ routeId: "", inferredRouteId: "" })), false, "an unassigned vehicle is not a guess");
  assert.equal(isGuessed(bus({ inferredRouteId: "20" })), false, "the feed's route wins over a leftover guess");
  assert.equal(isGuessed({ ...bus({ routeId: "E", tripId: "E1" }), knownTrip: true }), false, "a trip the relay knows from another feed carries RTD's route");
  assert.equal(markerLook(bus({ routeId: "FREE" }), { freeTarget: "union" }).inferred, false);
});

test("marker look: RTD's FREE is the circle for its end, never ringed", () => {
  const look = markerLook(bus({ routeId: "FREE" }), { freeTarget: "civic" });
  assert.deepEqual([look.freeRide, look.freeTarget, look.inferred], [true, "civic", false]);
});

test("marker look: a guessed FreeRide whose end the relay named is the same circle, ringed", () => {
  const v = guessedFree({ freeRideTarget: "union" });
  assert.equal(guessedFreeRideEnd(v), "union");
  const look = markerLook(v, { freeTarget: guessedFreeRideEnd(v) });
  assert.deepEqual([look.freeRide, look.freeTarget, look.inferred], [true, "union", true]);
  const civic = guessedFree({ freeRideTarget: "civic" });
  assert.deepEqual([markerLook(civic, { freeTarget: guessedFreeRideEnd(civic) }).freeTarget, markerLook(civic, { freeTarget: "civic" }).inferred], ["civic", true]);
});

test("marker look: a guessed FreeRide with no end yet is the plain unassigned marker, still ringed (works with a relay that sends no end)", () => {
  for (const target of [{ freeRideTarget: "" }, { freeRideTarget: undefined }, { freeRideTarget: "elsewhere" }]) {
    const v = guessedFree(target);
    assert.equal(guessedFreeRideEnd(v), "");
    const look = markerLook(v, { freeTarget: "unknown" });
    assert.deepEqual([look.freeRide, look.label, look.inferred, look.color], [false, "", true, NO_ROUTE_COLOUR.color]);
    assert.equal(markerLook(v, { freeTarget: "unknown", byDelay: true }).label, "");
  }
  assert.equal(guessedFreeRideEnd(guessed({ freeRideTarget: "union" })), "", "an end on a guess for another route means nothing");
});

test("marker look: any other guessed route keeps its badge and colour, ringed; delay colouring still applies", () => {
  const look = markerLook(guessed());
  assert.deepEqual([look.freeRide, look.label, look.inferred, look.color], [false, "101E", true, routeColours("101E").color]);
  assert.equal(markerLook(guessed({ delayMin: 8 }), { byDelay: true }).color, DELAY_COLOURS.late.color);
  assert.equal(markerLook(bus()).inferred, false);
});

test("isUnrouted is true only for the red pill: no RTD route and no guess", async () => {
  const { isUnrouted } = await import("../public/display.mjs");
  assert.equal(isUnrouted({ routeId: "", inferredRouteId: "" }), true);
  assert.equal(isUnrouted({}), true);
  assert.equal(isUnrouted({ routeId: "15" }), false);
  assert.equal(isUnrouted({ routeId: "", inferredRouteId: "15" }), false);
  assert.equal(isUnrouted({ routeId: "", inferredRouteId: "FREE" }), false);
});
