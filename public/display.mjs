// What the page shows for a vehicle: badge text and colours, the card's words, the
// delay bands and the route lighting. Pure functions (no DOM, no Leaflet) so Node's
// tests run them. Everything about the network (route names, trips, guesses, delay)
// is read from the vehicle as the relay sent it; only colour is this page's choice.
import { ROUTE_COLOURS } from "./routes.mjs";
import { OLD_DATA_S } from "./live-status.mjs";

export const DEFAULT_COLOUR = { color: "#e1bc86", textColor: "#0b0a09" };
export const NO_ROUTE_COLOUR = { color: "#594631", textColor: "#b99a73" };
export const DIM_COLOUR = { color: "#4a443d", textColor: "#cfc6b8" }; // delay mode, delay unknown
export const DELAY_COLOURS = {
  ontime: { color: "#3fb27f", textColor: "#04140d" },
  late: { color: "#e5534b", textColor: "#ffffff" },
  early: { color: "#4a9eff", textColor: "#04101f" }
};

export function hubEscape(value) {
  return String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

// A vehicle's number, from either form of a train's id: "31~0k3ax" (trains that share a number), or the public feed's
// "20261230_101E_31". A bus's id is its fleet number already. The relay's vehicle label and the search box both read it here.
export const vehicleNumber = (id) => String(id ?? "").split("~")[0].replace(/^\d{8}_.*_/, "");

// --- Connection status --------------------------------------------------------

/**
 * The status message's words: how long ago the relay last updated, or "Retrying…" while the
 * socket is down. The vehicle count is never drawn; `title` carries the full text, with the
 * count, for hover and screen readers.
 */
export function statusPill({ ageSeconds, socketDown = false, shown = 0, total = 0, dataAge = NaN, needsReload = false }) {
  const known = Number.isFinite(ageSeconds);
  const sec = known ? Math.max(0, Math.round(ageSeconds)) : null;
  const age = !known ? "" : sec < 5 ? "updated just now" : `updated ${sec}s ago`;
  const short = !known ? "" : sec < 5 ? "now" : `${sec}s ago`; // short so the whole bar (zoom, commit, age) fits beside the attribution on a phone
  const counts = total > shown ? `${shown} of ${total} vehicles` : `${shown} vehicles`;
  if (needsReload) {
    return { text: "Reload page", title: `${counts} · this page is out of date; reload it to see live vehicles`, state: "error" };
  }
  // Messages are arriving but the vehicles in them are old (RTD's data, not the connection): say how old.
  const oldData = !socketDown && Number.isFinite(dataAge) && dataAge > OLD_DATA_S;
  const old = oldData ? dataOldWords(dataAge) : "";
  const text = socketDown ? "Retrying…" : old ? old : short || "Waiting…";
  const title = `${counts}${socketDown ? " · reconnecting" : ""}${old ? ` · vehicle data ${old}` : ""}${age ? ` · ${age}` : ""}`;
  return { text, title, state: socketDown || old ? "error" : "" };
}

/** "5 min old", "2 hr old": how old the vehicle data is, in a few characters. */
export function dataOldWords(seconds) {
  const min = Math.floor(seconds / 60);
  if (min < 60) return `${Math.max(1, min)} min old`;
  const hr = Math.floor(min / 60);
  const days = Math.floor(hr / 24);
  return hr < 24 ? `${hr} hr old` : `${Math.min(days, 99)} day${days === 1 ? "" : "s"} old`; // short: the bar is narrow
}

// --- Hub expansion ------------------------------------------------------------

/** Flip one hub in the expanded set; returns whether it is now expanded. Per hub, in place. */
export function toggleHub(expanded, hubId) {
  if (expanded.has(hubId)) { expanded.delete(hubId); return false; }
  expanded.add(hubId);
  return true;
}

/**
 * Which vehicles are drawn individually: every one not collapsed into a hub marker, plus the
 * ones whose hub is expanded. `assignments` maps vehicle key to { hub }; the hub marker's count
 * is unaffected (it always counts all assigned vehicles). `pinnedKey` is a vehicle whose card is
 * open (or being opened from a station list): it keeps its marker even inside a collapsed hub.
 */
export function drawnVehicles(vehicles, assignments, expanded, keyOf, pinnedKey = null) {
  return vehicles.filter((vehicle) => {
    const assignment = assignments.get(keyOf(vehicle));
    return !assignment || expanded.has(assignment.hub.id) || (pinnedKey != null && keyOf(vehicle) === pinnedKey);
  });
}

// --- Routes: names from the relay, colour from this page --------------------

/**
 * The relay's route table as a lookup, by the route ids vehicles carry. The relay sends
 * `{ columns, rows }` with columns id, shortName, longName, routeType, mode, kind
 * ("", "alias" or "loop-extra") and of (the real id, for an alias); an array of
 * objects with the same names is accepted too. No colours: those are this page's.
 * Aliases (GraphQL's upper-case short names) and Loop Extra divisions are rows of their own.
 */
export function routeNamesFrom(table) {
  const byId = new Map();
  if (!table) return byId;
  let rows;
  if (Array.isArray(table.columns) && Array.isArray(table.rows)) rows = table.rows.map((row) => Object.fromEntries(table.columns.map((c, i) => [c, row[i]])));
  else rows = Array.isArray(table) ? table : [];
  for (const row of rows) {
    const id = String(row.id ?? row.shortName ?? "");
    if (!id) continue;
    byId.set(id, { id, shortName: String(row.shortName ?? id), longName: row.longName ?? "", mode: row.mode ?? "", kind: row.kind ?? "", of: row.of ?? null });
  }
  return byId;
}

/** The route's long name: the relay's table when it has the route, else this page's fallback list. */
export function routeLongName(routeId, names = new Map(), colours = ROUTE_COLOURS) {
  return names.get(routeId)?.longName || colours[routeId]?.[2] || "";
}

/** Rail routes list first in a station's strip. The relay's mode wins over the page's fallback. */
export function isRail(routeId, names = new Map(), colours = ROUTE_COLOURS) {
  const mode = names.get(routeId)?.mode || colours[routeId]?.[3] || "";
  return String(mode).toUpperCase() === "RAIL";
}

/** A route's colours; an unknown route gets the default colour (its name still comes from the relay). */
export function routeColours(routeId, colours = ROUTE_COLOURS) {
  if (!routeId) return NO_ROUTE_COLOUR;
  const row = colours[routeId];
  return row ? { color: `#${row[0]}`, textColor: `#${row[1]}` } : DEFAULT_COLOUR;
}

// --- Inferred routes ---------------------------------------------------------
// A bus the feeds give no trip (or a Loop Extra route no feed lists). The relay guesses
// its route and sends the guess apart from the feed's own answer, which is never altered.

export function inferredRouteOf(vehicle) {
  return !vehicle?.routeId && vehicle?.inferredRouteId ? String(vehicle.inferredRouteId) : "";
}

export function displayRouteId(vehicle) {
  return vehicle?.routeId || inferredRouteOf(vehicle);
}

/** A vehicle the relay is guessing about: RTD sent no route and the relay named a likely one. Known trips carry RTD's route, so they are never guessed. */
export function isGuessed(vehicle) {
  return Boolean(inferredRouteOf(vehicle));
}

/** A vehicle drawn as the red pill: no route from RTD and none guessed by the relay. */
export function isUnrouted(vehicle) {
  return !vehicle?.routeId && !inferredRouteOf(vehicle);
}

/** The end of the downtown FreeRide the relay says a guessed FreeRide is heading for ("union" or "civic"), or "" while it is not sure. */
export function guessedFreeRideEnd(vehicle) {
  return inferredRouteOf(vehicle) === "FREE" && (vehicle.freeRideTarget === "union" || vehicle.freeRideTarget === "civic") ? vehicle.freeRideTarget : "";
}

/** The words under a "Likely Route" card: what the relay's evidence says, in plain terms. */
export function inferenceEvidenceText(vehicle) {
  const route = hubEscape(inferredRouteOf(vehicle));
  const info = vehicle.inference || {};
  if (info.source === "gtfs-rt-tripupdate") {
    const fleet = info.fleet ? `bus ${hubEscape(info.fleet)}` : "this bus";
    return `RTD's trip feed lists ${fleet} on this Route ${route} trip, but its position feed carries no trip for it.`;
  }
  if (info.source === "gtfs-block") {
    const start = Number.isFinite(info.startsInMin)
      ? (info.startsInMin > 0.5 ? `starts in ${Math.round(info.startsInMin)} min` : info.startsInMin < -0.5 ? `started ${Math.round(-info.startsInMin)} min ago` : "starts now")
      : "is due now";
    const prev = info.previousRouteId ? ` Route ${hubEscape(info.previousRouteId)}` : "";
    return `RTD's feed shows no trip for this bus. Its last trip was${prev || " one"}; the next trip in that block is this Route ${route} trip, which ${start}, and the bus is at it.`;
  }
  const km = Number.isFinite(info.followedKm) ? `${info.followedKm} km` : "some distance";
  const dev = Number.isFinite(info.deviationMin) ? Math.round(Math.abs(info.deviationMin)) : null;
  const timing = dev === null || dev === 0 ? "on schedule" : `${dev} min ${info.deviationMin > 0 ? "late" : "early"}`;
  const trip = info.tripHasNoVehicle === false ? "a trip RTD's trip updates give this bus" : "a trip with no bus";
  return `RTD's feed shows no trip for this bus; it has followed Route ${route} for ${km}, ${timing} on ${trip}.`;
}

// --- Delay -------------------------------------------------------------------

export function delayText(minutes) {
  if (minutes == null || !Number.isFinite(minutes)) return "";
  if (Math.abs(minutes) <= 1) return "on time";
  return minutes > 0 ? `${minutes} min late` : `${-minutes} min early`;
}

/** "ontime" within a minute either way, "late" beyond it, "early" before it; null when the relay gave no delay. */
export function delayBand(minutes) {
  if (minutes == null || !Number.isFinite(minutes)) return null;
  if (Math.abs(minutes) <= 1) return "ontime";
  return minutes > 0 ? "late" : "early";
}

// --- Badge -------------------------------------------------------------------

/**
 * What a vehicle's own badge shows. With `byDelay` the badge takes the delay band's
 * colour (grey when the relay has no delay for it); the label stays the route either way.
 * A guessed bus wears its likely route's colour and is flagged `inferred`; the page rings
 * every guessed marker in orange (app.css, .vehicle-inferred), and the label is the route alone.
 */
export function badgeStyle(vehicle, { byDelay = false, colours = ROUTE_COLOURS } = {}) {
  const inferred = inferredRouteOf(vehicle);
  const route = vehicle.routeId || inferred;
  let paint = routeColours(route, colours);
  if (byDelay && route) paint = DELAY_COLOURS[delayBand(vehicle.delayMin)] ?? DIM_COLOUR;
  return { ...paint, label: route || "", inferred: Boolean(inferred), delayBand: delayBand(vehicle.delayMin) };
}

/**
 * How a vehicle is drawn on the map and in a hub's listing: a route badge, or the FreeRide circle.
 * `freeTarget` is the end the page resolved for a FreeRide ("union", "civic" or "unknown").
 * - RTD's own FREE route: the circle for that end.
 * - A guessed FreeRide whose end the relay has named: the same circle, ringed (`inferred`).
 * - A guessed FreeRide with no end yet: the plain unassigned marker, ringed, until the relay is sure.
 * - Any other guessed route: its normal badge, ringed.
 * `inferred` is true for every guessed vehicle and only for them.
 */
export function markerLook(vehicle, { byDelay = false, colours = ROUTE_COLOURS, freeTarget = "unknown" } = {}) {
  const badge = badgeStyle(vehicle, { byDelay, colours });
  if (vehicle.routeId === "FREE") return { ...badge, freeRide: true, freeTarget };
  if (inferredRouteOf(vehicle) === "FREE") {
    const known = freeTarget === "union" || freeTarget === "civic";
    if (known) return { ...badge, freeRide: true, freeTarget };
    return { ...routeColours("", colours), label: "", inferred: true, delayBand: badge.delayBand, freeRide: false, freeTarget: "union" };
  }
  return { ...badge, freeRide: false, freeTarget: "union" };
}

// --- Card --------------------------------------------------------------------

const DENVER_CLOCK = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", hour: "numeric", minute: "2-digit" });
/** A stop's time on Denver's clock, whatever zone the phone is set to. */
export const clockTime = (ms) => DENVER_CLOCK.format(new Date(ms));

/** The trip whose stops the card can list, or "": RTD answers for no trip it gives no route for, so none is asked for. */
export const cardTripId = (vehicle) => (vehicle?.routeId && vehicle.tripId != null ? String(vehicle.tripId) : "");

const ageLabel = (timestampMs, now) => {
  const sec = Math.max(0, Math.round((now - timestampMs) / 1000));
  return sec < 60 ? `${sec}s ago` : `${Math.round(sec / 60)}m ago`;
}

/** Strips the "E-Line " style prefix RTD puts on some rail headsigns. */
export function destinationLabel(vehicle) {
  const headsign = typeof vehicle?.headsign === "string" ? vehicle.headsign.trim() : "";
  if (!headsign) return null;
  const routeId = typeof vehicle?.routeId === "string" ? vehicle.routeId.trim() : "";
  if (!routeId) return headsign;
  const escaped = routeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return headsign.replace(new RegExp(`^${escaped}\\s*(?:[-–—]?\\s*line\\s+|[-–—]\\s*)`, "i"), "").trim() || headsign;
}

/**
 * The card's one-glance bar as HTML: route badge, where it is going, then how late it is and its next stop.
 * `next` is { name, time } once the trip's stops are in; `loading` while they are on their way.
 */
export function cardBarHtml(vehicle, { longName = "", details = {}, next = null, loading = false, now = Date.now(), gone = null } = {}) {
  const inferredRoute = inferredRouteOf(vehicle);
  const destination = destinationLabel(vehicle) || details.destination || "";
  const title = inferredRoute
    ? (vehicle.inferredHeadsign ? `Likely to ${vehicle.inferredHeadsign}` : `Likely Route ${inferredRoute}`)
    : !vehicle.routeId ? "No route given" : destination || longName || `Route ${vehicle.routeId}`;
  const { color, textColor, label } = badgeStyle(vehicle);
  const badge = label ? `<span class="vehicle-card-badge${inferredRoute ? " vehicle-card-badge-guess" : ""}" style="background:${color};color:${textColor}">${hubEscape(label)}</span>` : "";
  const old = !gone && !vehicle.positionUncertain && now - vehicle.timestamp >= BAR_OLD_MS;
  const delay = delayText(vehicle.delayMin);
  const parts = [];
  if (gone) parts.push(`<span class="vehicle-card-fixed vehicle-card-warn">No longer reporting &middot; last seen ${ageLabel(gone.seenAt, now)}</span>`);
  else {
    // A position too old to trust outranks everything else on the line.
    if (old) parts.push(`<span class="vehicle-card-fixed vehicle-card-warn">Seen ${ageLabel(vehicle.timestamp, now)}</span>`);
    if (delay) parts.push(`<span class="vehicle-card-fixed vehicle-card-delay-${delayBand(vehicle.delayMin)}">${delay[0].toUpperCase()}${delay.slice(1)}</span>`);
    if (next) parts.push(`<span class="vehicle-card-next">${hubEscape(next.name)}</span><span class="vehicle-card-fixed vehicle-card-next-time">${hubEscape(next.time)}</span>`);
    else if (loading) parts.push('<span class="vehicle-card-next">Loading stops…</span>');
    else parts.push(`<span class="vehicle-card-next">Vehicle ${hubEscape(vehicle.label || vehicle.id || "unknown")}</span>`);
  }
  return `${badge}<span class="vehicle-card-bar-text"><span class="vehicle-card-title">${hubEscape(title)}</span><span class="vehicle-card-line">${parts.join("")}</span></span>`;
}
// The bar mentions a position's age only past this; the opened card always gives it.
const BAR_OLD_MS = 120_000;

/**
 * The opened card's facts, under the bar (which already names the route and where it is going).
 * `details` is what the trip's stops add once loaded ({ destination, near }).
 */
export function cardHeadHtml(vehicle, { details = {}, now = Date.now(), gone = null } = {}) {
  // `gone`: { seenAt } when the relay has stopped listing this vehicle; its last known place stays on the map.
  const freshness = gone ? `No longer reporting &middot; last seen ${ageLabel(gone.seenAt, now)}` : vehicle.positionUncertain ? "position age unknown" : ageLabel(vehicle.timestamp, now);
  const facts = [`<span class="vehicle-card-number">Vehicle ${hubEscape(vehicle.label || vehicle.id || "unknown")}</span>`, vehicle.occupancyLabel ? hubEscape(vehicle.occupancyLabel) : "", freshness].filter(Boolean).join(" &middot; ");
  return `
    <div class="vehicle-card-meta">
      ${facts}${details.near ? `<br />near ${hubEscape(details.near)}` : ""}
    </div>
    ${inferredRouteOf(vehicle) ? `<div class="vehicle-card-inference">${inferenceEvidenceText(vehicle)}</div>` : ""}
    ${isUnrouted(vehicle) ? '<div class="vehicle-card-inference">RTD isn\'t saying which route this vehicle is on.</div>' : ""}
  `;
}

// --- Route lighting ------------------------------------------------------------
// Tapping a bus lights up its route: the route's other vehicles stay bright, every
// other route fades, and the trip's stops are joined into a line.

/** "lit" for the tapped bus and its route's vehicles, "faded" for the rest, "normal" when nothing is tapped. */
export function lightState(vehicle, selectedRoute) {
  if (!selectedRoute) return "normal";
  return displayRouteId(vehicle) === selectedRoute ? "lit" : "faded";
}

/** The trip's stops in order as [lat, lng] pairs: the route line drawn when a bus is tapped. */
export function routeLineLatLngs(stops) {
  return (stops ?? [])
    .filter((s) => Number.isFinite(s?.lat) && Number.isFinite(s?.lng) && Number.isFinite(s?.stopSequence))
    .sort((a, b) => a.stopSequence - b.stopSequence)
    .map((s) => [s.lat, s.lng]);
}
