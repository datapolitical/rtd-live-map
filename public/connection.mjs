// "Will I make my connection?": the bus somebody is on, the one they want to catch, and whether the first gets there in time.
// Every time here is one the relay already sends: the stops of a trip (the same answer a bus's card lists) and the predicted
// times at a stop (the feed behind the minutes on the badges). Nothing is worked out from positions or the schedule.
// Never a wrong indication: old data, a stop RTD skips, a trip the file does not know or a time that is missing never gets a yes.
// Pure functions and strings, so Node's tests can run them. The page's side is in connection-ui.mjs.
import { MAX_WATCH_IDS, metres, relayNowS } from "./arrival.mjs";
import { FREE_ROUTES, riderRoute } from "./departures.mjs";
import { cardTripId, clockTime, destinationLabel, displayRouteId, hubEscape } from "./display.mjs";
import { tripOf } from "./stops.mjs";

export const MAX_TRANSFER_M = 250; // how far a stop may be from the one somebody gets off at to count as a connection
export const MAX_MEET_M = 400; // and when they picked the other bus themselves
export const SAME_CORNER_M = 40; // stops this much alike in distance are as good as each other: the first one reached wins
export const MISS_SHOWN_S = 120; // a bus that leaves up to this long before they get there is still listed: predictions move
export const CLOSE_S = -30; // a spare down to this is "close", not a miss: a prediction is not that exact
const LONG_S = 20 * 60; // with this much to spare it is a wait more than a connection: listed, but quietly
const PASSED_S = 90; // a call that leaves the feed this close to its time has happened; earlier than that, the feed just has no time
const WALK_M_PER_S = 1.25;
const DETOUR = 1.3; // streets are not straight lines
const CROSS_S = 30; // the least it takes to get from one stop to another
const STATION_S = 60; // and from one gate to another at a station

// --- Where it meets others ----------------------------------------------------------------

/** The stops a trip still has ahead, in order, each with `eta` (ms). Left out: one RTD skips, and the trip's first, where nobody gets off. */
export function stopsAhead(times, nowMs) {
  const first = Math.min(...(times ?? []).map((t) => t.stopSequence));
  return (times ?? [])
    .map((t) => ({ ...t, eta: t.predictedArrivalTime || t.scheduledArrivalTime }))
    .filter((t) => t.eta && t.eta >= nowMs && t.stopSequence !== first && t.status !== "SKIPPED" && Number.isFinite(t.lat) && Number.isFinite(t.lng))
    .sort((a, b) => a.stopSequence - b.stopSequence);
}

/** Seconds to get from one stop to another. Zero at the same one. */
export function walkSeconds(from, to) {
  if (from.stopId === to.stopId) return 0;
  const walk = (metres(from, to) * DETOUR) / WALK_M_PER_S;
  return Math.round(Math.max(to.station ? STATION_S : CROSS_S, walk));
}

/**
 * Where each other route and direction can be caught from the stops ahead: [{ route, stop, place }], in the order somebody gets there.
 * Of the places a route has within MAX_TRANSFER_M the closest wins, and of those alike the first one reached. `places` and `routes` are near-stops.json's.
 */
export function connectingStops({ ahead, places, routes, own }) {
  const best = new Map(); // route index * 2 + direction -> { route, stop, place, at, away }
  const skip = new Set([own, ...FREE_ROUTES]);
  const names = routes.map(riderRoute);
  const dLat = MAX_TRANSFER_M / 111_000;
  ahead.forEach((stop, at) => {
    for (const place of places) {
      if (Math.abs(place.lat - stop.lat) > dLat && !place.ids.includes(stop.stopId)) continue;
      const away = place.ids.includes(stop.stopId) ? 0 : metres(place, stop);
      if (away > MAX_TRANSFER_M) continue;
      for (const code of place.codes) {
        const route = names[code >> 1];
        if (!route || skip.has(route)) continue;
        const before = best.get(code);
        if (before && away > before.away - (at > before.at ? SAME_CORNER_M : 0)) continue;
        best.set(code, { route, stop, place, at, away });
      }
    }
  });
  return [...best.values()].sort((a, b) => a.at - b.at || a.away - b.away || a.route.localeCompare(b.route, "en", { numeric: true }));
}

/** The stop ids to watch for these connections (only `route`'s when one is picked), the first reached first, at most the relay's limit. */
export function idsToWatch(reach, route = null) {
  const ids = new Set();
  for (const r of reach) if (!route || r.route === route) for (const id of r.place.ids) if (ids.size < MAX_WATCH_IDS) ids.add(id);
  return [...ids];
}

/**
 * What can be caught, from the relay's `stops` message: [{ route, head, deps: [{ trip, route, head, stopId, time, spare, walk, stop, place, live }] }],
 * one line per route and destination in the order somebody gets to them, those with only a long wait last. Null while there is no fresh message. `stops` is stops.json, decoded.
 */
export function connections({ reach, message, nowMs, stops, trip: own, route = null, liveTrips = new Set() }) {
  const nowS = relayNowS(message, nowMs);
  if (nowS === null) return null;
  const byTrip = new Map(); // a bus that calls at two of the places is listed once, where it is easiest to catch
  for (const { route: name, stop, place } of reach) {
    if (route && name !== route) continue;
    for (const id of place.ids) {
      const entry = message.stops[id];
      const walk = walkSeconds(stop, { stopId: id, lat: place.lat, lng: place.lng, station: place.ids.length > 2 });
      for (const [trip, time] of entry?.times ?? []) {
        const what = trip === own || time < nowS || entry.skipped?.includes(trip) ? null : tripOf(stops, trip);
        if (!what || riderRoute(what.route) !== name || what.closed.has(id) || what.last === id) continue; // not known, another line, or nobody boards there
        const spare = Math.round(time - stop.eta / 1000 - walk);
        const before = byTrip.get(trip);
        if (spare < -MISS_SHOWN_S || (before && (before.spare >= 0 || spare <= before.spare))) continue;
        byTrip.set(trip, { trip, route: name, head: what.head, stopId: id, time, spare, walk, stop, place, live: liveTrips.has(trip) });
      }
    }
  }
  const groups = new Map();
  for (const dep of [...byTrip.values()].sort((a, b) => a.time - b.time)) {
    const key = `${dep.route}|${dep.head}`;
    if (!groups.has(key)) groups.set(key, { route: dep.route, head: dep.head, deps: [] });
    groups.get(key).deps.push(dep);
  }
  const reached = new Map(); // the two sides of one crossing have one name and count as one stop here
  for (const { stop } of reach) if (!(reached.get(stop.stopName) <= stop.eta)) reached.set(stop.stopName, stop.eta);
  const at = (group) => reached.get(group.deps[0].stop.stopName);
  const wait = (group) => !group.deps.some((d) => d.spare < LONG_S); // nothing but a long wait: after everything else
  return [...groups.values()].sort((a, b) => wait(a) - wait(b) || at(a) - at(b) || a.deps[0].time - b.deps[0].time);
}

/**
 * Where to change to a bus picked by hand, from both trips' stops ahead: { stop, to, walk, spare }, or null when they come no closer than MAX_MEET_M.
 * Of the spots alike in distance, the first with a minute to spare; with none, the one with the most.
 */
export function meetingOf(mine, theirs, { closed = new Set() } = {}) {
  const pairs = [];
  const boards = theirs.slice(0, -1).filter((to) => !closed.has(to.stopId)); // at its last stop everybody gets off
  for (const stop of mine) for (const to of boards) {
    const away = stop.stopId === to.stopId ? 0 : metres(stop, to);
    if (away <= MAX_MEET_M) pairs.push({ stop, to, away });
  }
  const closest = Math.min(...pairs.map((p) => p.away));
  const good = pairs.filter((p) => p.away <= closest + SAME_CORNER_M).map(({ stop, to }) => {
    const walk = walkSeconds(stop, to);
    return { stop, to, walk, spare: Math.round(((to.predictedDepartureTime || to.eta) - stop.eta) / 1000 - walk) };
  });
  return good.find((p) => p.spare >= 60) ?? good.sort((a, b) => b.spare - a.spare)[0] ?? null;
}

// --- Both of them, from then on ---------------------------------------------------------------

/** A trip's time at a stop in the message: the one closest to when it was last expected there (a loop calls twice). */
function callAt(message, stopId, trip, expected) {
  const entry = message.stops[stopId];
  if (entry?.skipped?.includes(trip)) return { skipped: true, time: null };
  const times = (entry?.times ?? []).filter(([t]) => t === trip).map(([, time]) => time);
  return { skipped: false, time: times.sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected))[0] ?? null };
}

/**
 * Where a followed pair stands. `pair`: { mine: { trip }, theirs: { trip }, at: { stopId }, to: { stopId }, walk, arrive, leave }, the last two being the
 * times last known (seconds). Returns { state, arrive, leave, spare }:
 *   coming   both are on their way: `spare` is the seconds between getting there and the other one leaving
 *   there    theirs is still to come and they are at the stop
 *   left     the other bus has gone; `spare` as it was last known
 *   skipped  RTD says a bus will not stop there (`who`: "mine" or "theirs")
 *   unknown  RTD gives no time for one of them now (`who`)
 *   waiting  no fresh answer from the relay
 */
export function connectionNow(pair, message, nowMs) {
  const nowS = relayNowS(message, nowMs);
  const { walk } = pair;
  let { arrive, leave } = pair;
  const result = (state, who = null) => ({ state, who, arrive, leave, spare: Math.round(leave - arrive - walk) });
  if (nowS === null) return result("waiting");
  const mine = callAt(message, pair.at.stopId, pair.mine.trip, arrive);
  const theirs = callAt(message, pair.to.stopId, pair.theirs.trip, leave);
  const passed = (time, last) => (time === null ? last <= nowS + PASSED_S : time < nowS - PASSED_S);
  const mineDone = !mine.skipped && passed(mine.time, arrive);
  arrive = mine.time ?? arrive;
  if (theirs.skipped) return result("skipped", "theirs");
  if (passed(theirs.time, leave)) return result("left");
  if (theirs.time === null) return result("unknown", "theirs");
  leave = theirs.time;
  if (mineDone) return { ...result("there"), wait: Math.max(0, Math.round(leave - nowS)) };
  if (mine.skipped) return result("skipped", "mine");
  if (mine.time === null) return result("unknown", "mine");
  return result("coming");
}

/** How a spare reads: the words, the shorter words for a list, and the tone (good, close or bad). The one place the bands are. */
export function verdictOf(spare) {
  const minutes = Math.floor(Math.abs(spare) / 60);
  const left = spare < 0 ? `about ${Math.max(1, Math.round(-spare / 60))} min short` : minutes ? `${minutes} min to spare` : "no time to spare";
  if (spare >= 180) return { text: "You should make it", left, tone: "good" };
  if (spare >= 60) return { text: "You'll probably make it", left, tone: "good" };
  if (spare >= CLOSE_S) return { text: "It will be close", left: spare < 0 ? "no time to spare" : left, tone: "close" };
  return { text: "You'll probably miss it", left, tone: "bad" };
}

/** The next bus of the same route and destination at the same stop, after the one being followed: { trip, time }, or null. */
export function nextAfter(pair, message, nowMs, stops) {
  if (relayNowS(message, nowMs) === null || !stops) return null;
  const { times = [], skipped = [] } = message.stops[pair.to.stopId] ?? {};
  const next = times.filter(([trip, time]) => {
    const what = time > pair.leave && trip !== pair.theirs.trip && !skipped.includes(trip) ? tripOf(stops, trip) : null;
    return what && riderRoute(what.route) === pair.theirs.route && what.head === pair.theirs.head;
  }).sort((a, b) => a[1] - b[1])[0];
  return next ? { trip: next[0], time: next[1] } : null;
}

/** What the page keeps of a vehicle somebody is on or wants. */
export function busOf(vehicle, { rail = false } = {}) {
  return { trip: cardTripId(vehicle), route: riderRoute(displayRouteId(vehicle)), head: destinationLabel(vehicle) || "", rail };
}

// --- What a reload keeps ---------------------------------------------------------------------

export const KEPT_KEY = "rtd-map-connection";
const KEPT_FOR_S = 600; // past the other bus's time

/** The pair to keep on this phone while it is followed, as text. */
export const keptText = (pair) => JSON.stringify({ v: 1, pair });

/** The pair a page kept, or null when there is none, it cannot be read or it is over. */
export function keptPair(text, nowMs) {
  try {
    const { v, pair } = JSON.parse(text);
    const whole = v === 1 && [pair.arrive, pair.leave, pair.walk, pair.at.lat, pair.at.lng].every(Number.isFinite) && [pair.mine.trip, pair.theirs.trip, pair.at.stopId, pair.to.stopId, pair.mine.route, pair.theirs.route, pair.at.stopName].every((s) => typeof s === "string" && s);
    return whole && nowMs / 1000 < Math.max(pair.arrive, pair.leave) + KEPT_FOR_S ? pair : null;
  } catch {
    return null;
  }
}

// --- The card ---------------------------------------------------------------------------------

const clock = (seconds) => clockTime(seconds * 1000);
const badge = (route, look) => {
  const { color, textColor, label } = look(route);
  return `<span class="dep-badge" style="background:${color};color:${textColor}">${hubEscape(label || route)}</span>`;
};
const head = (title, sub) => `<div class="stop-card-head connect-head"><span class="stop-card-name">${hubEscape(title)}</span><span class="stop-card-sub">${sub}</span></div>`;
const note = (text) => `<p class="stop-card-note">${hubEscape(text)}</p>`;

/** "Which bus are you on?": the ones beside them. `located`: the page knows where they are. */
export function mineHtml(near, look, { located = false, problem = "" } = {}) {
  const rows = near.map(({ vehicle }) => {
    const bus = busOf(vehicle);
    const sub = [vehicle.directionName, `${vehicle.label || vehicle.id}`].filter(Boolean).join(" · ");
    return `<button type="button" class="dep-row" data-connect-mine="${hubEscape(String(vehicle.id))}">${badge(bus.route, look)}<span class="dep-dest"><span class="dep-head">${hubEscape(bus.head || `Route ${bus.route}`)}</span><span class="dep-gate">${hubEscape(sub)}</span></span></button>`;
  });
  const how = near.length ? "Or tap it on the map." : located ? "None is right beside you. Tap yours on the map." : "Tap it on the map.";
  return `${head("Which bus are you on?", how)}${problem ? note(problem) : ""}${rows.length ? `<div class="dep-list">${rows.join("")}</div>` : ""}`;
}

/** "Which one do you want to catch?": the routes ahead as buttons, then what is coming. `list` as connections() gives it; undefined while it is on its way. */
export function theirsHtml({ mine, routes = [], route = null, list, problem = "" }, look) {
  const on = `You're on the ${hubEscape(mine.route)}${mine.head ? ` to ${hubEscape(mine.head)}` : ""}.`;
  const top = head("What do you want to catch?", `${on} Pick it here or tap it on the map.`);
  const chips = routes.length > 1
    ? `<div class="connect-routes" role="group" aria-label="Routes ahead">${routes.map((r) => `<button type="button" class="connect-route" data-connect-route="${hubEscape(r)}" aria-pressed="${r === route}">${badge(r, look)}</button>`).join("")}</div>`
    : "";
  if (problem) return `${top}${chips}${note(problem)}`;
  if (list === undefined) return `${top}${chips}${note("Looking for connections…")}`;
  if (list === null) return `${top}${chips}${note("Live times aren't available right now.")}`;
  if (!list.length) return `${top}${chips}${note(route ? `RTD's live feed has no ${route} you could catch.` : "RTD's live feed has no connections ahead.")}`;
  const rows = list.flatMap((group) => {
    // One bus per line: the first there is time for, or barely not, since predictions move. A picked route shows more of its own.
    const deps = route ? group.deps.slice(0, 4) : [group.deps.find((d) => d.spare >= CLOSE_S) ?? group.deps.at(-1)];
    return deps.map((d) => {
      const { left, tone } = verdictOf(d.spare);
      return `<button type="button" class="dep-row" data-connect-trip="${hubEscape(d.trip)}">${badge(d.route, look)}<span class="dep-dest"><span class="dep-head">${hubEscape(d.head || `Route ${d.route}`)}</span><span class="dep-gate">${clock(d.time)} at ${hubEscape(d.stop.stopName || "your stop")}</span></span><span class="connect-left connect-${d.spare >= LONG_S ? "long" : tone}">${left}</span></button>`;
    });
  });
  return `${top}${chips}<div class="dep-list">${rows.join("")}</div>`;
}

const walkWords = (seconds) => (seconds >= 45 ? `${Math.max(1, Math.round(seconds / 60))} min walk` : "");

/** The pair being followed: the answer, then both buses at the stop. `next` from nextAfter; `reporting`: the other bus is on the map. */
export function watchHtml({ pair, now, next = null, reporting = true }, look) {
  const { mine, theirs, at } = pair;
  const other = `The ${theirs.route}`;
  const { text, left, tone } = verdictOf(now.spare);
  const waitMin = Math.floor((now.wait ?? 0) / 60);
  const [word, sub, colour] = {
    coming: [text, left, tone],
    there: ["You're there", waitMin ? `${other} leaves in ${waitMin} min` : `${other} is leaving now`, waitMin ? "good" : "close"],
    left: [`${other} has left`, "", "plain"],
    skipped: [now.who === "mine" ? `Your ${mine.rail ? "train" : "bus"} won't stop there` : `${other} isn't coming`, now.who === "mine" ? "RTD skips this stop" : "RTD skips this stop or canceled it", "bad"],
    unknown: ["Can't tell right now", `RTD gives no time for ${now.who === "mine" ? `your ${mine.rail ? "train" : "bus"}` : `the ${theirs.route}`}`, "plain"],
    waiting: ["Waiting for live times…", "", "plain"]
  }[now.state];
  const timed = now.state === "coming" || now.state === "there";
  const leg = (bus, what, time) => `<div class="connect-leg">${badge(bus.route, look)}<span class="connect-what">${what}</span><span class="connect-time">${time}</span></div>`;
  const walk = walkWords(pair.walk);
  const to = hubEscape(theirs.head);
  const how = [pair.to.gate && ` ${hubEscape(pair.to.gate)}`, now.state !== "there" && walk && `, ${walk}`, timed && !reporting && ", not on the map yet"].filter(Boolean).join("");
  const legs = [
    leg(mine, `${now.state === "there" ? "got" : "gets"} you to ${hubEscape(at.stopName)}`, now.state === "there" ? "" : timed ? clock(now.arrive) : "–"),
    leg(theirs, how ? `leaves${how}${to ? ` · to ${to}` : ""}` : `leaves${to ? ` for ${to}` : ""}`, timed ? clock(now.leave) : "–")
  ];
  const foot = `${next ? `<button type="button" class="stop-photo-button" data-connect-trip="${hubEscape(next.trip)}">Next ${hubEscape(theirs.route)}: ${clock(next.time)}</button>` : ""}<button type="button" class="stop-photo-button" data-connect-other>Other connections</button>`;
  return `<div class="connect-answer connect-${colour}" role="status"><span class="connect-word">${hubEscape(word)}</span>${sub ? `<span class="connect-sub">${hubEscape(sub)}</span>` : ""}</div>${legs.join("")}<div class="connect-foot">${foot}</div>`;
}
