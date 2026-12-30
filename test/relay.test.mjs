import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import test from "node:test";
import { COL, applyMessage, createRelay, parseFrame, tripStopsFrom, vehicleFromRow } from "../public/relay.mjs";

const row = (id, extra = {}) => [id, extra.route ?? "15", extra.trip ?? `trip-${id}`, null, extra.lon ?? -104.99, extra.lat ?? 39.74, 90, 1000, ("occ" in extra ? extra.occ : 1), "stop-1", null, 4, extra.headsign ?? "Union Station"];
const snapshot = (seq, list, extra = {}) => ({ v: 2, kind: "snapshot", seq, at: 5000, vehicles: { at: 1000, list, ...extra } });
const NOW = () => 1_030_000; // 30 s after the vehicle time (1000 s) the snapshots above carry
const tick = (seq) => ({ v: 2, kind: "tick", seq, at: 6000 });
async function quiet(promise) { const original = console.error; console.error = () => {}; try { return await promise; } finally { console.error = original; } }
// A delta row as the relay encodes it: position as micro-degree offsets from the last row, time as an offset from the feed time.
const deltaRow = (old, next) => [next[0], next[1] === old[1] ? null : next[1], next[2] === old[2] ? null : next[2], next[3],
  Math.round((next[4] - old[4]) * 1e5), Math.round((next[5] - old[5]) * 1e5), next[6], next[7] - 1010, next[8], next[9] === old[9] ? null : next[9], next[10], next[11]];

test("a snapshot becomes the state; a tick leaves it alone", () => {
  const state = applyMessage(null, snapshot(7, [row("a"), row("b")], { uncertain: ["b"] }));
  assert.equal(state.seq, 7);
  assert.equal(state.vehicles.list.length, 2);
  assert.deepEqual(state.vehicles.uncertain, ["b"]);
  assert.equal(applyMessage(state, { v: 2, kind: "tick", seq: 7, at: 6000 }), state);
  assert.equal(applyMessage(state, { v: 3, kind: "snapshot", seq: 9 }), state, "an unknown schema is ignored, not drawn");
});

test("an update moves a vehicle by offsets, keeps its headsign, drops the gone, and refreshes seen times", () => {
  const a = row("a");
  const b = row("b");
  const c = row("c");
  const state = applyMessage(null, snapshot(1, [a, b, c]));
  const moved = [...a];
  moved[4] = -104.9881;
  moved[5] = 39.7412;
  moved[7] = 1012;
  const next = applyMessage(state, { v: 2, kind: "update", seq: 2, at: 6000, vehiclesAt: 1010, changed: [deltaRow(a, moved)], seen: [["b", 1011]], gone: ["c"] });
  const byId = new Map(next.vehicles.list.map((r) => [r[0], r]));
  assert.equal(next.seq, 2);
  assert.deepEqual([...byId.keys()].sort(), ["a", "b"]);
  assert.equal(byId.get("a")[COL.lon], -104.9881);
  assert.equal(byId.get("a")[COL.lat], 39.7412);
  assert.equal(byId.get("a")[COL.at], 1012);
  assert.equal(byId.get("a")[COL.headsign], "Union Station", "the headsign rides only on snapshots");
  assert.equal(byId.get("b")[COL.at], 1011);
});

test("a new vehicle in an update arrives with its route and trip", () => {
  const state = applyMessage(null, snapshot(1, [row("a")]));
  const fresh = row("z", { route: "FREE", trip: "t-z" });
  const next = applyMessage(state, { v: 2, kind: "update", seq: 2, at: 6000, vehiclesAt: 1010, changed: [[fresh[0], fresh[1], fresh[2], null, Math.round(fresh[4] * 1e5), Math.round(fresh[5] * 1e5), 90, 1000 - 1010, 1, "s", null, 4]] });
  const z = next.vehicles.list.find((r) => r[0] === "z");
  assert.equal(z[COL.route], "FREE");
  assert.equal(z[COL.trip], "t-z");
  assert.equal(z[COL.lon], fresh[4]);
});

test("an update with no snapshot, or after a gap in seq, cannot be applied (the page reconnects)", () => {
  const update = { v: 2, kind: "update", seq: 5, at: 1, vehiclesAt: 1, changed: [] };
  assert.equal(applyMessage(null, update), null);
  assert.equal(applyMessage(applyMessage(null, snapshot(3, [])), update), null);
});

test("frames: text parses, gzip binary parses, junk is null", async () => {
  const message = snapshot(1, [row("a")]);
  assert.deepEqual(await parseFrame(JSON.stringify(message)), message);
  const bytes = gzipSync(JSON.stringify(message));
  assert.deepEqual(await parseFrame(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), message);
  assert.equal(await parseFrame("not json"), null);
  assert.equal(await parseFrame(new ArrayBuffer(4)), null);
});

test("trip stops are renamed for the card, sorted, and times stay in milliseconds", () => {
  const stops = tripStopsFrom({ type: "trip", tripId: "t", at: 1, stops: [
    { stopId: 2, stopName: "B", stopSequence: 2, status: "Scheduled", predictedArrival: 1_700_000_300_000, predictedDeparture: null, scheduledArrival: 1_700_000_240_000, scheduledDeparture: null, lat: 39.7, lng: -104.9 },
    { stopId: "1", stopName: "A", stopSequence: 1, status: null, predictedArrival: null, predictedDeparture: null, scheduledArrival: 1_700_000_000_000, scheduledDeparture: null, lat: null, lng: null },
    { stopId: "x", stopName: "no sequence", stopSequence: null }
  ] });
  assert.deepEqual(stops.map((s) => s.stopSequence), [1, 2]);
  assert.equal(stops[1].stopId, "2");
  assert.equal(stops[1].predictedArrivalTime, 1_700_000_300_000);
  assert.equal(stops[0].predictedArrivalTime, null);
  assert.equal(stops[0].lat, null);
  assert.deepEqual(tripStopsFrom({ error: "unavailable" }), []);
});

test("a relay row becomes the card's vehicle: fleet number, route, headsign, occupancy words, uncertainty", () => {
  const v = vehicleFromRow(row("1515", { occ: 3 }), { uncertain: new Set(["1515"]) });
  assert.equal(v.id, "1515");
  assert.equal(v.routeId, "15");
  assert.equal(v.tripId, "trip-1515");
  assert.equal(v.timestamp, 1_000_000);
  assert.equal(v.headsign, "Union Station");
  assert.equal(v.occupancyLabel, "Standing room only");
  assert.equal(v.positionUncertain, true);
  assert.equal(vehicleFromRow(row("x", { occ: null })).occupancyLabel, null);
  assert.equal(vehicleFromRow(row("y").slice(0, 12)).headsign, "", "public-feed rows carry no headsign");
});

// A socket that records what is sent and lets the test push frames.
class FakeSocket {
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.handlers = {}; FakeSocket.all.push(this); }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; this.emit("close", {}); }
  open() { this.readyState = 1; this.emit("open", {}); }
  emit(type, event) { for (const fn of this.handlers[type] ?? []) fn(event); }
  push(message) { this.emit("message", { data: JSON.stringify(message) }); }
}
FakeSocket.all = [];
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("relay: frames that arrived before the module loaded are applied in order, then live ones", async () => {
  FakeSocket.all = [];
  const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [JSON.stringify(snapshot(1, [row("a")]))], sink: null };
  early.ws.readyState = 1;
  const states = [];
  const connection = [];
  createRelay({ now: NOW, url: "wss://x/live/stream", early, WebSocketImpl: FakeSocket, onState: (s) => states.push(s.seq), onTrip() {}, onConnection: (up) => connection.push(up) });
  assert.deepEqual(connection, [true]);
  assert.equal(FakeSocket.all.length, 1, "no second socket is opened");
  early.sink(JSON.stringify({ v: 2, kind: "update", seq: 2, at: 1, vehiclesAt: 1000, changed: [], seen: [] }));
  await settle();
  assert.deepEqual(states, [1, 2]);
});

test("relay: the HTTP snapshot fills an empty state and the socket's own snapshot then replaces it", async () => {
  FakeSocket.all = [];
  const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: null, snapSink: null };
  const states = [];
  let http = 0;
  createRelay({ now: NOW, url: "wss://x/live/stream", early, WebSocketImpl: FakeSocket, onState: (s) => states.push([s.seq, s.vehicles.list.length]), onTrip() {}, onHttpSnapshot: () => http++ });
  early.snapSink(JSON.stringify(snapshot(5, [row("a")])));
  await settle();
  assert.deepEqual(states, [[5, 1]]);
  assert.equal(http, 1);
  early.ws.open();
  early.sink(JSON.stringify(snapshot(6, [row("a"), row("b")])));
  await settle();
  assert.deepEqual(states, [[5, 1], [6, 2]]);
});

test("relay: an HTTP snapshot that arrives after the socket's first message is dropped, and one that arrived before the module loaded is used", async () => {
  FakeSocket.all = [];
  const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: null, snapSink: null };
  const states = [];
  createRelay({ now: NOW, url: "wss://x/live/stream", early, WebSocketImpl: FakeSocket, onState: (s) => states.push(s.seq), onTrip() {} });
  early.sink(JSON.stringify(snapshot(9, [row("a")])));
  early.snapSink(JSON.stringify(snapshot(8, [row("a")])));
  await settle();
  assert.deepEqual(states, [9]);

  const early2 = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: JSON.stringify(snapshot(3, [row("z")])), snapSink: null };
  const states2 = [];
  createRelay({ now: NOW, url: "wss://x/live/stream", early: early2, WebSocketImpl: FakeSocket, onState: (s) => states2.push(s.seq), onTrip() {} });
  await settle();
  assert.deepEqual(states2, [3]);
  // Garbage or a non-snapshot over HTTP changes nothing.
  const early3 = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: "not json", snapSink: null };
  const states3 = [];
  createRelay({ now: NOW, url: "wss://x/live/stream", early: early3, WebSocketImpl: FakeSocket, onState: (s) => states3.push(s.seq), onTrip() {} });
  await settle();
  assert.deepEqual(states3, []);
});

test("relay: an HTTP snapshot goes through the same guards: old, unreadable, other schema and late ones are never drawn", async () => {
  const run = async (snap, { socketFirst = false, onState = () => {} } = {}) => {
    FakeSocket.all = [];
    const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: null, snapSink: null };
    const seen = { states: [], http: 0, faults: 0, incompatible: 0, closed: false, alive: 0 };
    const relay = createRelay({ now: NOW, url: "wss://x/live/stream", early, WebSocketImpl: FakeSocket, setTimer() {}, onState: (s) => { seen.states.push(s.seq); onState(s); }, onTrip() {}, onHttpSnapshot: () => seen.http++, onFault: () => seen.faults++, onIncompatible: () => seen.incompatible++, onAlive: () => seen.alive++ });
    if (socketFirst) { early.ws.open(); early.sink(JSON.stringify(snapshot(9, [row("s")]))); await settle(); }
    early.snapSink(typeof snap === "string" ? snap : JSON.stringify(snap));
    await settle();
    seen.closed = early.ws.readyState === 3;
    return { seen, relay };
  };
  const fresh = (age) => ({ ...snapshot(5), vehicles: { at: NOW() / 1000 - age, list: [row("a")] } });
  assert.deepEqual((await run(fresh(60))).seen.states, [5], "a snapshot 60 s old is drawn");
  assert.equal((await run(fresh(60))).seen.alive, 0, "and is not the socket being alive");
  assert.deepEqual((await run(fresh(181))).seen.states, [], "one older than the page's old-data limit is not drawn");
  assert.deepEqual((await run(fresh(-30))).seen.states, [5], "a time in the future counts as now, not as old");
  assert.deepEqual((await run({ ...snapshot(5), vehicles: { list: [row("a")] } })).seen.states, [], "no vehicle time: not known to be fresh, not drawn");
  assert.deepEqual((await run({ ...snapshot(5), vehicles: { at: NOW() / 1000, list: [] } })).seen.states, [], "an empty list is not drawn");
  for (const bad of ["not json", { ...snapshot(5), v: 3 }, { ...snapshot(5), vehicles: { at: NOW() / 1000, list: "x" } }, { ...snapshot(5), at: "x" }, tick(5)]) {
    const { seen } = await run(bad);
    assert.deepEqual([seen.states, seen.faults, seen.incompatible, seen.closed], [[], 0, 0, false], `unusable over HTTP: ignored without touching the socket (${JSON.stringify(bad).slice(0, 40)})`);
  }
  // after the socket's state, a late snapshot is never drawn, even a newer-looking one
  const late = await run(fresh(1), { socketFirst: true });
  assert.deepEqual(late.seen.states, [9]);
  assert.equal(late.seen.http, 0);
  // not even after that socket state was dropped (a fault): the HTTP answer is older than what was shown
  FakeSocket.all = [];
  const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: null, snapSink: null };
  const states = [];
  createRelay({ now: NOW, url: "wss://x/live/stream", early, WebSocketImpl: FakeSocket, setTimer() {}, onState: (s) => states.push(s.seq), onTrip() {} });
  early.ws.open();
  early.sink(JSON.stringify(snapshot(9, [row("s")])));
  early.sink(JSON.stringify({ v: 2, kind: "update", seq: 10, at: 6000, vehiclesAt: 1001, changed: "nope" })); // a bad shape: state dropped (a gap would keep it and ask the relay for a repair)
  await settle();
  early.snapSink(JSON.stringify(fresh(1)));
  await settle();
  assert.deepEqual(states, [9]);
  // a draw that throws is dropped without closing the socket, and the socket's snapshot is then drawn
  const thrown = [];
  const t = await quiet((async () => {
    FakeSocket.all = [];
    const e = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: null, snapSink: null };
    const seq = [];
    createRelay({ now: NOW, url: "wss://x/live/stream", early: e, WebSocketImpl: FakeSocket, setTimer() {}, onState: (s) => { seq.push(s.seq); if (s.seq === 5) throw new Error("boom"); }, onFault: () => thrown.push("fault"), onTrip() {} });
    e.snapSink(JSON.stringify(fresh(1))); await settle();
    const closedAfterHttp = e.ws.readyState === 3;
    e.ws.open(); e.sink(JSON.stringify(snapshot(6, [row("a")]))); await settle();
    return { seq, closedAfterHttp };
  })());
  assert.deepEqual(t.seq, [5, 6]);
  assert.equal(t.closedAfterHttp, false);
  assert.deepEqual(thrown, []);
});

test("relay: a trip request goes out on the open socket and its answer reaches onTrip; tripped replies and errors both arrive", async () => {
  FakeSocket.all = [];
  const trips = [];
  const relay = createRelay({ now: NOW, url: "u", WebSocketImpl: FakeSocket, onState() {}, onTrip: (id, result) => trips.push([id, result]) });
  const socket = FakeSocket.all[0];
  relay.requestTrip("t1");
  assert.deepEqual(socket.sent, [], "nothing is sent before the socket is open");
  socket.open();
  assert.deepEqual(socket.sent, [{ type: "trip", tripId: "t1" }], "a request made while connecting goes out on open");
  socket.push({ type: "trip", tripId: "t1", at: 5, stops: [{ stopId: "1", stopName: "A", stopSequence: 1, predictedArrival: 2_000_000_000_000 }] });
  socket.push({ type: "trip", tripId: "t2", error: "unavailable" });
  await settle();
  assert.equal(trips[0][0], "t1");
  assert.equal(trips[0][1].stops[0].stopName, "A");
  assert.deepEqual(trips[1], ["t2", { error: "unavailable" }]);
});

test("relay: a seq gap asks for a repair on the same socket; only a repair that does not come opens a new one", async () => {
  FakeSocket.all = [];
  const timers = [];
  createRelay({ now: NOW, url: "u", WebSocketImpl: FakeSocket, setTimer: (fn, ms) => timers.push([fn, ms]), onState() {}, onTrip() {} });
  const socket = FakeSocket.all[0];
  socket.open();
  socket.push(snapshot(1, [row("a")]));
  socket.push({ v: 2, kind: "update", seq: 9, at: 1, vehiclesAt: 1, changed: [] });
  await settle();
  assert.equal(socket.readyState, 1, "the socket stays");
  assert.deepEqual(socket.sent, [{ type: "ack", v: 2, seq: 1 }, { type: "sync", v: 2, seq: 1 }]);
  assert.equal(FakeSocket.all.length, 1);
  assert.equal(timers.length, 1, "one timer: the wait for the repair");
  assert.equal(timers[0][1], 5000);
  timers[0][0](); // the relay never answered
  assert.equal(socket.readyState, 3);
  assert.equal(timers.length, 2);
  assert.equal(timers[1][1], 1000);
  timers[1][0]();
  assert.equal(FakeSocket.all.length, 2);
});

test("relay: a wanted trip is asked again after a reconnect; a forgotten one is not", () => {
  FakeSocket.all = [];
  const timers = [];
  const relay = createRelay({ now: NOW, url: "u", WebSocketImpl: FakeSocket, setTimer: (fn) => timers.push(fn), onState() {}, onTrip() {} });
  FakeSocket.all[0].open();
  relay.requestTrip("keep");
  relay.requestTrip("drop");
  relay.forgetTrip("drop");
  FakeSocket.all[0].close();
  timers[0]();
  FakeSocket.all[1].open();
  assert.deepEqual(FakeSocket.all[1].sent, [{ type: "trip", tripId: "keep" }]);
});

test("relay: a trip two owners want is asked again until both have forgotten it", () => {
  FakeSocket.all = [];
  const timers = [];
  const relay = createRelay({ now: NOW, url: "u", WebSocketImpl: FakeSocket, setTimer: (fn) => timers.push(fn), onState() {}, onTrip() {} });
  FakeSocket.all[0].open();
  relay.requestTrip("shared", "card");
  relay.requestTrip("shared", "find");
  relay.requestTrip("cardOnly", "card");
  relay.forgetTrip("shared", "find"); // the search is done; the open card still shows it
  relay.forgetTrip("cardOnly", "card"); // the card closed
  FakeSocket.all[0].close();
  timers[0]();
  FakeSocket.all[1].open();
  assert.deepEqual(FakeSocket.all[1].sent, [{ type: "trip", tripId: "shared" }]);
  relay.forgetTrip("shared", "card");
  FakeSocket.all[1].close();
  timers[1]();
  FakeSocket.all[2].open();
  assert.deepEqual(FakeSocket.all[2].sent, []);
});

test("relay: asking for the same trip again (the card's refresh) does not need a second forget", () => {
  FakeSocket.all = [];
  const timers = [];
  const relay = createRelay({ now: NOW, url: "u", WebSocketImpl: FakeSocket, setTimer: (fn) => timers.push(fn), onState() {}, onTrip() {} });
  FakeSocket.all[0].open();
  relay.requestTrip("t", "card");
  relay.requestTrip("t", "card");
  relay.forgetTrip("t", "card");
  FakeSocket.all[0].close();
  timers[0]();
  FakeSocket.all[1].open();
  assert.deepEqual(FakeSocket.all[1].sent, []);
});

test("relay: close() stays closed until reopen()", () => {
  FakeSocket.all = [];
  const timers = [];
  const relay = createRelay({ now: NOW, url: "u", WebSocketImpl: FakeSocket, setTimer: (fn) => timers.push(fn), onState() {}, onTrip() {} });
  FakeSocket.all[0].open();
  relay.close();
  assert.equal(timers.length, 0, "a page-initiated close does not retry");
  relay.reopen();
  assert.equal(FakeSocket.all.length, 2);
});

// --- The relay's route guess (columns 12-16, only on `?all=1` sockets) ---------------------------
const guess = { source: "gtfs-block", confidence: "medium", tripId: "t9", startsInMin: 3, previousRouteId: "15" };
const noTrip = (id, extra = {}) => [id, null, null, null, -104.99, 39.74, 90, 1000, 1, "", null, 0, "", "Unknown", "101E", "Union Station", guess, ...(extra.tail ?? [])];

test("a no-trip row carries its guess: route, headsign and evidence reach the vehicle; the feed's own route stays empty", () => {
  const v = vehicleFromRow(noTrip("bus-7"));
  assert.equal(v.routeId, "");
  assert.equal(v.tripId, "");
  assert.equal(v.inferredRouteId, "101E");
  assert.equal(v.inferredHeadsign, "Union Station");
  assert.equal(v.inference.source, "gtfs-block");
  assert.equal(v.directionName, "Unknown");
  const plain = vehicleFromRow(row("a"));
  assert.equal(plain.inferredRouteId, "");
  assert.equal(plain.inference, null);
  assert.equal(plain.delayMin, null, "delay is the relay's to send; none yet");
});

test("a changed row on an all socket carries columns 12-22 whole; a row from another socket leaves the old ones", () => {
  const old = noTrip("bus-7");
  const state = applyMessage(null, snapshot(1, [old]));
  const lead = [old[0], null, null, null, 0, 0, 90, 5, 1, null, null, 0];
  // an all-socket delta: the extras follow the twelve offset columns, absolute
  const moved = [...lead, "", "Unknown", "20", "Downtown", guess, null, false, null, null, 120, false];
  let next = applyMessage(state, { v: 2, kind: "update", seq: 2, at: 1, vehiclesAt: 1005, changed: [moved] });
  assert.equal(next.vehicles.list[0][COL.inferredRoute], "20");
  assert.equal(next.vehicles.list[0][COL.delaySec], 120);
  // a plain delta (twelve columns): nothing new, so the last values stand
  next = applyMessage(next, { v: 2, kind: "update", seq: 3, at: 1, vehiclesAt: 1010, changed: [lead] });
  assert.equal(next.vehicles.list[0][COL.inferredRoute], "20");
  assert.equal(next.vehicles.list[0][COL.delaySec], 120);
  // the bus has a real trip now: the relay sends the guess as null
  const regained = [old[0], "15", "trip-1", null, 0, 0, 90, 5, 1, "s", null, 1, "Colfax", "East", null, null, null, "vehicle-position", false, null, null, -30, false];
  next = applyMessage(next, { v: 2, kind: "update", seq: 4, at: 1, vehiclesAt: 1015, changed: [regained] });
  assert.equal(next.vehicles.list[0][COL.inferredRoute], null);
  assert.equal(next.vehicles.list[0][COL.route], "15");
  assert.equal(vehicleFromRow(next.vehicles.list[0]).knownTrip, true);
});

test("the relay's own work reaches the vehicle: garage, FreeRide end, delay in minutes, position fix", () => {
  const full = (extra) => [...row("f1", { route: "FREE" }), "East", null, null, null, null, false, null, "union", null, false, ...[]].slice(0, 23).map((v, i) => (i in extra ? extra[i] : v));
  const v = vehicleFromRow(full({ 18: true, 19: "Platte", 20: "civic", 21: 150, 22: true }));
  assert.equal(v.atGarage, true);
  assert.equal(v.garageName, "Platte");
  assert.equal(v.freeRideTarget, "civic");
  assert.equal(v.delayMin, 3, "150 s is 3 min late (rounded)");
  assert.equal(v.positionUncertain, true);
  assert.equal(vehicleFromRow(full({ 21: -125 })).delayMin, -2);
  assert.equal(vehicleFromRow(full({ 21: null })).delayMin, null, "no delay: none is invented");
  const old = vehicleFromRow(row("f2"));
  assert.equal(old.atGarage, false);
});

test("the route table rides on the snapshot and survives updates", () => {
  const routes = { columns: ["id", "shortName", "longName", "routeType", "mode", "kind", "of"], rows: [["15", "15", "Colfax", 3, "bus", "", null]] };
  const state = applyMessage(null, { ...snapshot(1, [row("a")]), routes });
  assert.deepEqual(state.routes, routes);
  const next = applyMessage(state, { v: 2, kind: "update", seq: 2, at: 1, vehiclesAt: 1000, changed: [] });
  assert.deepEqual(next.routes, routes);
  assert.equal(applyMessage(null, snapshot(1, [])).routes, null);
});
