// The page's side of the RTD system map's Live relay (a Durable Object that
// polls RTD every 10 s for the whole network and pushes over one WebSocket).
// The relay is the source of truth for network state; this file only decodes
// what it sends. Pure protocol handling lives here, free of the DOM, so Node's
// tests can run it; the socket itself is the only browser API used, and it is
// injected. Contract: https://github.com/datapolitical/rtd-system-map (DESIGN.md, "Live data").
//
// Messages the relay sends (schema 2):
//   {kind:"snapshot", seq, at, vehicles:{at, list, uncertain?}, ...}  every vehicle
//   {kind:"update",   seq, at, vehiclesAt, changed, seen?, gone?}      only what changed
//   {kind:"tick",     seq, at}                                         nothing changed
//   {type:"trip", tripId, stops:[...], at} | {type:"trip", tripId, error}   answer to a trip request
// A binary frame is a gzipped text frame (we ask for them with ?gz=1).
//
// Messages the page sends (optional; a relay that predates them ignores them, see DESIGN.md "Live data"):
//   {type:"ack",  v:2, seq}   after a state from this socket was applied and drawn (or held): it is the page's last revision
//   {type:"sync", v:2, seq}   a repair on this socket: seq is the last revision applied, or null for "send a whole snapshot"
//   {type:"trip", tripId}     a trip's stops
// Once a socket has acked, the relay holds each change back until the one before it is acked. A sync is answered with a
// snapshot on the same socket (or a tick, when seq is what the relay holds).
import { dataAgeSeconds, OLD_DATA_S } from "./live-status.mjs";
import { riderRoute } from "./departures.mjs";

// One vehicle row: [id, route, trip, direction, lon, lat, bearing, at (s),
// occupancy (GTFS-RT number), stop, status, stop_sequence, headsign,
// directionName, inferredRouteId, inferredHeadsign, evidence, tripSource, atGarage,
// garageName, freeRideTarget, delaySec, positionUncertain].
// 0-11 are the base row; the rest are added on `?all=1` sockets, which this page opens
// (rtd-system-map PR #1031, DESIGN.md "Live data: the relay is the source of truth"):
//   12 headsign, 13 GraphQL's direction name, 14-16 the route guess for a bus with no trip,
//   17 tripSource (set when a bus's trip was found in RTD's feeds, so the row's route and trip are known),
//   18-19 at a garage / which yard, 20 FreeRide end, 21 seconds late (negative early), 22 position has no fix time.
export const COL = { id: 0, route: 1, trip: 2, direction: 3, lon: 4, lat: 5, bearing: 6, at: 7, occupancy: 8, stop: 9, status: 10, seq: 11, headsign: 12, directionName: 13, inferredRoute: 14, inferredHeadsign: 15, evidence: 16, tripSource: 17, atGarage: 18, garageName: 19, freeRideTarget: 20, delaySec: 21, positionUncertain: 22 };

// GTFS-RT OccupancyStatus order, with the wording riders see.
export const OCCUPANCY_LABELS = [
  "Few riders", "Many seats available", "Few seats available", "Standing room only",
  "Very crowded", "Full", "Not accepting riders", null, "Not boardable"
];

const SCHEMA = 2;

function decodeDeltaRow(enc, old, feedAt) {
  const row = [
    enc[0], enc[1] ?? old?.[1] ?? null, enc[2] ?? old?.[2] ?? null, enc[3],
    Math.round((old?.[4] ?? 0) * 1e5 + enc[4]) / 1e5, Math.round((old?.[5] ?? 0) * 1e5 + enc[5]) / 1e5,
    enc[6], feedAt + enc[7], enc[8], enc[9] ?? old?.[9] ?? "", enc[10], enc[11]
  ];
  // A changed row on an `all` socket carries columns 12-22 whole (absolute, not offsets); a
  // row from any other socket has none, and the old ones stand.
  for (let i = COL.headsign; i <= COL.positionUncertain; i++) row[i] = enc.length > COL.headsign ? enc[i] ?? null : old?.[i] ?? null;
  return row;
}

/**
 * Fold one relay message into the page's state `{ seq, at, vehicles:{at,list,uncertain} }`.
 * Returns the new state, the same state for a tick or an unknown kind, or
 * null when the message cannot be applied (an update with no snapshot yet, or
 * a gap in `seq`): the caller asks the relay for a repair (createRelay) or, with
 * no snapshot yet, reconnects; a snapshot resyncs it either way.
 */
export function applyMessage(current, m) {
  if (!m || m.v !== SCHEMA) return current;
  if (m.kind === "snapshot") {
    // `routes` is the relay's route table (names, mode, aliases), sent with the first snapshot.
    return { seq: m.seq, at: m.at, routes: m.routes ?? current?.routes ?? null, vehicles: { at: m.vehicles?.at ?? 0, list: m.vehicles?.list ?? [], uncertain: m.vehicles?.uncertain ?? [] } };
  }
  if (m.kind !== "update") return current; // a tick only says the relay is alive
  if (!current || m.seq !== current.seq + 1) return null;
  const byId = new Map(current.vehicles.list.map((r) => [r[COL.id], r]));
  for (const id of m.gone ?? []) byId.delete(id);
  for (const enc of m.changed ?? []) byId.set(enc[0], decodeDeltaRow(enc, byId.get(enc[0]), m.vehiclesAt));
  for (const [id, at] of m.seen ?? []) {
    const r = byId.get(id);
    if (r) byId.set(id, r.map((v, i) => (i === COL.at ? at : v)));
  }
  return { seq: m.seq, at: m.at, routes: current.routes ?? null, vehicles: { at: m.vehiclesAt, list: [...byId.values()], uncertain: current.vehicles.uncertain } };
}

/** A relay row the page can draw: an array with a finite longitude and latitude. One bad row must not blank the rest. */
export function hasPosition(row) {
  return Array.isArray(row) && Number.isFinite(row[COL.lat]) && Number.isFinite(row[COL.lon]);
}

const rowsOk = (xs) => Array.isArray(xs) && xs.every(Array.isArray);

/**
 * What a parsed message is, for the connection: "trip" (an answer to a trip request), "state"
 * (snapshot or update), "tick", "incompatible" (another schema version: the page needs a reload),
 * "malformed" (the supported schema with a shape this page cannot read: treated like a failed frame,
 * a reconnect with back-off) or "ignore" (not a message, or a kind this page does not know). Only
 * "trip", "state" and "tick" count as the relay being alive.
 */
export function classifyMessage(m) {
  if (!m || typeof m !== "object") return "ignore";
  if (m.type === "trip") return "trip";
  if (m.v === undefined) return "ignore";
  if (m.v !== SCHEMA) return "incompatible";
  if (!Number.isFinite(m.at)) return "malformed";
  if (m.kind === "tick") return "tick";
  if (m.kind === "snapshot") return m.vehicles != null && (typeof m.vehicles !== "object" || !rowsOk(m.vehicles.list ?? [])) ? "malformed" : "state";
  if (m.kind === "update") return !rowsOk(m.changed ?? []) || !rowsOk(m.seen ?? []) || (m.gone != null && !Array.isArray(m.gone)) ? "malformed" : "state";
  return "ignore";
}

/** A frame (text, or gzipped bytes) as a parsed message; null when it is not one. */
export async function parseFrame(data, { Decompress = globalThis.DecompressionStream } = {}) {
  try {
    if (typeof data === "string") return JSON.parse(data);
    if (!Decompress) return null;
    const stream = new Blob([data]).stream().pipeThrough(new Decompress("gzip"));
    return JSON.parse(await new Response(stream).text());
  } catch {
    return null;
  }
}

const ms = (value) => {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(n)) return null;
  return n < 1e11 ? n * 1000 : n; // seconds -> milliseconds, should the relay ever send them
};

/**
 * A trip reply's stops, in the names the card uses. Times are epoch ms (or
 * null); stops with no sequence are dropped because the card keys on it.
 */
export function tripStopsFrom(message) {
  return (Array.isArray(message?.stops) ? message.stops : [])
    .filter((s) => s && Number.isFinite(s.stopSequence))
    .map((s) => ({
      stopId: s.stopId == null ? "" : String(s.stopId),
      stopName: s.stopName ?? "",
      stopSequence: s.stopSequence,
      status: s.status ?? null,
      predictedArrivalTime: ms(s.predictedArrival),
      predictedDepartureTime: ms(s.predictedDeparture),
      scheduledArrivalTime: ms(s.scheduledArrival),
      scheduledDepartureTime: ms(s.scheduledDeparture),
      lat: Number.isFinite(s.lat) ? s.lat : null,
      lng: Number.isFinite(s.lng) ? s.lng : null
    }))
    .sort((a, b) => a.stopSequence - b.stopSequence);
}

// A train's number, from either form of its id: "31~0k3ax" (trains that share a number), or the public feed's
// "20261230_101E_31". A bus's id is its fleet number already.
const vehicleNumber = (id) => id.split("~")[0].replace(/^\d{8}_.*_/, "");

/**
 * A relay row as the page's vehicle object (what the card and markers read). In a cycle the relay serves from RTD's public
 * feed a rail line comes by RTD's internal id (101E); it is read as the letter here, so everything after sees one name.
 */
export function vehicleFromRow(row, { uncertain = null } = {}) {
  const id = String(row[COL.id]);
  return {
    id,
    label: vehicleNumber(id),
    routeId: riderRoute(row[COL.route]),
    tripId: row[COL.trip] || "",
    directionId: row[COL.direction] ?? null, // GTFS's 0 or 1: only the public feed gives it, in place of directionName
    lat: row[COL.lat],
    lng: row[COL.lon],
    bearing: row[COL.bearing],
    timestamp: row[COL.at] * 1000,
    occupancyStatus: null,
    occupancyLabel: Number.isInteger(row[COL.occupancy]) ? OCCUPANCY_LABELS[row[COL.occupancy]] ?? null : null,
    stopRef: row[COL.stop] || "",
    headsign: row[COL.headsign] || "",
    positionUncertain: Boolean(row[COL.positionUncertain]) || (uncertain ? uncertain.has(id) : false),
    directionName: row[COL.directionName] || "",
    inferredRouteId: row[COL.inferredRoute] ? String(row[COL.inferredRoute]) : "",
    inferredHeadsign: row[COL.inferredHeadsign] || "",
    inference: row[COL.evidence] && typeof row[COL.evidence] === "object" ? row[COL.evidence] : null,
    // The relay works these out itself (rtd-system-map PR #1031); the page only shows them.
    knownTrip: Boolean(row[COL.tripSource]),
    atGarage: Boolean(row[COL.atGarage]),
    garageName: row[COL.garageName] || "",
    freeRideTarget: row[COL.freeRideTarget] || "",
    delayMin: Number.isFinite(row[COL.delaySec]) ? Math.round(row[COL.delaySec] / 60) : null
  };
}

const TRIP_MEMORY_MAX = 3000; // several hours of trips

/**
 * What the relay has said about each trip, kept for the cycles when it can say less. When RTD's app feed fails the relay
 * serves a whole cycle, or half an hour of them, from RTD's public feed, which gives no direction name and no headsign: the
 * pointers would vanish from every badge and come back with the app feed. A trip's direction, headsign and route name do
 * not change while it runs, so the ones the relay gave before still hold.
 *
 * Returns a function that completes a state's vehicles in place. A vehicle with a direction name is remembered and never
 * altered. One without gets its own trip's; a trip not seen before gets the direction name of another trip with the same
 * route and GTFS direction, or none when there is no such trip. Nothing is worked out from the position or the bearing.
 */
export function createTripMemory({ max = TRIP_MEMORY_MAX } = {}) {
  const trips = new Map(); // trip id -> { routeId, directionName, headsign }, the longest unseen first
  const directions = new Map(); // "route|GTFS direction" -> direction name
  return (vehicles) => {
    const bare = [];
    for (const v of vehicles) {
      if (!v.routeId || !v.tripId || v.directionName === "Unknown") continue;
      if (!v.directionName) { bare.push(v); continue; }
      trips.delete(v.tripId);
      trips.set(v.tripId, { routeId: v.routeId, directionName: v.directionName, headsign: v.headsign });
    }
    while (trips.size > max) trips.delete(trips.keys().next().value);
    for (const v of bare) {
      const known = trips.get(v.tripId);
      if (!known) continue;
      v.routeId = known.routeId;
      v.directionName = known.directionName;
      v.headsign ||= known.headsign;
      if (v.directionId !== null) directions.set(`${v.routeId}|${v.directionId}`, v.directionName);
    }
    for (const v of bare) v.directionName ||= directions.get(`${v.routeId}|${v.directionId}`) ?? "";
    return vehicles;
  };
}

const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30_000;
const SYNC_WAIT_MS = 5000; // a repair asked for on the socket that has not come by now is given up on: a new socket

/**
 * The live connection. Adopts `early` (a socket the page opened from an inline
 * script before this module loaded, with the frames it had already got) or
 * opens its own. Reconnects with back-off on a close; the relay sends a snapshot
 * on every connect, so nothing else is needed to resync.
 *
 * Each state from the socket that was applied and drawn (or held) is confirmed to the relay with an ack. When the
 * page misses an update (a gap in `seq`, or a tick with another number than the page's state) or cannot apply or
 * draw one, it asks on the same socket for a repair (a sync) and keeps the vehicles on screen meanwhile. The repair
 * is a snapshot; one that is not applied within SYNC_WAIT_MS (a relay that ignores syncs, a lost reply, a repair
 * that fails too) is given up on and the socket is replaced, as a gap always did before. One repair is asked at a
 * time, and a second need straight after a repair (nothing normal applied in between) replaces the socket too, so
 * the page never loops on repairs.
 *
 *   onState(state)           each new state (vehicles list)
 *   onTrip(tripId, result)   result: { stops, at } or { error }
 *   onConnection(up)         true on open, false on close
 *   onAlive()                a valid message this page understands arrived (a tick counts: the relay is alive);
 *                            not called for junk, unknown kinds or another schema version. Not called either for a
 *                            message the page could not apply, an update it ignores while a repair is awaited, or a
 *                            tick whose number shows the page missed an update: those say nothing about its positions.
 *                            Sending an ack or a sync never calls it.
 *   onFault()                a state message could not be applied or drawn (or had a bad shape): the state is
 *                            dropped, so the bar must not say the data is fresh. The socket is asked for a fresh
 *                            snapshot, or closed (the normal reconnect fetches one) when it cannot be asked or the
 *                            ask is not answered. A missed update alone does not call this: the vehicles on screen
 *                            are intact, only old, and the bar goes on counting their age.
 *   onIncompatible()         the relay speaks a schema this page cannot read: the socket is closed and
 *                            stays closed (reconnecting would only get the same answer); the page needs a reload
 *   onHold(held, state)      true: a new socket's first snapshot has vehicle data older than the page's "old data" limit (the
 *                            relay was idle and sent what it had stored). It is kept as the state, so the updates that follow
 *                            apply to it, but not drawn; false: it was drawn (current data arrived) or dropped with its socket.
 *                            Messages while held still count as the relay being alive.
 *   onHttpSnapshot()         the state just drawn came from `early.snap` (the same snapshot fetched over HTTP while the
 *                            socket was still connecting), before the socket delivered anything. It is called after the
 *                            state was drawn, and only for a snapshot the page could read and whose vehicle data is
 *                            not old (see offerSnapshot).
 */
export function createRelay({ url, early = null, WebSocketImpl = globalThis.WebSocket, onState, onTrip, onConnection = () => {}, onAlive = () => {}, onFault = () => {}, onIncompatible = () => {}, onHold = () => {}, onHttpSnapshot = () => {}, setTimer = setTimeout, parse = parseFrame, now = () => Date.now() }) {
  let socket = null;
  let state = null;
  let closedByPage = false;
  let retryMs = RECONNECT_MIN_MS;
  let retryTimer = null;
  let chain = Promise.resolve(); // frames are decoded asynchronously (gunzip); keep them in order
  let generation = 0;
  let incompatible = false;
  let socketStateSeen = false; // a state from the socket was applied: an HTTP snapshot can no longer be newer
  let held = false; // the socket's first snapshot is old: kept as the state, not drawn until current vehicle data arrives
  let socketBase = false; // this socket delivered a snapshot that was applied and drawn (or held): the relay knows what the page holds
  let repair = null; // a sync is out on this socket and its answer awaited: { token, timer }
  let repaired = false; // the last thing applied on this socket answered a sync; nothing ordinary has been applied since
  let startedAt = Date.now(); // when the current socket was started
  const wantedTrips = new Map(); // tripId -> the owners that still want it (the open card, the search's route lines)

  function setHeld(value) {
    const changed = held !== value;
    held = value;
    if (changed || value) onHold(value, value ? state : null); // while held it is told again as each old state arrives
  }
  const vehicleDataIsOld = (s) => dataAgeSeconds(s.vehicles?.at, now()) > OLD_DATA_S; // an unknown age is not old: it is drawn as before

  // Queue work behind the frames already queued. A failure costs only that task: it is reported and
  // the chain carries on (one rejected promise must not skip every later frame).
  function enqueue(task) {
    chain = chain.then(task).catch((error) => { console.error("relay: a frame was skipped", error); });
  }

  // The last resort, when a message cannot be applied or drawn and a repair on the same socket is not possible or did not
  // come (see requestSync): drop the state, drop the socket and reconnect (with back-off) for a fresh snapshot. Nothing about
  // it counts as alive. The reconnect is scheduled here, not on the socket's
  // "close" event: the relay does not answer a close frame without a status code, so that event can take the
  // browser's whole closing timeout. A new generation also means frames still queued from this socket (the stored
  // snapshot that trails an update the relay sent first) are ignored, not drawn.
  function fault(error) {
    if (error) console.error("relay: a state message failed, reconnecting", error);
    state = null;
    setHeld(false);
    clearRepair();
    onFault();
    generation++;
    try { socket?.close(); } catch { /* already closed */ }
    onConnection(false);
    clearTimeout(retryTimer);
    if (!closedByPage) { retryTimer = setTimer(connect, retryMs); retryMs = Math.min(retryMs * 2, RECONNECT_MAX_MS); }
  }

  // Write to the current socket if it is open. A closing or closed socket, or one whose send throws, is not an error here:
  // its close is handled where it is seen. Returns whether the text went out.
  function trySend(message) {
    try {
      if (socket?.readyState !== 1) return false;
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  // Confirm a state of the current socket that was applied and drawn (or held). The relay opts a socket in on its first
  // ack and from then on holds each change back until the one before it is acked, so every applied change is confirmed.
  function confirm(mine, seq) {
    if (mine !== generation || !Number.isSafeInteger(seq) || seq < 0) return;
    trySend({ type: "ack", v: SCHEMA, seq });
  }

  function clearRepair() {
    if (repair) clearTimeout(repair.timer);
    repair = null;
  }

  // Ask the relay, on this socket, for a repair: `seq` is the last revision applied, null for "a whole snapshot, whatever
  // you think I hold". The vehicles on screen stay. Asked once: while the answer is awaited this is a no-op that says
  // yes. False when it cannot be asked (the socket is not open, or a repair was only just made and nothing ordinary has
  // been applied since), and the caller replaces the socket. The answer is a snapshot, or a tick with the page's own
  // number; if neither is applied within SYNC_WAIT_MS the socket is replaced, which also covers a relay that ignores syncs.
  function requestSync(seq) {
    if (repair) return true;
    if (repaired || !trySend({ type: "sync", v: SCHEMA, seq })) return false;
    const mine = generation;
    const token = {};
    repair = { token, timer: null };
    repair.timer = setTimer(() => {
      if (repair?.token !== token || mine !== generation) return; // answered, or the socket was replaced or closed meanwhile
      console.error("relay: no repair came on the socket, replacing it");
      fault(null);
    }, SYNC_WAIT_MS);
    startedAt = Date.now(); // the repair has its own window: the page's dead-socket watchdog must not cut in on it
    return true;
  }

  // An update that does not follow the page's state: one was missed. When this socket delivered a snapshot, keep what is on
  // screen and ask for a repair here; otherwise there is nothing on the relay's side to repair from, and the socket is replaced.
  function gap() {
    if (socketBase && state !== null && requestSync(Number.isSafeInteger(state.seq) ? state.seq : null)) return;
    fault(null);
  }

  // A state message that cannot be applied or drawn, or has a shape this page cannot read. What it left behind (a state
  // half applied, a picture half drawn) must not be the base of the next update, so the state is dropped; the vehicles
  // already drawn stay, and the socket is asked for a whole snapshot (sync with no number). Not alive meanwhile: onFault
  // clears the bar's age. Where nothing can be asked, or the answer is what failed, the socket is replaced.
  function failed(error, message) {
    if (repair && message?.kind !== "snapshot") return; // updates wait for the repair
    if (!socketBase || repair || held) { fault(error); return; } // no baseline on this socket, the repair itself failed, or nothing is drawn to keep
    console.error("relay: a state message failed, asking for a fresh snapshot", error);
    state = null;
    onFault();
    if (!requestSync(null)) fault(null);
  }

  // A tick carries the relay's `seq` (`tick` in the relay's public/js/realtime.js). The same number as the page's state
  // means nothing was missed; another means an update was, and the page asks for a repair. A tick that cannot be compared
  // (no number, or the page has no state from this socket) is only a live relay, as before.
  function handleTick(message) {
    if (!(socketBase && state !== null && Number.isSafeInteger(state.seq) && Number.isSafeInteger(message.seq))) {
      if (!repair) onAlive();
      return;
    }
    if (message.seq === state.seq) {
      repaired = repair !== null; // the answer to a sync can be this tick; either way the page may ask again only after a normal update
      clearRepair();
      onAlive();
      return;
    }
    if (repair) return; // the repair is on its way
    if (!requestSync(state.seq)) fault(null);
  }

  function handleFrame(data, mine) {
    enqueue(async () => {
      const message = await parse(data);
      if (mine !== generation || !message) return;
      const kind = classifyMessage(message);
      if (kind === "incompatible") {
        incompatible = true;
        closedByPage = true;
        state = null;
        setHeld(false);
        clearRepair();
        clearTimeout(retryTimer);
        try { socket?.close(); } catch { /* already closed */ }
        onIncompatible();
        return;
      }
      if (kind === "malformed") { failed(new Error("a message of the supported schema had a shape this page cannot read"), message); return; }
      if (kind === "ignore") return;
      if (kind === "trip") { // a failing onTrip costs only this reply (enqueue reports it)
        onTrip(message.tripId, message.error ? { error: message.error } : { stops: tripStopsFrom(message), at: message.at ?? Date.now() });
        return;
      }
      if (kind === "tick") { handleTick(message); return; }
      if (repair && message.kind !== "snapshot") return; // a repair is awaited: no update is applied or asked about until it comes
      let answered = false;
      try {
        const next = applyMessage(state, message);
        if (next === null) { gap(); return; }
        if (next !== state) {
          const first = state === null && !socketBase; // after a failure the state is null but the socket has had its first snapshot
          answered = repair !== null;
          state = next;
          socketStateSeen = true;
          // A new socket's first snapshot is the relay's stored state: hours old when nobody was watching. Do not draw
          // it; keep it, so the update the relay's next poll sends applies to it, and draw once the data is current.
          if ((first && message.kind === "snapshot" || held) && vehicleDataIsOld(state)) setHeld(true);
          else { setHeld(false); onState(state); }
        }
      } catch (error) {
        failed(error, message);
        return;
      }
      // Applied, and drawn or deliberately held. Only a snapshot makes this socket's state a baseline the relay knows.
      if (message.kind === "snapshot") socketBase = true;
      clearRepair();
      repaired = answered;
      if (socketBase) confirm(mine, state.seq);
      retryMs = RECONNECT_MIN_MS; // a state was applied and drawn: the connection works
      onAlive();
    });
  }

  function attach(ws) {
    const mine = ++generation;
    socket = ws;
    clearRepair();
    socketBase = false;
    repaired = false;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("close", () => {
      if (mine !== generation) return;
      clearRepair();
      onConnection(false);
      if (!closedByPage) { retryTimer = setTimer(connect, retryMs); retryMs = Math.min(retryMs * 2, RECONNECT_MAX_MS); }
    });
    ws.addEventListener("open", () => { if (mine !== generation) return; onConnection(true); for (const id of wantedTrips.keys()) send(id); });
    return mine;
  }

  function connect() {
    clearTimeout(retryTimer);
    state = null;
    setHeld(false);
    closedByPage = false;
    startedAt = Date.now();
    const ws = new WebSocketImpl(url);
    const mine = attach(ws);
    ws.addEventListener("message", (event) => handleFrame(event.data, mine));
  }

  function adopt(e) {
    state = null;
    setHeld(false);
    startedAt = Date.now();
    const mine = attach(e.ws);
    const frames = e.buf.splice(0);
    e.sink = (data) => handleFrame(data, mine);
    for (const data of frames) handleFrame(data, mine);
    if (e.ws.readyState === 1) onConnection(true);
  }

  // The relay's snapshot fetched over HTTP (the page's early script) can arrive before the socket's first
  // message or after it, and goes through the same guards as a socket frame, then more:
  //  - only a snapshot this page can read (junk, another schema and bad shapes are ignored here; the socket decides what to do);
  //  - only while nothing from the socket has been applied: once any socket state was applied (even if it was dropped
  //    since), the HTTP answer is older than what the page has shown, so it is never drawn over it; the socket's own
  //    first snapshot always replaces it;
  //  - only while its vehicle data is no older than the page's "old data" limit, by its own time (`vehicles.at`, the
  //    relay's measurement time): an old one is not drawn, so it can never read as live;
  //  - a failure to draw it costs only itself: it is dropped, the socket is left alone.
  // It does not count as the socket being alive (onAlive is for socket messages).
  function offerSnapshot(data) {
    enqueue(async () => {
      if (state !== null || socketStateSeen) return;
      const message = await parse(data);
      if (state !== null || socketStateSeen || !message || message.kind !== "snapshot" || classifyMessage(message) !== "state") return;
      if (!(dataAgeSeconds(message.vehicles?.at, now()) <= OLD_DATA_S) || !message.vehicles.list?.length) return; // not known, or old
      let next = null;
      try { next = applyMessage(null, message); } catch { return; }
      if (next === null) return;
      state = next;
      try { onState(state); } catch (error) { console.error("relay: the HTTP snapshot could not be drawn", error); state = null; return; }
      onHttpSnapshot();
    });
  }

  function send(tripId) {
    trySend({ type: "trip", tripId });
  }

  if (early?.ws && early.ws.readyState <= 1) adopt(early);
  else connect();
  if (early) {
    if (early.snap != null) offerSnapshot(early.snap);
    early.snapSink = offerSnapshot;
  }

  return {
    /**
     * Ask for a trip's stops; answered through onTrip, re-asked after a reconnect while any owner still wants it.
     * Each owner (the open card, the search's route lines) forgets only its own want.
     */
    requestTrip(tripId, owner = "") {
      let owners = wantedTrips.get(tripId);
      if (!owners) wantedTrips.set(tripId, (owners = new Set()));
      owners.add(owner);
      send(tripId);
    },
    forgetTrip(tripId, owner = "") {
      const owners = wantedTrips.get(tripId);
      if (!owners) return;
      owners.delete(owner);
      if (!owners.size) wantedTrips.delete(tripId);
    },
    /** Close for good until reopen() (a hidden page costs the relay nothing). */
    close() { closedByPage = true; clearTimeout(retryTimer); clearRepair(); try { socket?.close(); } catch { /* already closed */ } },
    /**
     * Throw the socket away and open a new one now (a dead one, or one stuck connecting or closing). Late
     * events from the old socket are ignored. The page is told the connection is down until the new one opens.
     */
    restart() {
      if (incompatible) return;
      clearTimeout(retryTimer);
      const old = socket;
      connect(); // a new generation: the old socket's events no longer count
      try { old?.close(); } catch { /* already closed */ }
      onConnection(false);
    },
    reopen() { if (incompatible) return; if (closedByPage || !socket || socket.readyState > 1) connect(); },
    get state() { return state; },
    get held() { return held; },
    get startedAt() { return startedAt; },
    get stopped() { return incompatible; },
    get open() { return socket?.readyState === 1; }
  };
}
