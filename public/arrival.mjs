// Arrival minutes on buses ("4m"): which stops count for the person, and what a bus's minutes are.
// Pure functions, no DOM, so Node's tests can run them. The page's side is in map.js.
//
// The stops (public/near-stops.json, made by scripts/make-near-stops.py from RTD's GTFS):
//   the four closest places to the person, within MAX_WALK_M; plus, for any route those four serve in one
//   direction only, the nearest place that serves that route's other direction, within OTHER_SIDE_M.
//   A place is a stop, or a station's gates and platforms together; stops no trip serves are not in the file.
// The minutes: RTD's prediction for the bus's own trip at the nearest chosen place it still has ahead of it.
// Never a wrong indication: no prediction, a stale feed, a canceled or skipped call, a guessed route or a
// position without a real fix time all mean no bubble.

export const NEAREST_PLACES = 4; // how many closest places count
export const MAX_WALK_M = 800; // about a 10-minute walk
export const OTHER_SIDE_M = 400; // the other direction of a route the closest places serve one way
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
 * The places that count for a person at `pos` ({lat, lng}). `previous` is the last answer: its places stay until
 * another is more than KEEP_MARGIN_M closer, so a few metres of drift never swaps a stop. Returns
 * { base, extra, ordered, ids } (ordered: all chosen, nearest first; ids: the stop ids to watch, at most MAX_WATCH_IDS).
 */
export function choosePlaces(places, pos, previous = null) {
  const within = [];
  for (const place of places) {
    const d = metres(place, pos);
    if (d <= MAX_WALK_M + KEEP_MARGIN_M) within.push({ place, d });
  }
  within.sort((a, b) => a.d - b.d);
  const dist = new Map(within.map((w) => [w.place, w.d]));
  const fresh = within.filter((w) => w.d <= MAX_WALK_M).slice(0, NEAREST_PLACES);
  const limit = fresh.length === NEAREST_PLACES ? fresh[NEAREST_PLACES - 1].d : MAX_WALK_M;
  const base = [];
  for (const place of previous?.base ?? []) {
    const d = dist.get(place);
    if (d !== undefined && d <= Math.min(MAX_WALK_M + KEEP_MARGIN_M, limit + KEEP_MARGIN_M) && base.length < NEAREST_PLACES) base.push(place);
  }
  for (const w of fresh) if (base.length < NEAREST_PLACES && !base.includes(w.place)) base.push(w.place);

  // routes the base serves one way only: the nearest place with the other direction, within OTHER_SIDE_M
  const dirs = new Map();
  for (const place of base) for (const c of place.codes) dirs.set(c >> 1, (dirs.get(c >> 1) ?? 0) | (1 << (c & 1)));
  const extra = [];
  const previousExtra = new Set(previous?.extra ?? []);
  for (const [route, seen] of dirs) {
    if (seen === 3) continue;
    const want = seen === 1 ? 1 : 0;
    for (const w of within) {
      if (base.includes(w.place) || !w.place.codes.includes(route * 2 + want)) continue;
      if (w.d > OTHER_SIDE_M + (previousExtra.has(w.place) ? KEEP_MARGIN_M : 0)) break;
      if (!extra.includes(w.place)) extra.push(w.place);
      break;
    }
  }
  extra.sort((a, b) => dist.get(a) - dist.get(b));
  const ordered = [...base, ...extra].sort((a, b) => (dist.get(a) ?? metres(a, pos)) - (dist.get(b) ?? metres(b, pos)));
  const ids = [];
  for (const place of ordered) for (const id of place.ids) if (ids.length < MAX_WATCH_IDS && !ids.includes(id)) ids.push(id);
  return { base, extra, ordered, ids };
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
      for (const [t, time] of message.stops[id]?.times ?? []) {
        if (t !== trip || !(time >= nowS)) continue; // another bus, or this call has passed (a loop's first visit)
        if (soonest === null || time < soonest.time) soonest = { time, id };
      }
    }
    if (soonest) return minutesLabel(soonest.time - nowS, soonest.id, maxMinutes);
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
