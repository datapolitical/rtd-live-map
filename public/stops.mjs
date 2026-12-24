// Finding a stop by its name or number, and what comes there next.
// The file (public/stops.json, made by scripts/make-stops.py from RTD's schedule; fetched only when somebody searches or picks a stop) says
// where the stops are and what each trip is: its route, its destination and where it ends. Every time comes from the live
// feed. Never a wrong indication: a trip that ends at the stop, lets nobody board there, or is not in the file is left out.
// Pure functions and strings, so Node's tests can run them. The page's side is in find-ui.mjs (the search) and map.js.
import { hubEscape } from "./display.mjs";
import { MAX_WATCH_IDS, metres, relayNowS } from "./arrival.mjs";
import { groupDepartures, minutesText, riderHead, riderRoute } from "./departures.mjs";

export const LIST_MINUTES = 90; // what the stop's list looks ahead
export const TIMES_SHOWN = 3; // departures per line
export const MIN_NUMBER = 4; // digits before a number is taken for a stop's (they have five, two of them four)

const natural = (a, b) => a.localeCompare(b, "en", { numeric: true });

/** stops.json as { places, runs, patterns, ... }; null for anything the page cannot read. */
export function decodeStops(file) {
  if (!file || file.v !== 1 || !Array.isArray(file.places) || !Array.isArray(file.trips)) return null;
  const places = file.places.map(([name, dir, lat, lng, ids, routes, where]) => ({
    id: ids[0], name: file.names[name], dir: file.dirs[dir] ?? "", lat: lat / 1e5, lng: lng / 1e5, ids, where: new Map(ids.map((id, i) => [id, where?.[i] ?? ""])), routes: [...new Set(routes.map((r) => riderRoute(file.routes[r])))].sort(natural)
  }));
  const patterns = file.patterns.map(([route, head, last, closed]) => ({ route: file.routes[route], head: riderHead(file.heads[head]), last, closed: new Set(closed) }));
  const runs = []; // [first trip, last trip, pattern], in order
  let end = 0;
  for (let i = 0; i + 2 < file.trips.length; i += 3) {
    const first = end + file.trips[i];
    end = first + file.trips[i + 1] - 1;
    runs.push([first, end, patterns[file.trips[i + 2]]]);
  }
  return { feed: file.feed ?? "", places, runs, byStop: new Map(places.flatMap((place) => place.ids.map((id) => [id, place]))) };
}

/** What a trip is, { route, head, last, closed }, or null for a trip the file does not know. */
export function tripOf(stops, trip) {
  const number = /^\d+$/.test(trip) ? Number(trip) : NaN;
  let lo = 0, hi = stops.runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [first, last, pattern] = stops.runs[mid];
    if (number < first) hi = mid - 1;
    else if (number > last) lo = mid + 1;
    else return number >= first ? pattern : null;
  }
  return null;
}

// --- The search -------------------------------------------------------------------

// RTD's own short forms, so a street typed in full finds its stops.
const SHORT = { street: "st", avenue: "ave", av: "ave", boulevard: "blvd", road: "rd", drive: "dr", parkway: "pkwy", highway: "hwy", lane: "ln", court: "ct", place: "pl", circle: "cir", stn: "station", north: "n", south: "s", east: "e", west: "w" };
const SKIP = new Set(["and", "at", "the", "stop"]);
const words = (text) => String(text ?? "").toLowerCase().replace(/['’.]/g, "").split(/[^a-z0-9]+/).filter((w) => w && !SKIP.has(w));
const shorten = (w) => SHORT[w] ?? w;

/** Whether every typed word starts a different word of the stop: 2 when all are whole words, 1 when some only start one, 0 when not. */
function matches(typed, own) {
  const left = [...own];
  let whole = true;
  for (const w of typed) {
    const short = shorten(w);
    let at = left.findIndex((o) => o === w || o === short);
    if (at < 0) { at = left.findIndex((o) => o.startsWith(w)); whole = false; }
    if (at < 0) return 0;
    left.splice(at, 1);
  }
  return whole ? 2 : 1;
}

/** Stops for `query`: the one with that number, or those whose name has the typed words; the closest to `near` first. */
export function searchStops(stops, query, near) {
  const text = String(query ?? "").trim();
  if (!stops || !text) return [];
  const row = (place, rank, number = null) => ({ type: "stop", rank, place, number, distance: near ? metres(place, near) : 0 });
  if (/^\d+$/.test(text) && text.length >= MIN_NUMBER) {
    const rows = [];
    for (const [id, place] of stops.byStop) if (id.startsWith(text) && !rows.some((r) => r.place === place)) rows.push(row(place, id === text ? 0 : 1, id));
    return rows.sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.number.localeCompare(b.number));
  }
  const typed = words(text);
  if (!typed.length || text.length < 2 || (typed.length === 1 && /^\d+$/.test(typed[0]))) return []; // a bare short number is a route or a bus
  const rows = [];
  for (const place of stops.places) {
    place.words ??= words(place.name);
    const hit = matches(typed, place.dir ? [...place.words, place.dir] : place.words);
    if (hit) rows.push(row(place, hit === 2 ? (typed.length === place.words.length ? 0 : 1) : 2));
  }
  return rows.sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.place.id.localeCompare(b.place.id));
}

/** The words under a stop's name: which way its buses go, its number, its routes. */
export function stopSubText(place, { routes = 0 } = {}) {
  const way = place.dir ? place.dir[0].toUpperCase() + place.dir.slice(1) : "";
  const list = routes && place.routes.length ? place.routes.slice(0, routes).join(", ") + (place.routes.length > routes ? " …" : "") : "";
  return [way, place.ids.length === 1 ? `stop ${place.id}` : "", list].filter(Boolean).join(" · ");
}

export function stopRowHtml(row) {
  const { place } = row;
  return `<li><button type="button" class="map-find-row map-find-stop" data-find="stop" data-stop="${hubEscape(place.id)}"><span class="map-find-stop-dot" aria-hidden="true"></span><span class="map-find-stop-text"><span class="map-find-name">${hubEscape(place.name)}</span><span class="map-find-sub">${hubEscape(stopSubText(place, { routes: 6 }))}</span></span></button></li>`;
}

// --- What comes next ----------------------------------------------------------------

/**
 * What a rider can board at `place`, soonest first, from the relay's `stops` message. Null when there is nothing to go by: no
 * fresh message, or most of the trips due there are not in the file (it is older than RTD's schedule). Otherwise
 * [{ trip, route, head, gate, stop, seconds, live }], gate being its gate, track or street at a station, live meaning the trip's own vehicle is reporting.
 */
export function stopDepartures({ stops, place, message, nowMs, liveTrips = new Set(), maxMinutes = LIST_MINUTES }) {
  const nowS = relayNowS(message, nowMs);
  if (nowS === null || !stops) return null;
  const list = [];
  let known = 0, unknown = 0;
  for (const stop of place.ids.slice(0, MAX_WATCH_IDS)) {
    const entry = message.stops[stop];
    if (!entry) continue;
    const skipped = new Set(entry.skipped ?? []);
    const lastCall = new Map(); // a trip that ends here: its last call is where everybody gets off
    for (const [trip, time] of entry.times ?? []) if (tripOf(stops, trip)?.last === stop) lastCall.set(trip, Math.max(time, lastCall.get(trip) ?? 0));
    for (const [trip, time] of entry.times ?? []) {
      const what = tripOf(stops, trip);
      if (!what) { unknown++; continue; }
      known++;
      const seconds = time - nowS;
      if (skipped.has(trip) || what.closed.has(stop) || lastCall.get(trip) === time || seconds < 0 || seconds > maxMinutes * 60) continue;
      list.push({ trip, route: riderRoute(what.route), head: what.head, gate: place.where.get(stop) ?? "", stop, seconds, live: liveTrips.has(trip) });
    }
  }
  if (unknown > known) return null;
  // A bus that calls at two of a station's stops is one bus: only the first of its calls is listed.
  const seen = new Set();
  return list.sort((a, b) => a.seconds - b.seconds).filter((d) => !seen.has(d.trip) && seen.add(d.trip));
}

const when = (d) => `<span class="dep-when ${d.live ? "dep-live" : "dep-plan"}">${minutesText(d.seconds)}</span>`;

/**
 * The stop's card. `departures`: a list from stopDepartures, null when there is none to trust, undefined while it is on its way.
 * `photo`: there is a photo of the stop, so the line under the name ends with a link to it (map.js opens it, stop-photos.mjs).
 */
export function stopCardHtml(place, departures, look, { photo = false } = {}) {
  const head = `<div class="stop-card-head"><span class="stop-card-name">${hubEscape(place.name)}</span><span class="stop-card-sub">${hubEscape(stopSubText(place))}${photo ? '<button type="button" class="stop-card-photo" data-stop-photo aria-label="See a photo of this stop">See photo ›</button>' : ""}</span></div>`;
  if (departures === undefined) return `${head}<p class="stop-card-note">Loading arrivals…</p>`;
  if (departures === null) return `${head}<p class="stop-card-note">Arrivals aren't available for this stop right now.</p>`;
  if (!departures.length) return `${head}<p class="stop-card-note">RTD's live feed has nothing coming here yet.</p>`;
  const rows = groupDepartures(departures, { byGate: true }).map((g) => {
    const { color, textColor, label } = look(g.route);
    const next = g.deps.find((d) => d.live);
    const text = `<span class="dep-badge" style="background:${color};color:${textColor}">${hubEscape(label || g.route)}</span><span class="dep-dest"><span class="dep-head">${hubEscape(g.head || g.route)}</span>${g.gate ? `<span class="dep-gate">${hubEscape(g.gate)}</span>` : ""}</span><span class="dep-times">${g.deps.slice(0, TIMES_SHOWN).map(when).join("")}</span>`;
    // A line whose bus is on the map opens that bus.
    return next
      ? `<button type="button" class="dep-row" data-stop-trip="${hubEscape(next.trip)}" aria-label="${hubEscape(`${g.route} to ${g.head}, ${g.gate ? `${g.gate}, ` : ""}${g.deps.slice(0, TIMES_SHOWN).map((d) => minutesText(d.seconds)).join(", ")}: show the vehicle`)}">${text}</button>`
      : `<div class="dep-row">${text}</div>`;
  });
  return `${head}<div class="dep-list">${rows.join("")}</div>`;
}
