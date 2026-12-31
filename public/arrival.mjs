// Arrival minutes on buses ("4m"): which stops count for the person, and what a bus's minutes are.
// Pure functions, no DOM, so Node's tests can run them. The page's side is in map.js.
//
// The stops (public/near-stops.json, made by scripts/make-near-stops.py from RTD's GTFS):
//   every route and direction gets its nearest place within NEAR_ROUTE_M of the person (a straight line).
//   If no place at all is that close, the fallback: the four closest places within MAX_WALK_M.
//   A place is a stop, or a station's gates and platforms together; stops no trip serves are not in the file.
// The minutes: RTD's prediction for the bus's own trip at its own route's chosen place (fallback: the nearest chosen
//   place it still has ahead of it).
// The cap: of the buses that qualify and are drawn, the MAX_BUBBLES whose stop is closest get a bubble (pickBubbles).
// Never a wrong indication: no prediction, a stale feed, a canceled or skipped call, a guessed route or a
// position without a real fix time all mean no bubble.

export const MAX_BUBBLES = 12; // at most this many buses carry a bubble; the ones whose stop is closest
export const NEAR_ROUTE_M = 400; // a route's nearest stop counts when it is within this (straight line, about a 5-minute walk)
export const NEAREST_PLACES = 4; // fallback, when nothing is within NEAR_ROUTE_M: how many closest places count
export const MAX_WALK_M = 800; // about a 10-minute walk
export const KEEP_MARGIN_M = 30; // a chosen place stays until another is this much closer (GPS drift)
export const MAX_WATCH_IDS = 40; // the relay's limit on watched stop ids
export const MAX_MINUTES = 10; // a longer wait is not shown (RTD's predictions are good to about a minute up to here)
export const SOON_MINUTES = 2; // at or under: the slow glow
export const MIN_ZOOM = 15; // closer than this the badges crowd and no bubbles are drawn
export const STALE_FEED_S = 120; // RTD's own feed time must be younger than this
export const STALE_MESSAGE_S = 40; // and the relay's last answer

/** The file's places: [{ lat, lng, ids, codes }], codes being route index * 2 + direction. */
export function decodePlaces(file) {
  if (!file || file.v !== 1 || !Array.isArray(file.groups)) return null;
  return { routes: file.routes ?? [], places: file.groups.map(([la, lo, ids, codes]) => ({ lat: la / 1e5, lng: lo / 1e5, ids, codes: codes ?? [] })) };
}

export function metres(a, b) {
  const dy = (a.lat - b.lat) * 111_320;
  const dx = (a.lng - b.lng) * 111_320 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot(dx, dy);
}

/**
 * The places that count for a person at `pos` ({lat, lng}). `previous` is the last answer: a chosen place stays until
 * another is more than KEEP_MARGIN_M closer, so a few metres of drift never swaps a stop. `routes` is the file's
 * route list (names), so each chosen place knows which routes it was chosen for.
 * Returns { mode, choice, base, ordered, ids }: ordered holds the chosen places, nearest first, each
 * { ...place, distance, own } (own: the set of route names it was chosen for, null in the fallback);
 * ids are the stop ids to watch, nearest first, at most MAX_WATCH_IDS.
 */
export function choosePlaces(places, pos, previous = null, routes = null) {
  const within = [];
  for (const place of places) {
    const d = metres(place, pos);
    if (d <= MAX_WALK_M + KEEP_MARGIN_M) within.push({ place, d });
  }
  within.sort((a, b) => a.d - b.d);
  const dist = new Map(within.map((w) => [w.place, w.d]));

  // The rule: each route and direction gets its nearest place within NEAR_ROUTE_M.
  const best = new Map();
  for (const w of within) {
    if (w.d > NEAR_ROUTE_M) break;
    for (const c of w.place.codes) if (!best.has(c)) best.set(c, w);
  }
  const before = previous?.choice ?? new Map();
  const choice = new Map();
  for (const c of new Set([...best.keys(), ...before.keys()])) {
    const old = before.get(c);
    const oldD = old ? dist.get(old) : undefined;
    const fresh = best.get(c);
    if (oldD !== undefined && oldD <= NEAR_ROUTE_M + KEEP_MARGIN_M && (!fresh || oldD <= fresh.d + KEEP_MARGIN_M)) choice.set(c, old);
    else if (fresh) choice.set(c, fresh.place);
  }
  if (choice.size > 0) {
    const own = new Map();
    for (const [c, place] of choice) {
      if (!own.has(place)) own.set(place, new Set());
      own.get(place).add(routes?.[c >> 1] ?? null);
    }
    const ordered = [...own].map(([place, names]) => ({ ...place, distance: dist.get(place), own: routes ? names : null }))
      .sort((a, b) => a.distance - b.distance);
    return { mode: "near", choice, base: [], ordered, ids: watchIds(ordered) };
  }

  // Fallback (nothing within NEAR_ROUTE_M): the four closest places within MAX_WALK_M.
  const fresh = within.filter((w) => w.d <= MAX_WALK_M).slice(0, NEAREST_PLACES);
  const limit = fresh.length === NEAREST_PLACES ? fresh[NEAREST_PLACES - 1].d : MAX_WALK_M;
  const base = [];
  for (const place of previous?.base ?? []) {
    const d = dist.get(place);
    if (d !== undefined && d <= Math.min(MAX_WALK_M + KEEP_MARGIN_M, limit + KEEP_MARGIN_M) && base.length < NEAREST_PLACES) base.push(place);
  }
  for (const w of fresh) if (base.length < NEAREST_PLACES && !base.includes(w.place)) base.push(w.place);

  const ordered = base.map((place) => ({ ...place, distance: dist.get(place) ?? metres(place, pos), own: null })).sort((a, b) => a.distance - b.distance);
  return { mode: "fallback", choice: new Map(), base, ordered, ids: watchIds(ordered) };
}

/** The stop ids to watch, in the order of the places (nearest first), at most MAX_WATCH_IDS (the relay's limit). */
function watchIds(ordered) {
  const ids = [];
  for (const place of ordered) for (const id of place.ids) if (ids.length < MAX_WATCH_IDS && !ids.includes(id)) ids.push(id);
  return ids;
}

/**
 * Which buses get a bubble. `candidates`: [{ key, distance, seconds }] (distance: from the person to the stop the minutes
 * are for). Closest stop first, ties by soonest arrival; the first `max` win. A bus that had a bubble (`previous`, a set of
 * keys) keeps it unless another is more than KEEP_MARGIN_M closer, so GPS drift never swaps buses at the cap's edge.
 * Returns the set of winning keys.
 */
export function pickBubbles(candidates, previous = new Set(), max = MAX_BUBBLES) {
  const rank = (c) => c.distance - (previous.has(c.key) ? KEEP_MARGIN_M : 0);
  const sorted = [...candidates].sort((a, b) => rank(a) - rank(b) || a.seconds - b.seconds || String(a.key).localeCompare(String(b.key)));
  return new Set(sorted.slice(0, max).map((c) => c.key));
}

/**
 * The relay's clock in seconds, carried forward by the time since its message arrived here (a phone clock that is off by
 * a minute must not move a prediction), or null when the message is not fresh enough to show: a relay answer older than
 * STALE_MESSAGE_S, or RTD's own feed older than STALE_FEED_S. `receivedAt` is when the page got the message.
 */
export function relayNowS(message, nowMs) {
  if (!message || message.kind !== "stops" || message.problem || !message.stops) return null;
  const ageMs = nowMs - (message.receivedAt ?? message.at);
  const nowS = (message.at + ageMs) / 1000;
  if (!(ageMs <= STALE_MESSAGE_S * 1000) || !(ageMs >= -5000)) return null;
  if (!(nowS - (message.feed ?? 0) <= STALE_FEED_S)) return null;
  return nowS;
}

/**
 * Minutes for a bus on `trip`, from a relay `stops` message (`{ at, feed, stops: { id: { times: [[trip, seconds, route]], skipped } } }`)
 * and the chosen places, nearest first. `nowMs` is the clock. Returns { seconds, label, soon, stopId } or null.
 */
export function arrivalFor(trip, ordered, message, nowMs, { maxMinutes = MAX_MINUTES } = {}) {
  if (!trip) return null;
  const nowS = relayNowS(message, nowMs);
  if (nowS === null) return null;
  for (const place of ordered) for (const id of place.ids) if (message.stops[id]?.skipped?.includes(trip)) return null; // canceled, or skips a stop it is expected at
  for (const place of ordered) {
    let soonest = null;
    for (const id of place.ids) {
      for (const [t, time, route] of message.stops[id]?.times ?? []) {
        if (t !== trip || !(time >= nowS)) continue; // another bus, or this call has passed (a loop's first visit)
        if (place.own && route !== undefined && !place.own.has(route)) continue; // this place was not chosen for the bus's route
        if (soonest === null || time < soonest.time) soonest = { time, id };
      }
    }
    if (soonest) { const label = minutesLabel(soonest.time - nowS, soonest.id, maxMinutes); return label && { ...label, distance: place.distance ?? null }; }
  }
  return null;
}

export function minutesLabel(seconds, stopId = null, maxMinutes = MAX_MINUTES) {
  if (!(seconds >= 0) || seconds > maxMinutes * 60 + 30) return null;
  const minutes = Math.round(seconds / 60);
  if (minutes > maxMinutes) return null;
  return { seconds, label: seconds < 60 ? "now" : `${minutes}m`, soon: seconds <= SOON_MINUTES * 60, stopId };
}

/** Whether a vehicle may carry a bubble at all: RTD's own trip and route, a real position fix, not a guess. */
export function mayCarryBubble(vehicle) {
  return Boolean(vehicle?.tripId) && Boolean(vehicle.routeId) && !vehicle.inferredRouteId && !vehicle.positionUncertain && !vehicle.atGarage;
}

// --- Which vehicle somebody is on ----------------------------------------------------------

export const NEAR_SHOWN = 4; // vehicles offered as "the one you are on"
const BEARING = { north: 0, east: 90, south: 180, west: 270 };

/**
 * The vehicles somebody at `person` ({ lat, lng, accuracy, heading, speed }) could be on, the likeliest first. A position a minute old is up to a few
 * hundred metres behind its bus, so the reach grows with its age. One going the other way to how they are moving comes last.
 */
export function nearVehicles(vehicles, person, nowMs) {
  if (!person) return [];
  const rows = [];
  for (const vehicle of vehicles) {
    if (!vehicle.tripId || !vehicle.routeId || vehicle.positionUncertain || vehicle.atGarage) continue;
    const away = metres(vehicle, person);
    const age = Math.min(60, Math.max(0, (nowMs - vehicle.timestamp) / 1000 || 0));
    if (away > 60 + Math.min(person.accuracy || 0, 100) + age * 10) continue;
    const way = Object.keys(BEARING).find((name) => String(vehicle.directionName ?? "").toLowerCase().includes(name));
    const off = way && person.speed >= 3 && Number.isFinite(person.heading) ? Math.abs(((person.heading - BEARING[way] + 540) % 360) - 180) : 0;
    rows.push({ vehicle, away, against: off > 120 });
  }
  return rows.sort((a, b) => a.against - b.against || a.away - b.away).slice(0, NEAR_SHOWN);
}
