// The station boxes' two modes. Away from a station, or with no position: the box starts as the slim line and a tap opens
// it to list the vehicles there now, folding again after a while (BoxClock). At the station: the box lists departures, built here from
// the relay's predicted times and a small file naming the trips (station-trips.json, made by scripts/make-station-trips.py).
// Pure functions and strings, so Node's tests can run them. The page's side is in map.js.
import { hubEscape } from "./display.mjs";
import { metres, relayNowS } from "./arrival.mjs";

export const AT_ENTER_M = 120; // "at the station": inside the catchment or this close to it
export const AT_LEAVE_M = 180; // and not "away" until this far, so the box does not flip back and forth
export const MAX_ACCURACY_M = 100; // a position less sure than this changes nothing
export const MINIMIZE_MS = 15_000; // away: a tapped-open box folds to the slim line again after this long without a touch
export const RESTING_ITEMS = 8; // at rest: two rows of four
export const LEFT_GRACE_S = 300; // a departure whose time has passed stays (as "now") while its bus is still in the station, up to this long
export const FREE_ROUTES = new Set(["FREE", "FMR"]); // FreeRide and MetroRide: last in the list, not in the resting rows

// --- At or away ------------------------------------------------------------------

function inside(pos, polygon) {
  let c = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i], [yj, xj] = polygon[j];
    if ((xi > pos.lng) !== (xj > pos.lng) && pos.lat < ((yj - yi) * (pos.lng - xi)) / (xj - xi) + yi) c = !c;
  }
  return c;
}

/** Metres from a point to a catchment polygon ([[lat, lng], ...]): 0 inside it. */
export function distanceToCatchmentM(pos, polygon) {
  if (inside(pos, polygon)) return 0;
  const kx = 111_320 * Math.cos((pos.lat * Math.PI) / 180), ky = 111_320;
  let best = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const ax = (polygon[j][1] - pos.lng) * kx, ay = (polygon[j][0] - pos.lat) * ky;
    const bx = (polygon[i][1] - pos.lng) * kx, by = (polygon[i][0] - pos.lat) * ky;
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** Whether the person is at the station: `previous` is the last answer; no position means away; a poor fix changes nothing. */
export function nextAtStation(previous, pos, accuracy, polygon) {
  if (!pos) return false;
  if (Number.isFinite(accuracy) && accuracy > MAX_ACCURACY_M) return previous;
  const d = distanceToCatchmentM(pos, polygon);
  return previous ? d <= AT_LEAVE_M : d <= AT_ENTER_M;
}

// --- Away: the slim line, and when a tapped box folds again ---------------------------------

/**
 * Per station. Away from a station every box starts folded to the slim line and stays so until it is tapped; a tapped box
 * folds again once MINIMIZE_MS has passed without a touch. Nothing else opens it: not time, not the map moving, not its
 * station being off screen for a long while. At the station (`auto: false`, departures listed) the box is open with no
 * timer, unless it was folded by hand; when the person leaves, it stays open MINIMIZE_MS and then folds like a tapped box.
 * All times are passed in, so a test needs no timers.
 */
export function createBoxClock() {
  const all = new Map();
  const get = (id) => {
    if (!all.has(id)) all.set(id, { openedAt: null, minimized: true, manual: false, atStation: false });
    return all.get(id);
  };
  return {
    update(id, { auto }, now) {
      const s = get(id);
      if (!auto) { // departures are listed: no timer, and a box that folded itself while the times were missing opens again
        s.atStation = true;
        if (!s.manual) s.minimized = false;
        s.openedAt = null;
        return;
      }
      if (s.atStation) { // just left the station (or its times went missing): an open box counts MINIMIZE_MS from now
        s.atStation = false;
        if (!s.minimized) s.openedAt = now;
      }
      if (!s.minimized && s.openedAt !== null && now - s.openedAt >= MINIMIZE_MS) s.minimized = true;
    },
    /** A touch or scroll in the box restarts its countdown. */
    touch(id, now) { const s = get(id); if (!s.minimized) s.openedAt = now; },
    /** Tapped open (from the slim line, or arriving at the station). */
    open(id, now) { const s = get(id); s.minimized = false; s.manual = false; s.openedAt = now; },
    /** Folded by hand. */
    fold(id) { const s = get(id); s.minimized = true; s.manual = true; },
    isMinimized: (id) => get(id).minimized,
    isManual: (id) => get(id).manual,
    /** Milliseconds until the next box is due to fold, or null. */
    nextDue(now) {
      let due = null;
      for (const s of all.values()) if (!s.minimized && s.openedAt !== null) due = Math.min(due ?? Infinity, Math.max(0, s.openedAt + MINIMIZE_MS - now));
      return due;
    }
  };
}

// --- At: the departures ---------------------------------------------------------------

/** station-trips.json as lookups: `${trip}|${stop}` -> { route, head, gate }. */
const RAIL_IDS = new Set(["101C", "101D", "101E", "101T", "103W", "107R", "113B", "113G", "117N"]);

/** RTD's internal rail ids (101E, 113B ...) are the letter riders know (E, B ...). Buses and anything else keep their id. */
export function riderRoute(id) {
  const m = /^1\d\d([A-Z])$/.exec(String(id ?? ""));
  return m && RAIL_IDS.has(m[0]) ? m[1] : String(id ?? "");
}

/** "E-Line RidgeGate", "C-Line to Mineral" and "T Line to Lincoln Station" -> "RidgeGate", "Mineral", "Lincoln Station": the badge already says the line. */
export function riderHead(head) {
  const h = String(head ?? "").trim();
  return h.replace(/^[A-Z][- ]Line\s+(?:to\s+)?/, "").trim() || h;
}

export function decodeStationTrips(file) {
  if (!file || file.v !== 1 || !Array.isArray(file.trips)) return null;
  const byKey = new Map();
  for (const [trip, stop, r, h] of file.trips) byKey.set(`${trip}|${stop}`, { route: riderRoute(file.routes[r]), head: riderHead(file.heads[h]), gate: file.gates?.[stop] ?? "", stop });
  return { stations: file.stations ?? {}, byKey, ends: new Set(file.ends ?? []), feed: file.feed ?? "" };
}

/**
 * The departures at one station, soonest first, from the relay's `stops` message for that station's stop ids. Returns
 * null when the message is not fresh (nothing live to show); otherwise { list, unknown }:
 *   list: { trip, route, head, gate, stop, seconds, live }  (live: the trip's own vehicle is reporting on the map now)
 *   unknown: trips the feed has at the station that the file does not name (they end there, or the file is older than the feed): left out
 * A trip the feed has no time for is not in the list at all (the page has no schedule to fill it from). A trip skipped
 * (canceled) is left out. A time that has passed shows as "now" while that bus is still in the station, then goes.
 */
export function stationDepartures({ directory, stopIds, message, nowMs, liveTrips = new Set(), inStation = new Set(), maxMinutes = 120 }) {
  const nowS = relayNowS(message, nowMs);
  if (nowS === null || !directory) return null;
  const list = [];
  let unknown = 0, knownCount = 0;
  const seen = new Set();
  for (const stop of stopIds) {
    const entry = message.stops[stop];
    if (!entry) continue;
    const skipped = new Set(entry.skipped ?? []);
    for (const [trip, time] of entry.times ?? []) {
      const known = directory.byKey.get(`${trip}|${stop}`);
      if (!known) { if (!directory.ends?.has(trip)) unknown++; continue; }
      knownCount++;
      if (skipped.has(trip) || seen.has(`${trip}|${stop}|${time}`)) continue;
      let seconds = time - nowS;
      if (seconds < 0) {
        if (!(inStation.has(trip) && seconds > -LEFT_GRACE_S)) continue; // gone
        seconds = 0;
      }
      if (seconds > maxMinutes * 60) continue;
      seen.add(`${trip}|${stop}|${time}`);
      list.push({ trip, route: known.route, head: known.head, gate: known.gate, stop, seconds, live: liveTrips.has(trip) });
    }
  }
  if (unknown > knownCount) return null; // most of this station's trips are not in the file (it is out of date): show the ordinary box
  list.sort((a, b) => a.seconds - b.seconds);
  return { list, unknown };
}

/**
 * One line per route and destination: its departures, soonest first. Free routes last; the rest by their first departure.
 * `byGate`: also a line for each gate they leave from, so the gate shown is every time's.
 */
export function groupDepartures(list, { byGate = false } = {}) {
  const groups = new Map();
  for (const d of list) {
    const key = byGate ? `${d.route}|${d.head}|${d.gate}` : `${d.route}|${d.head}`;
    if (!groups.has(key)) groups.set(key, { key, route: d.route, head: d.head, gate: d.gate, free: FREE_ROUTES.has(d.route), deps: [] });
    groups.get(key).deps.push(d);
  }
  const out = [...groups.values()];
  return [...out.filter((g) => !g.free), ...out.filter((g) => g.free)];
}

/** The resting rows: the first RESTING_ITEMS lines (free routes only when the others leave places empty) and how many lines are left. */
export function restingItems(groups) {
  const shown = groups.slice(0, RESTING_ITEMS); // free routes come last, so they only fill places the others leave
  return { shown, more: groups.length - shown.length };
}

export function minutesText(seconds) {
  if (seconds < 60) return "now";
  const m = Math.round(seconds / 60);
  return m >= 100 ? `${Math.floor(m / 60)}h` : `${m}m`;
}

// --- Markup ---------------------------------------------------------------------------

const when = (d) => `<span class="dep-when ${d.live ? "dep-live" : "dep-plan"}">${minutesText(d.seconds)}</span>`;
const badge = (route, look) => {
  const { color, textColor, label } = look(route);
  return `<span class="dep-badge" style="background:${color};color:${textColor}">${hubEscape(label || route)}</span>`;
};

/** At rest: two rows of four, soonest first; the gate small under each. `more` is the "+N". */
export function restingHtml(groups, look) {
  const { shown, more } = restingItems(groups);
  const items = shown.map((g) => `<span class="dep-item" data-dep-key="${hubEscape(g.key)}">${badge(g.route, look)}${when(g.deps[0])}<span class="dep-gate">${hubEscape(g.gate)}</span></span>`).join("");
  return { items: `<div class="dep-grid">${items || '<span class="map-hub-empty">No departures</span>'}</div>`, more };
}

/** Opened: a line per route and destination with badge, destination, gate and the next two departures. */
export function listHtml(groups, look) {
  return `<div class="dep-list">${groups.map((g) => `<button type="button" class="dep-row" data-dep-key="${hubEscape(g.key)}" aria-label="${hubEscape(`${g.route} to ${g.head}${g.gate ? `, ${g.gate}` : ""}`)}">${badge(g.route, look)}<span class="dep-dest"><span class="dep-head">${hubEscape(g.head || g.route)}</span><span class="dep-gate">${hubEscape(g.gate)}</span></span><span class="dep-times">${g.deps.slice(0, 2).map(when).join("")}</span></button>`).join("")}</div>`;
}

/** The info box for a picked line: badge, destination, gate and next departure, minutes at the right. */
export function pickedCardHtml(group, look) {
  const next = group.deps[0], later = group.deps[1];
  return `${badge(group.route, look)}<span class="dep-card-text"><span class="dep-card-head">toward ${hubEscape(group.head || group.route)}</span><span class="dep-card-sub">${hubEscape(group.gate || "")}${group.gate && later ? " · " : ""}${later ? `next ${minutesText(later.seconds)}` : ""}</span></span><span class="dep-card-when ${next.live ? "dep-live" : "dep-plan"}">${minutesText(next.seconds)}</span>`;
}

export { metres };

/** With a line picked: a bubble only for a bus on one of that line's listed trips, minutes to that departure's stop. */
export function pickedBubbleFor(group, trip, message, nowMs, { arrivalFor }) {
  const dep = group?.deps.find((d) => d.trip === trip);
  if (!dep) return null;
  return arrivalFor(trip, [{ ids: [dep.stop] }], message, nowMs, { maxMinutes: 20 });
}
