// The shared examples (shared/fixtures/rules.json): each case is an input and the answer the website's rule gives.
// test/ios-rules.test.mjs runs them against the web modules; ios/RTDLiveMapTests/RulesTests.swift runs the same file
// against the iPhone app's Swift, so a difference between the two fails a test.
//
// Refresh the expected answers after changing a rule on the web:  node scripts/ios-rules.mjs --update
import { readFileSync, writeFileSync } from "node:fs";
import { applyMessage, createRelay, vehicleFromRow } from "../public/relay.mjs";
import { routeNamesFrom, delayBand, delayText, DELAY_COLOURS, DIM_COLOUR } from "../public/display.mjs";
import { findResults } from "../public/find.mjs";
import { decodeStops, searchStops, stopDepartures, stopSubText } from "../public/stops.mjs";
import { createSavedStops } from "../public/saved-stops.mjs";
import { arrivalFor, choosePlaces, decodePlaces, minutesLabel, pickBubbles } from "../public/arrival.mjs";
import { slideBadges, stackOrder } from "../public/badge-slide.mjs";
import { createBoxClock, decodeStationTrips, groupDepartures, minutesText, nextAtStation, stationDepartures } from "../public/departures.mjs";

const here = (path) => new URL("../" + path, import.meta.url);
const read = (path) => JSON.parse(readFileSync(here(path), "utf8"));
const DIR = "shared/fixtures/";

export const rules = () => read(DIR + "rules.json");

/** The station catchments as public/map.js draws them (HUBS is not exported, so its source is read). */
export function hubsFromMap() {
  const source = readFileSync(here("public/map.js"), "utf8");
  const start = source.indexOf("const HUBS = [");
  const end = source.indexOf("\n];", start);
  const list = new Function(`return ${source.slice(start + "const HUBS = ".length, end + 2)}`)();
  return Object.fromEntries(list.map((h) => [h.id, { name: h.name, lat: h.lat, lng: h.lng, minVehicles: h.minVehicles ?? 1, catchment: h.catchment }]));
}

// --- The site's files, as the app downloads them ---------------------------------------------------

function files() {
  return {
    stops: decodeStops(read(DIR + "stops-sample.json")),
    near: decodePlaces(read(DIR + "near-stops-sample.json")),
    station: decodeStationTrips(read(DIR + "station-trips-sample.json"))
  };
}

// A relay `stops` message the way the second socket sends it. Times are given as seconds from now; `ageMs` is how long ago
// the relay's answer was made, `feedAgeS` how old RTD's own feed time in it is.
function messageFrom(spec, nowMs) {
  const at = nowMs - (spec.ageMs ?? 0);
  const message = { kind: "stops", at, feed: at / 1000 - (spec.feedAgeS ?? 8), stops: {} };
  if (spec.problem) message.problem = true;
  for (const [id, entry] of Object.entries(spec.stops ?? {})) {
    message.stops[id] = { times: (entry.times ?? []).map(([trip, offset, route]) => (route === undefined ? [trip, nowMs / 1000 + offset] : [trip, nowMs / 1000 + offset, route])), skipped: entry.skipped ?? [] };
  }
  return message;
}

const place = (stops, id) => stops.byStop.get(id);
const at = (pair) => (pair ? { lat: pair[0], lng: pair[1] } : null);
const round = (n) => Math.round(n);
const depRow = (d) => [d.trip, d.route, d.head, d.gate, d.stop, round(d.seconds), d.live];
const lines = (list, byGate) => groupDepartures(list, { byGate }).map((g) => [g.route, g.head, g.gate, g.deps.map((d) => d.trip)]);

// --- Recovery: a scripted connection -----------------------------------------------------------------

class FakeSocket {
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.handlers = {}; FakeSocket.all.push(this); }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  send(text) { if (this.readyState !== 1) throw new Error("the socket is not open"); this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; this.emit("close", {}); }
  open() { this.readyState = 1; this.emit("open", {}); }
  emit(type, event) { for (const fn of this.handlers[type] ?? []) fn(event); }
  push(message) { this.emit("message", { data: typeof message === "string" ? message : JSON.stringify(message) }); }
}
FakeSocket.all = [];

const settle = () => new Promise((resolve) => setImmediate(resolve));
const NOW_MS = 1_030_000; // 30 s after the vehicle time the snapshots below carry
const row = (id) => [id, "15", `trip-${id}`, null, -104.99, 39.74, 90, 1000, 1, "s", null, 4, "Union Station"];
// A vehicle row in the relay's full width, with the delay (seconds, or null) in its own column.
const fullRow = (delay) => ["d", "15", "trip-d", null, -104.9881, 39.74, 90, 1000, 1, "stop", 2, 8, "East Colfax", "Eastbound", null, null, null, null, false, null, null, delay, false];
const frames = {
  snapshot: ({ seq, old }) => ({ v: 2, kind: "snapshot", seq, at: 5000, vehicles: { at: old ? 100 : 1000, list: [row("a")] } }),
  update: ({ seq, old }) => ({ v: 2, kind: "update", seq, at: 6000, vehiclesAt: old ? 110 : 1010, changed: [], seen: [] }),
  "bad-update": ({ seq }) => ({ v: 2, kind: "update", seq, at: 6000, vehiclesAt: 1, changed: "nope" }),
  tick: ({ seq }) => (seq === null || seq === undefined ? { v: 2, kind: "tick", at: 6000 } : { v: 2, kind: "tick", seq, at: 6000 }),
  junk: () => ({ hello: true }),
  trip: () => ({ type: "trip", tripId: "t", stops: [] })
};

/** Runs a script of steps on one connection; what each step sent, whether it asked for a new connection and how many times it said "alive". */
export async function recovery({ steps }) {
  FakeSocket.all = [];
  const seen = { alive: 0, timers: [], held: false };
  const relay = createRelay({
    now: () => NOW_MS, url: "u", WebSocketImpl: FakeSocket,
    setTimer: (fn, ms) => seen.timers.push({ fn, ms, fired: false }),
    onState() {}, onAlive: () => { seen.alive += 1; }, onFault() {}, onConnection() {}, onHold() {}, onHttpSnapshot() {}, onTrip() {}
  });
  let socket = FakeSocket.all[0];
  socket.open();
  const out = [];
  for (const step of steps) {
    const sentBefore = socket.sent.length, aliveBefore = seen.alive, timersBefore = seen.timers.length;
    if (step.in === "timer") {
      const timer = seen.timers.find((t) => t.ms === 5000 && !t.fired);
      if (timer) { timer.fired = true; timer.fn(); }
    } else if (step.in === "not-json") {
      socket.push("not json");
    } else {
      socket.push(frames[step.in](step));
    }
    await settle();
    const reconnect = seen.timers.slice(timersBefore).some((t) => t.ms === 1000);
    const result = { sent: socket.sent.slice(sentBefore).map((m) => `${m.type} ${m.seq}`), alive: seen.alive - aliveBefore, reconnect };
    if (step.checkHeld) result.held = relay.held;
    out.push(result);
    if (reconnect) { // a new connection, which starts as any new one does
      const timer = seen.timers.slice(timersBefore).find((t) => t.ms === 1000);
      timer.fn();
      socket = FakeSocket.all.at(-1);
      socket.open();
    }
  }
  return out.map((r) => {
    const clean = {};
    if (r.sent.length) clean.sent = r.sent;
    if (r.alive) clean.alive = r.alive;
    if (r.reconnect) clean.reconnect = true;
    if (r.held !== undefined) clean.held = r.held;
    return clean;
  });
}

// --- The sections ------------------------------------------------------------------------------------

function findFleet(input, f) {
  const snapshot = read(DIR + "rules.json").findSnapshot;
  const state = applyMessage(null, snapshot);
  const vehicles = state.vehicles.list.map((r) => vehicleFromRow(r));
  const names = routeNamesFrom(state.routes);
  const stops = searchStops(f.stops, input.query, at(input.near));
  const { rows } = findResults({ query: input.query, names, vehicles, stops, counted: (v) => !v.atGarage });
  return rows.map((r) => (r.type === "route" ? `route:${r.id}${r.pickable ? "" : ":none"}` : r.type === "bus" ? `bus:${r.vehicleId}` : `stop:${r.place.id}`));
}

function choose(input, f) {
  let previous = null;
  return input.steps.map((s) => {
    const result = choosePlaces(f.near.places, { lat: s.pos[0], lng: s.pos[1] }, previous, f.near.routes);
    previous = result;
    return { mode: result.mode, ids: result.ids, places: result.ordered.map((p) => [p.ids[0], round(p.distance), p.own ? [...p.own].sort() : null]) };
  });
}

const sections = {
  stopSearch: (input, f) => searchStops(f.stops, input.query, at(input.near)).map((r) => [r.place.id, r.rank, r.number, stopSubText(r.place, { routes: 6 })]),

  find: findFleet,

  stopDepartures(input, f) {
    const message = messageFrom(input.message, input.nowMs);
    const list = stopDepartures({ stops: f.stops, place: place(f.stops, input.place), message, nowMs: input.nowMs, liveTrips: new Set(input.live ?? []) });
    return list === null ? null : { list: list.map(depRow), lines: lines(list, true) };
  },

  stationDepartures(input, f) {
    const message = messageFrom(input.message, input.nowMs);
    const result = stationDepartures({ directory: f.station, stopIds: input.stopIds, message, nowMs: input.nowMs, liveTrips: new Set(input.live ?? []), inStation: new Set(input.inStation ?? []) });
    return result === null ? null : { list: result.list.map(depRow), unknown: result.unknown, lines: lines(result.list, false) };
  },

  minutesText: (input) => input.seconds.map(minutesText),

  minutesLabel: (input) => input.seconds.map((s) => { const m = minutesLabel(s, "x"); return m && [m.label, m.soon]; }),

  choosePlaces: choose,

  arrivalFor(input, f) {
    const result = choosePlaces(f.near.places, { lat: input.pos[0], lng: input.pos[1] }, null, f.near.routes);
    const message = messageFrom(input.message, input.nowMs);
    return input.trips.map((trip) => {
      const sign = arrivalFor(trip, result.ordered, message, input.nowMs);
      return sign && [sign.label, sign.soon, sign.stopId, round(sign.distance)];
    });
  },

  pickBubbles: (input) => [...pickBubbles(input.candidates, new Set(input.previous ?? []), input.max)].sort(),

  delay: (input) => input.seconds.map((s) => {
    const raw = vehicleFromRow(fullRow(s)).delayMin;
    const minutes = raw === null ? null : raw + 0; // never -0
    return [minutes, delayBand(minutes), delayText(minutes)];
  }),

  delayColours: () => ({
    ontime: [DELAY_COLOURS.ontime.color, DELAY_COLOURS.ontime.textColor],
    late: [DELAY_COLOURS.late.color, DELAY_COLOURS.late.textColor],
    early: [DELAY_COLOURS.early.color, DELAY_COLOURS.early.textColor],
    unknown: [DIM_COLOUR.color, DIM_COLOUR.textColor]
  }),

  atStation(input) {
    const polygon = hubsFromMap()[input.hub].catchment;
    let at = false;
    return input.steps.map((s) => {
      at = nextAtStation(at, s.pos ? { lat: s.pos[0], lng: s.pos[1] } : null, s.accuracy ?? null, polygon);
      return at;
    });
  },

  boxClock(input) {
    const clock = createBoxClock();
    return input.ops.map((op) => {
      if (op.op === "update") clock.update("union", { inView: op.inView, auto: op.auto }, op.now);
      else if (op.op === "touch") clock.touch("union", op.now);
      else if (op.op === "open") clock.open("union", op.now);
      else if (op.op === "fold") clock.fold("union");
      return [clock.isMinimized("union"), clock.isManual("union"), clock.nextDue(op.now)];
    });
  },

  saved(input, f) {
    const storage = { text: input.initial ?? null, getItem() { return this.text; }, setItem(_, v) { this.text = v; }, removeItem() { this.text = null; } };
    const saved = createSavedStops(storage);
    return input.ops.map((op) => {
      if (op.toggle) saved.toggle(place(f.stops, op.toggle));
      if (op.remove) saved.remove(op.remove);
      return { list: saved.list().map((s) => [s.id, s.name, s.sub]), stored: storage.text === null ? null : JSON.parse(storage.text) };
    });
  },

  // public/badge-slide.mjs: minutes signs sliding apart. Each step is one run; the pairs' axes carry from one step to the next.
  badgeSlide(input) {
    let axes = new Map();
    return input.steps.map((step) => {
      const result = slideBadges(step.items, { cap: step.cap, axes });
      axes = result.axes;
      return [...result.offsets].map(([key, o]) => [key, o.dx, o.dy]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    });
  },

  // The drawing order of the same badges once they have slid: [key, place], place 0 on top.
  stackOrder(input) {
    const { offsets } = slideBadges(input.items);
    return [...stackOrder(input.items, offsets)].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  },

  recovery
};

/** What the web gives for one case. */
export async function runWeb(section, input) {
  if (!sections[section]) throw new Error(`no section ${section}`);
  return sections[section](input, files());
}

// --- node scripts/ios-rules.mjs --update ---------------------------------------------------------------

if (process.argv[1] === new URL(import.meta.url).pathname && process.argv.includes("--update")) {
  const file = rules();
  file.hubs = hubsFromMap();
  for (const [section, cases] of Object.entries(file.sections)) {
    for (const c of cases) c.expect = await runWeb(section, c.input);
  }
  writeFileSync(here(DIR + "rules.json"), format(file));
  console.log("expected answers rewritten from the web modules");
}

// One case to a line, so a change to one answer shows as one changed line.
function format(file) {
  const { sections, ...rest } = file;
  const parts = Object.entries(rest).map(([key, value]) => ` ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  const body = Object.entries(sections).map(([name, cases]) => `  ${JSON.stringify(name)}: [\n${cases.map((c) => "   " + JSON.stringify(c)).join(",\n")}\n  ]`);
  return `{\n${parts.join(",\n")},\n "sections": {\n${body.join(",\n")}\n }\n}\n`;
}
