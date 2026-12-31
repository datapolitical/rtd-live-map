// Find a route, a stop or a bus: what the search box behind the magnifying-glass button does with what it is typed.
// Pure functions (no DOM, no Leaflet, no network) so Node's tests run them; find-ui.mjs is the glue.
// Everything searched is already in the page: the vehicles the relay listed and the relay's route
// table (display.mjs, routeNamesFrom). The page works nothing out about the network here: it only
// matches, ranks, counts and words what it was given.
import { ROUTE_COLOURS } from "./routes.mjs";
import { OLD_DATA_S } from "./live-status.mjs";
import { stopRowHtml } from "./stops.mjs";
import { DEFAULT_COLOUR, displayRouteId, hubEscape, inferredRouteOf, isRail, routeColours, routeLongName, vehicleNumber } from "./display.mjs";

export const MAX_ROWS = 6; // results shown at once
export const MIN_BUS_ROWS = 2; // kept for buses when both kinds match, so a route never crowds them out
export const MIN_STOP_ROWS = 3; // and for stops
export const MAX_TRIPS = 4; // trips asked for to draw one route's line (one per direction and headsign)

const norm = (value) => String(value ?? "").trim().toLowerCase();
const wordsOf = (value) => norm(value).split(/[^a-z0-9]+/).filter(Boolean);
const natural = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });

// --- Routes ---------------------------------------------------------------------

/**
 * Every route the page knows, one entry per real route: the relay's table (or this page's fallback list
 * when the relay sent none) plus any route a vehicle carries that neither lists. An alias (kind "alias",
 * `of` the real id: BOUND for BOND, FREERIDE for FREE) is folded into the route it stands for, so a
 * search gives one row and a filter on it holds the vehicles carrying either id.
 *
 * `vehicles` are the ones that count as out (the caller applies the page's options); each route gets
 * `count`, and `label`: the id most of its vehicles carry now, so the row's badge matches the map's.
 */
export function buildCatalog(names, vehicles = [], colours = ROUTE_COLOURS) {
  const groups = new Map(); // real id -> route
  const byId = new Map(); // any id the route goes by (real or alias) -> route
  const groupFor = (id) => {
    let group = groups.get(id);
    if (!group) {
      group = { id, ids: new Set([id]), keys: new Set([norm(id)]), longName: "", count: 0, idCounts: new Map() };
      groups.set(id, group);
      byId.set(id, group);
    }
    return group;
  };
  const rows = names?.size
    ? [...names.values()]
    : Object.keys(colours).map((id) => ({ id, shortName: id, longName: colours[id][2] || "", kind: "", of: null }));
  for (const row of rows) {
    const id = String(row.id);
    const real = row.kind === "alias" && row.of ? String(row.of) : id;
    const group = groupFor(real);
    group.ids.add(id);
    byId.set(id, group);
    group.keys.add(norm(id));
    group.keys.add(norm(row.shortName || id));
    // The real route's own name wins over an alias's.
    if (row.longName && (id === real || !group.longName)) group.longName = String(row.longName);
  }
  for (const vehicle of vehicles) {
    const id = displayRouteId(vehicle);
    if (!id) continue;
    const group = byId.get(id) || groupFor(id);
    group.count += 1;
    group.idCounts.set(id, (group.idCounts.get(id) || 0) + 1);
  }
  for (const group of groups.values()) {
    if (!group.longName) group.longName = routeLongName(group.id, names ?? new Map(), colours);
    group.nameWords = wordsOf(group.longName);
    group.rail = isRail(group.id, names ?? new Map(), colours);
    group.label = group.id;
    let best = group.idCounts.get(group.id) || 0;
    for (const [id, n] of group.idCounts) if (n > best) { group.label = id; best = n; }
  }
  return { groups: [...groups.values()], byId };
}

/** The colours a route's badge wears: the page's own, from whichever of its ids the colour table lists. */
export function groupColours(group, colours = ROUTE_COLOURS) {
  for (const id of [group.label, group.id, ...group.ids]) if (colours[id]) return routeColours(id, colours);
  return DEFAULT_COLOUR;
}

/**
 * The filter map.js holds while one route is shown: `ids` is every id the route goes by, which is all
 * map.js needs to test a vehicle with; the rest is for the chip and the line.
 */
export function routeFilterFor(catalog, routeId, colours = ROUTE_COLOURS) {
  const group = catalog.byId.get(routeId);
  return group ? { id: group.id, label: group.label, ids: new Set(group.ids), ...groupColours(group, colours) } : null;
}

// 0: the typed text is the route's id or short name; 1: it starts one; 2: every typed word starts a word
// of the long name ("colfax", "east col", "airport"). Never matched on one character.
function routeRank(group, q, qWords) {
  let rank = Infinity;
  for (const key of group.keys) {
    if (key === q) return 0;
    if (key.startsWith(q)) rank = 1;
  }
  if (rank === 1) return 1;
  if (q.length >= 2 && qWords.length && qWords.every((w) => group.nameWords.some((nw) => nw.startsWith(w)))) return 2;
  return Infinity;
}

/** Routes matching `query`, best first; the ones with a vehicle out come before the ones with none, within a rank. */
export function searchRoutes(catalog, query) {
  const q = norm(query);
  if (!q) return [];
  const qWords = wordsOf(q);
  const rows = [];
  for (const group of catalog.groups) {
    const rank = routeRank(group, q, qWords);
    if (rank === Infinity) continue;
    rows.push({ type: "route", rank, id: group.id, label: group.label, longName: group.longName, count: group.count, pickable: group.count > 0, group });
  }
  return rows.sort((a, b) => a.rank - b.rank || Number(b.pickable) - Number(a.pickable) || natural(a.id, b.id));
}

// --- Buses ------------------------------------------------------------------------

/**
 * A vehicle's fleet number: a bus's id as it is, a train's number cut from its id ("31~0k3ax", "20261230_101E_31": display.mjs,
 * vehicleNumber); "" for the long AVL ids (a GUID with dashes) some feeds name vehicles by. The row keeps the raw id: it is what
 * picks the vehicle.
 */
export function fleetNumber(vehicle) {
  const number = vehicleNumber(vehicle?.id);
  return /^[A-Za-z0-9]{1,8}$/.test(number) ? number : "";
}

/** Vehicles whose fleet number is the typed digits or starts with them (two digits or more), exact first. */
export function searchBuses(vehicles, query, names = new Map(), colours = ROUTE_COLOURS) {
  const q = norm(query);
  if (!/^\d{2,}$/.test(q)) return [];
  const seen = new Set();
  const rows = [];
  for (const vehicle of vehicles) {
    const number = fleetNumber(vehicle);
    if (!number || !number.startsWith(q) || seen.has(String(vehicle.id))) continue;
    seen.add(String(vehicle.id));
    const routeId = displayRouteId(vehicle);
    rows.push({
      type: "bus",
      rank: number === q ? 0 : 1,
      vehicleId: String(vehicle.id),
      number,
      routeId,
      guessed: Boolean(inferredRouteOf(vehicle)),
      parked: Boolean(vehicle.atGarage),
      kind: !routeId ? "Vehicle" : isRail(routeId, names, colours) ? "Train" : "Bus"
    });
  }
  return rows.sort((a, b) => a.rank - b.rank || natural(a.number, b.number));
}

// --- Results ------------------------------------------------------------------------

/**
 * What the box shows for `query`: routes first, then buses by fleet number, then stops (`stops`, already ranked by
 * stops.mjs, searchStops), at most `limit` rows in all.
 * When both kinds match, at least MIN_BUS_ROWS go to buses (a route id is often also a fleet-number
 * prefix: 15 is a route and the start of 1500). `counted` says which vehicles count as out (the page's
 * garage options); `vehicles` is everything the relay lists, since a bus can be picked wherever it is.
 */
export function findResults({ query, names, vehicles, stops = [], counted = () => true, colours = ROUTE_COLOURS, limit = MAX_ROWS }) {
  const catalog = buildCatalog(names, vehicles.filter(counted), colours);
  const routes = searchRoutes(catalog, query);
  const buses = searchBuses(vehicles, query, names, colours);
  const stopKeep = Math.min(stops.length, MIN_STOP_ROWS);
  const routeTake = Math.min(routes.length, limit - Math.min(buses.length, MIN_BUS_ROWS) - stopKeep);
  const busTake = Math.min(buses.length, limit - routeTake - stopKeep);
  const rows = [...routes.slice(0, routeTake), ...buses.slice(0, busTake), ...stops.slice(0, limit - routeTake - busTake)];
  return { rows, catalog, noMatch: rows.length === 0 };
}

/** What Enter picks: the first row that can be picked (a route with no vehicle out cannot). */
export function firstPickable(rows) {
  return rows.find((row) => row.type !== "route" || row.pickable) ?? null;
}

/** How many of `vehicles` carry one of `ids` and count as out. */
export function countOut(vehicles, counted, ids) {
  let n = 0;
  for (const vehicle of vehicles) if (counted(vehicle) && ids.has(displayRouteId(vehicle))) n += 1;
  return n;
}

// --- Words -----------------------------------------------------------------------------

/** "8 out now", "none out now"; without "now" when the page itself is not showing live data. */
export function outWords(count, live) {
  return `${count > 0 ? `${count} out` : "none out"}${live ? " now" : ""}`;
}

/**
 * Whether the page is showing live data, decided the way the status message decides (statusPill in
 * display.mjs and renderStatus in map.js): not a saved snapshot, not waiting for a page reload, the socket
 * up, a message drawn since it came up, and the vehicle data not old. Anything else must not say "now".
 */
export function dataIsLive({ needsReload = false, snapshot = false, socketDown = false, ageSeconds = NaN, dataAge = NaN } = {}) {
  if (needsReload || snapshot || socketDown) return false;
  if (!Number.isFinite(ageSeconds)) return false;
  return !(Number.isFinite(dataAge) && dataAge > OLD_DATA_S);
}

const badgeHtml = (label, colour, { guess = false } = {}) =>
  `<span class="map-find-badge${guess ? " map-find-badge-guess" : ""}" style="background:${colour.color};color:${colour.textColor}">${hubEscape(label)}</span>`;

function busRowHtml(row, colours) {
  const route = row.routeId
    ? `<span class="map-find-sub">${row.guessed ? "likely route" : "route"}</span>${badgeHtml(row.routeId, routeColours(row.routeId, colours), { guess: row.guessed })}`
    : '<span class="map-find-sub">no route</span>';
  const parked = row.parked ? '<span class="map-find-sub">at a garage &middot;</span>' : "";
  return `<li><button type="button" class="map-find-row map-find-bus" data-find="bus" data-vehicle="${hubEscape(row.vehicleId)}"><span class="map-find-bus-name">${hubEscape(row.kind)} ${hubEscape(row.number)}</span><span class="map-find-bus-route">${parked}${route}</span></button></li>`;
}

function routeRowHtml(row, live, colours) {
  const disabled = row.pickable ? "" : ' disabled aria-disabled="true"';
  return `<li><button type="button" class="map-find-row map-find-route${row.pickable ? "" : " is-empty"}" data-find="route" data-route="${hubEscape(row.id)}"${disabled}>${badgeHtml(row.label, groupColours(row.group, colours))}<span class="map-find-name">${hubEscape(row.longName)}</span><span class="map-find-count">${hubEscape(outWords(row.count, live))}</span></button></li>`;
}

const rowHtml = (row, live, colours) =>
  row.type === "route" ? routeRowHtml(row, live, colours) : row.type === "stop" ? stopRowHtml(row) : busRowHtml(row, colours);

/** The results as HTML. Every label that came from the feed is escaped here. `loading`: the stops are still on their way. */
export function resultsHtml(result, { live = false, loading = false, colours = ROUTE_COLOURS } = {}) {
  if (result.noMatch) return `<p class="map-find-none">${loading ? "Looking up stops…" : "No route, stop or bus matches"}</p>`;
  return `<ul class="map-find-list">${result.rows.map((row) => rowHtml(row, live, colours)).join("")}</ul>`;
}

// --- The route's line ------------------------------------------------------------------

/** Vehicles on one trip pattern share this key: the direction the relay names and the headsign. */
export function tripGroupKey(vehicle) {
  return `${norm(vehicle?.directionName)}|${norm(vehicle?.headsign)}`;
}

/**
 * The trips to ask for so the route's line can be drawn in both directions: one per distinct direction and
 * headsign among `vehicles` (the route's own), the groups with the most vehicles first, the freshest vehicle
 * of each group standing for it. `taken` holds the groups already drawn or asked for, `budget` how many more
 * trips may be asked in all (MAX_TRIPS across the whole filter). A vehicle with no trip cannot stand for one.
 */
export function tripsToRequest(vehicles, { taken = new Set(), budget = MAX_TRIPS } = {}) {
  const groups = new Map();
  for (const vehicle of vehicles) {
    if (!vehicle?.tripId) continue;
    const key = tripGroupKey(vehicle);
    const group = groups.get(key) ?? { key, n: 0, best: null };
    group.n += 1;
    const newer = (vehicle.timestamp ?? 0) - (group.best?.timestamp ?? 0);
    if (!group.best || newer > 0 || (newer === 0 && String(vehicle.tripId) < String(group.best.tripId))) group.best = vehicle;
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => !taken.has(group.key))
    .sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, Math.max(0, budget))
    .map((group) => ({ key: group.key, tripId: String(group.best.tripId) }));
}
