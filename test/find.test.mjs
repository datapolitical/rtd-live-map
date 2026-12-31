import assert from "node:assert/strict";
import test from "node:test";
import { routeNamesFrom, statusPill, vehicleNumber } from "../public/display.mjs";
import { OLD_DATA_S } from "../public/live-status.mjs";
import {
  MAX_ROWS, MAX_TRIPS, buildCatalog, countOut, dataIsLive, findResults, firstPickable, fleetNumber, outWords, resultsHtml,
  routeFilterFor, searchBuses, searchRoutes, tripGroupKey, tripsToRequest
} from "../public/find.mjs";

const table = routeNamesFrom({
  columns: ["id", "shortName", "longName", "routeType", "mode", "kind", "of"],
  rows: [
    ["15", "15", "East Colfax Avenue", 3, "bus", "", null],
    ["15L", "15L", "East Colfax Limited", 3, "bus", "", null],
    ["16", "16", "West Colfax Avenue", 3, "bus", "", null],
    ["150", "150", "Aurora Express", 3, "bus", "", null],
    ["20", "20", "20th Avenue", 3, "bus", "", null],
    ["16L", "16L", "West Colfax Limited", 3, "bus", "", null],
    ["BOND", "BOND", "Bond Street", 3, "bus", "", null],
    ["BOUND", "BOUND", "Bound Loop", 3, "bus", "alias", "BOND"],
    ["FREE", "FREE", "16th Street FreeRide", 3, "bus", "", null],
    ["FREERIDE", "FREERIDE", "FreeRide", 3, "bus", "alias", "FREE"],
    ["AB", "AB", "Union Station to Denver Airport Station", 0, "rail", "", null],
    ["A", "A", "Union Station to Denver Airport Station", 0, "rail", "", null],
    ["52", "52", "W 52nd Avenue / South Bannock", 3, "bus", "", null],
    ["MLX", "MLX", "MOG Loop Extra", 3, "bus", "loop-extra", null]
  ]
});

let n = 0;
const bus = (id, routeId, extra = {}) => ({ id: String(id), label: String(id), routeId, tripId: routeId ? `t${id}` : "", lat: 39.7, lng: -105, timestamp: 1000 + n++, headsign: "Union Station", directionName: "West", inferredRouteId: "", atGarage: false, garageName: "", ...extra });
const fleet = [
  bus(6142, "15"), bus(6143, "15"), bus(6144, "15L", { directionName: "East", headsign: "Aurora" }), bus(1500, "20"), bus(1501, "BOUND"), bus(1502, "BOND"),
  bus(3012, "A"), bus(7001, "", { inferredRouteId: "16", tripId: "" }), bus(8001, "16", { atGarage: true, garageName: "Elati" }),
  bus("aaaaaaaa-1111-2222-3333-444444444444", "20"), bus(15, "52")
];
const out = (query, extra = {}) => findResults({ query, names: table, vehicles: fleet, ...extra });
const ids = (result) => result.rows.map((r) => (r.type === "route" ? `route ${r.id}` : `bus ${r.number}`));

test("a route id matches exactly first, then as a prefix, then by the words of its long name", () => {
  assert.deepEqual(ids(out("15")).slice(0, 2), ["route 15", "route 15L"]);
  assert.ok(ids(out("15")).includes("route 150"));
  assert.deepEqual(ids(out("colfax")).sort(), ["route 15", "route 15L", "route 16", "route 16L"].sort());
  assert.deepEqual(ids(out("air")).filter((r) => r.startsWith("route")).sort(), ["route A", "route AB"]);
  const named = searchRoutes(buildCatalog(table, fleet), "east col");
  assert.deepEqual(named.map((r) => r.id).sort(), ["15", "15L"]);
});

test("matching ignores case, and a single character matches ids but never the words of a name", () => {
  assert.equal(out("bond").rows[0].id, "BOND");
  assert.equal(out("BoNd").rows[0].id, "BOND");
  assert.deepEqual(ids(out("a")).filter((r) => r.startsWith("route")), ["route A", "route AB"]);
  assert.equal(out("c").rows.filter((r) => r.type === "route" && r.id === "15").length, 0, "one letter never matches the words of a name");
});

test("an alias gives one row with its real route, found by either name", () => {
  for (const q of ["bond", "bound", "BOUND"]) {
    const routes = out(q).rows.filter((r) => r.type === "route");
    assert.equal(routes.length, 1, q);
    assert.equal(routes[0].id, "BOND");
    assert.equal(routes[0].count, 2, "the vehicles carrying either id");
  }
  const free = out("freeride").rows.filter((r) => r.type === "route");
  assert.deepEqual(free.map((r) => r.id), ["FREE"]);
  assert.equal(buildCatalog(table, fleet).groups.filter((g) => g.ids.has("BOUND")).length, 1);
});

test("the row's badge reads the id most of its vehicles carry, and the filter holds every id of the route", () => {
  const catalog = buildCatalog(table, [bus(1, "BOUND"), bus(2, "BOUND"), bus(3, "BOND")]);
  assert.equal(catalog.byId.get("BOND").label, "BOUND");
  const filter = routeFilterFor(catalog, "BOUND");
  assert.equal(filter.id, "BOND");
  assert.deepEqual([...filter.ids].sort(), ["BOND", "BOUND"]);
  assert.match(filter.color, /^#[0-9A-Fa-f]{6}$/);
  assert.equal(routeFilterFor(catalog, "NOPE"), null);
});

test("a route with no vehicle out is a row that says none out and cannot be picked", () => {
  const row = out("16L").rows[0];
  assert.equal(row.id, "16L");
  assert.equal(row.count, 0);
  assert.equal(row.pickable, false);
  const html = resultsHtml(out("16L"), { live: true });
  assert.match(html, /none out now/);
  assert.match(html, /<button[^>]*disabled/);
  assert.equal(firstPickable(out("16L").rows), null);
  // Within a rank the routes with vehicles out come first.
  assert.deepEqual(ids(out("16")).slice(0, 2), ["route 16", "route 16L"]);
});

test("a parked bus does not count as out when the options hide it, and a guessed one counts for its guessed route", () => {
  const counted = (v) => v.garageName !== "Platte" && !v.atGarage;
  assert.equal(out("16", { counted }).rows.find((r) => r.id === "16").count, 1, "the guessed 16");
  assert.equal(out("16").rows.find((r) => r.id === "16").count, 2, "options showing garage buses: both");
  assert.equal(countOut(fleet, counted, new Set(["16"])), 1);
  assert.equal(countOut(fleet, () => true, new Set(["16"])), 2);
});

test("buses by fleet number: exact first, then prefix, from two digits; trains are not buses; long AVL ids are ignored", () => {
  const result = out("61");
  assert.deepEqual(ids(result).filter((r) => r.startsWith("bus")), ["bus 6142", "bus 6143", "bus 6144"]);
  assert.deepEqual(ids(out("6142")).filter((r) => r.startsWith("bus")), ["bus 6142"]);
  assert.deepEqual(searchBuses(fleet, "6", table), [], "one digit is a route search only");
  assert.deepEqual(searchBuses(fleet, "aaaaaaaa", table), []);
  assert.equal(fleetNumber(fleet.find((v) => v.id.startsWith("aaaaaaaa"))), "");
  const train = searchBuses(fleet, "3012", table)[0];
  assert.equal(train.kind, "Train");
  assert.equal(searchBuses(fleet, "6142", table)[0].kind, "Bus");
  assert.equal(searchBuses(fleet, "7001", table)[0].guessed, true);
  assert.equal(searchBuses(fleet, "8001", table)[0].parked, true, "a parked bus can still be picked");
  assert.equal(searchBuses([bus(4455, "")], "4455", table)[0].kind, "Vehicle", "no route: not called a bus");
});

test("trains are found by their number whichever form of id the relay sent; the row keeps the raw id", () => {
  const trains = [bus("31~abcde", "A"), bus("20261230_101E_31", "A"), bus("52~q9z", "A"), bus("20261230_101E_44", "A")];
  assert.equal(vehicleNumber("31~abcde"), "31");
  assert.equal(vehicleNumber("20261230_101E_31"), "31");
  assert.equal(vehicleNumber("6142"), "6142");
  assert.equal(fleetNumber(trains[0]), "31");
  assert.equal(fleetNumber(trains[1]), "31");
  const rows = searchBuses(trains, "31", table);
  assert.deepEqual(rows.map((r) => r.vehicleId).sort(), ["20261230_101E_31", "31~abcde"], "both forms are found by their number, with the raw id kept");
  assert.ok(rows.every((r) => r.number === "31" && r.kind === "Train" && r.rank === 0));
  assert.deepEqual(searchBuses(trains, "4", table), [], "one digit is a route search only");
  assert.deepEqual(searchBuses(trains, "44", table).map((r) => r.vehicleId), ["20261230_101E_44"]);
  // Two trains that share a number are two rows, each picked by its own id.
  const shared = [bus("31~abcde", "A"), bus("31~zyxwv", "A")];
  const sharedRows = searchBuses(shared, "31", table);
  assert.equal(sharedRows.length, 2);
  assert.deepEqual(sharedRows.map((r) => r.vehicleId).sort(), ["31~abcde", "31~zyxwv"]);
  // The same vehicle listed twice is one row.
  assert.equal(searchBuses([...shared, shared[0]], "31", table).length, 2);
  // A bus id and a GUID are as they were.
  assert.equal(searchBuses([bus(6142, "15")], "61", table)[0].vehicleId, "6142");
  assert.equal(fleetNumber(fleet.find((v) => v.id.startsWith("aaaaaaaa"))), "");
  assert.deepEqual(searchBuses([bus("aaaaaaaa-1111-2222-3333-444444444444", "20")], "aa", table), []);
  // A row's raw id still resolves to its vehicle the way the page picks it (find-ui.mjs, pickBus).
  const picked = trains.find((v) => String(v.id) === rows.find((r) => r.vehicleId === "31~abcde").vehicleId);
  assert.equal(picked.id, "31~abcde");
  // And the box shows the number, not the id.
  assert.match(resultsHtml({ rows: [rows[0]], noMatch: false }), /Train 31/);
});

test("a number that is both a route and a fleet prefix lists both kinds, told apart, and keeps room for buses", () => {
  const result = out("15");
  const kinds = result.rows.map((r) => r.type);
  assert.ok(kinds.includes("route") && kinds.includes("bus"));
  assert.ok(result.rows.length <= MAX_ROWS);
  assert.deepEqual(kinds, [...kinds].sort((a, b) => (a === b ? 0 : a === "route" ? -1 : 1)), "routes first, then buses");
  // Many routes and many buses match: routes give way, so there are still two bus rows.
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `10${i}`, shortName: `10${i}`, longName: `Route ${i}`, mode: "bus", kind: "", of: null }));
  const crowded = findResults({ query: "10", names: routeNamesFrom(many), vehicles: [bus(1000, "100"), bus(1001, "100"), bus(1002, "100")] });
  assert.equal(crowded.rows.length, MAX_ROWS);
  assert.equal(crowded.rows.filter((r) => r.type === "bus").length, 2);
  assert.equal(crowded.rows.filter((r) => r.type === "route").length, 4);
  // Few routes: the buses use the room.
  const roomy = findResults({ query: "10", names: routeNamesFrom(many.slice(0, 1)), vehicles: [bus(1000, "100"), bus(1001, "100"), bus(1002, "100"), bus(1003, "100"), bus(1004, "100"), bus(1005, "100")] });
  assert.equal(roomy.rows.length, MAX_ROWS);
  assert.equal(roomy.rows.filter((r) => r.type === "bus").length, 5);
});

test("nothing matches: one plain line", () => {
  const result = out("zzzzz");
  assert.equal(result.noMatch, true);
  assert.equal(resultsHtml(result), '<p class="map-find-none">No route, stop or bus matches</p>');
});

test("Enter picks the first row that can be picked", () => {
  assert.equal(firstPickable(out("15").rows).id, "15");
  const rows = out("16L").rows;
  assert.equal(firstPickable(rows), null);
  assert.equal(firstPickable([...rows, ...searchBuses(fleet, "6142", table)]).type, "bus");
});

test("without the relay's table the page's own route list is searched; vehicles' own routes are added", () => {
  const result = findResults({ query: "colfax", names: new Map(), vehicles: [bus(1, "15")] });
  assert.ok(result.rows.some((r) => r.id === "15" && r.count === 1));
  const odd = findResults({ query: "zz9", names: new Map(), vehicles: [bus(1, "ZZ9")] });
  assert.equal(odd.rows[0].id, "ZZ9");
  assert.equal(odd.rows[0].count, 1);
});

test("feed labels are escaped in the results", () => {
  const names = routeNamesFrom([{ id: 'X"<b>', shortName: 'X"<b>', longName: '<img src=x onerror=alert(1)> & "Co"', mode: "bus" }]);
  const html = resultsHtml(findResults({ query: "x", names, vehicles: [bus(1, 'X"<b>')] }), { live: true });
  assert.ok(!html.includes("<img"), html);
  assert.ok(!html.includes("<b>"), html);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;Co&quot;/);
  assert.match(html, /data-route="X&quot;&lt;b&gt;"/);
});

test("'now' is only said while the page is showing live data, the way the status strip decides", () => {
  assert.equal(outWords(8, true), "8 out now");
  assert.equal(outWords(0, true), "none out now");
  assert.equal(outWords(8, false), "8 out");
  assert.equal(outWords(0, false), "none out");
  const live = { ageSeconds: 3, dataAge: 5 };
  assert.equal(dataIsLive(live), true);
  assert.equal(dataIsLive({ ...live, snapshot: true }), false, "a saved snapshot");
  assert.equal(dataIsLive({ ...live, needsReload: true }), false);
  assert.equal(dataIsLive({ ...live, socketDown: true }), false);
  assert.equal(dataIsLive({ ...live, ageSeconds: NaN }), false, "nothing drawn yet since the socket came up");
  assert.equal(dataIsLive({ ...live, dataAge: OLD_DATA_S + 1 }), false, "old vehicle data");
  assert.equal(dataIsLive({ ...live, dataAge: OLD_DATA_S }), true);
  assert.equal(dataIsLive({ ageSeconds: 3, dataAge: NaN }), true);
  // Always the same verdict as the strip: it says "now" only when it is not in an error state and has an age.
  for (const socketDown of [false, true]) for (const dataAge of [NaN, 10, OLD_DATA_S, OLD_DATA_S + 1, 4000]) for (const ageSeconds of [NaN, 2, 40]) {
    const pill = statusPill({ ageSeconds, socketDown, dataAge, shown: 1, total: 1 });
    assert.equal(dataIsLive({ ageSeconds, socketDown, dataAge }), !pill.state && Number.isFinite(ageSeconds), JSON.stringify({ socketDown, dataAge, ageSeconds }));
  }
  assert.match(resultsHtml(out("15"), { live: false }), /\d out</);
  assert.doesNotMatch(resultsHtml(out("15"), { live: false }), /out now/);
});

test("the route's line: one trip per direction and headsign, the biggest groups first, at most four", () => {
  const route = [
    bus(1, "15", { directionName: "West", headsign: "Union Station" }), bus(2, "15", { directionName: "West", headsign: "Union Station" }),
    bus(3, "15", { directionName: "East", headsign: "Aurora" }),
    bus(4, "15", { directionName: "East", headsign: "Airport" }), bus(5, "15", { directionName: "East", headsign: "Airport" }), bus(6, "15", { directionName: "East", headsign: "Airport" }),
    bus(7, "15", { directionName: "West", headsign: "Lakewood" }), bus(8, "15", { directionName: "West", headsign: "Federal" }), bus(9, "15", { directionName: "West", headsign: "Federal" }),
    bus(10, "15", { tripId: "" })
  ];
  const first = tripsToRequest(route);
  assert.equal(first.length, MAX_TRIPS);
  assert.deepEqual(first.map((t) => t.key), ["east|airport", "west|federal", "west|union station", "east|aurora"]);
  assert.equal(new Set(first.map((t) => t.key)).size, 4, "one trip per group");
  // Groups already drawn or asked for are not asked again, and the budget is shared across calls.
  const taken = new Set(first.map((t) => t.key).slice(0, 2));
  assert.deepEqual(tripsToRequest(route, { taken, budget: MAX_TRIPS - taken.size }).map((t) => t.key), ["west|union station", "east|aurora"]);
  assert.deepEqual(tripsToRequest(route, { taken: new Set(first.map((t) => t.key)), budget: 0 }), []);
  assert.deepEqual(tripsToRequest([bus(1, "15", { tripId: "" })]), [], "a bus with no trip cannot stand for one");
  assert.equal(tripGroupKey(bus(1, "15", { directionName: " West ", headsign: "Union Station" })), "west|union station");
});

test("the freshest vehicle of a group stands for its trip, the same one every time", () => {
  const a = bus(1, "15", { timestamp: 100, tripId: "old" });
  const b = bus(2, "15", { timestamp: 200, tripId: "new" });
  assert.equal(tripsToRequest([a, b])[0].tripId, "new");
  assert.equal(tripsToRequest([b, a])[0].tripId, "new");
  const c = bus(3, "15", { timestamp: 200, tripId: "alpha" });
  assert.equal(tripsToRequest([b, c])[0].tripId, "alpha");
  assert.equal(tripsToRequest([c, b])[0].tripId, "alpha");
});
