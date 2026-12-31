// The page's side of "Will I make my connection?" (connection.mjs has the rules and the words): one card in the bottom bar's place that asks which
// bus somebody is on, then which one they want, and then follows both. Loaded by map.js when it is first asked for, never before.
//
// The times come over a small relay socket like the stop card's, open only while this card is; the pair being followed is kept on this phone
// (localStorage) so that a reload or a switch to another app does not lose it. Nothing is sent anywhere but the stop ids to the relay.
import { MAX_WATCH_IDS, nearVehicles } from "./arrival.mjs";
import { hubEscape, routeLineLatLngs } from "./display.mjs";
import { KEPT_KEY, busOf, connectingStops, connectionNow, connections, idsToWatch, keptPair, keptText, meetingOf, mineHtml, nextAfter, stopsAhead, theirsHtml, walkSeconds, watchHtml } from "./connection.mjs";
import { riderRoute } from "./departures.mjs";
import { tripOf } from "./stops.mjs";

const WAIT_MS = 12_000; // no answer for this long: say so
const REFRESH_MS = 30_000; // the bus's own stops, while the list of connections is open
const OVER_MS = 5 * 60_000; // the card goes by itself this long after the other bus has left

export function createConnectionUi(host) {
  const { map, L, card } = host;
  const body = card.querySelector(".stop-card-body");
  const layer = L.layerGroup().addTo(map); // both routes' lines up to the stop, and the ring at the stop
  let view = null; // null, or { stage: "mine" | "theirs" | "watch", ... }
  let stops = null; // stops.json, decoded
  let feed = null;
  let refreshTimer = null;

  const vehicleOn = (trip) => host.vehicles().find((v) => v.tripId != null && String(v.tripId) === trip) ?? null;
  const now = () => Date.now();
  const bus = (vehicle) => busOf(vehicle, { rail: host.isRail(vehicle.routeId) });

  // --- The three stages ---------------------------------------------------------------

  /** `vehicle`: the bus they are on, or none to ask which one it is. */
  function start(vehicle = null) {
    if (vehicle) return startTheirs(bus(vehicle));
    set({ stage: "mine", problem: "" });
    const person = host.person();
    if (person && !map.getBounds().contains([person.lat, person.lng])) map.setView([person.lat, person.lng], Math.max(map.getZoom(), 15), { animate: false }); // the bus to tap is where they are
  }

  function set(next) {
    for (const trip of view?.asked ?? []) host.forgetTrip(trip);
    clearInterval(refreshTimer);
    refreshTimer = null;
    layer.clearLayers();
    feed?.stop(); // a socket of its own for each stage: an answer for the one before cannot be taken for this one's
    view = next && { asked: new Set(), message: null, ...next };
    if (view?.stage !== "watch") keep(null);
    render();
    host.changed();
  }

  function ask(trip) {
    view.asked.add(trip);
    host.requestTrip(trip);
  }

  async function startTheirs(mine) {
    const mineView = { stage: "theirs", mine, ahead: null, reach: null, route: null, wanted: null, problem: "" };
    set(mineView);
    const own = view;
    const [file, places] = await Promise.all([host.loadStops(), host.loadPlaces()]);
    if (view !== own) return;
    if (!file || !places) { view.problem = "Couldn't load RTD's stops right now."; render(); return; }
    stops = file;
    view.places = places;
    const known = host.cachedStops(mine.trip);
    if (known?.length) takeMyStops(known);
    ask(mine.trip);
    refreshTimer = setInterval(() => { if (!document.hidden) ask(mine.trip); }, REFRESH_MS);
    setTimeout(() => { if (view === own && !view.message && !view.problem) { view.late = true; render(); } }, WAIT_MS);
  }

  function takeMyStops(times) {
    view.ahead = stopsAhead(times, now());
    view.reach = connectingStops({ ahead: view.ahead, places: view.places.places, routes: view.places.routes, own: view.mine.route });
    view.problem = view.ahead.length ? "" : `RTD lists no more stops for this ${view.mine.rail ? "train" : "bus"}.`;
    syncFeed();
    render();
    tryWanted();
  }

  // The bus they want, tapped on the map: where it meets theirs is known once its stops are in.
  function want(vehicle) {
    const theirs = bus(vehicle);
    if (!theirs.trip) return say("That one has no trip, so its stops aren't known.");
    if (theirs.trip === view.mine.trip) return say("That's the one you're on. Tap the one you want to catch.");
    view.wanted = theirs;
    say(`Looking for where the ${theirs.route} meets your ${view.mine.rail ? "train" : "bus"}…`);
    ask(theirs.trip);
    tryWanted();
  }
  function say(problem) {
    view.problem = problem;
    render();
  }
  function tryWanted() {
    const theirs = view?.wanted;
    const times = theirs && host.cachedStops(theirs.trip);
    if (!times || !view.ahead) return;
    view.wanted = null;
    const meet = meetingOf(view.ahead, stopsAhead(times, now()), { closed: tripOf(stops, theirs.trip)?.closed });
    if (!meet) return say(`The ${theirs.route} doesn't come near your stops from here.`);
    follow(view.mine, { ...theirs, head: tripOf(stops, theirs.trip)?.head || theirs.head }, meet.stop, meet.to, meet.walk, Math.round((meet.to.predictedDepartureTime || meet.to.eta) / 1000));
  }

  // One picked from the list, or the next one after the one being followed.
  function pickTrip(trip) {
    if (view.stage === "watch") {
      const next = nextAfter(view.pair, view.message, now(), stops);
      if (next?.trip === trip) { const { pair } = view; follow(pair.mine, { ...pair.theirs, trip }, pair.at, pair.to, pair.walk, next.time, pair.arrive); }
      return;
    }
    const dep = list(view.route)?.flatMap((g) => g.deps).find((d) => d.trip === trip);
    if (dep) follow(view.mine, { trip, route: dep.route, head: dep.head, rail: host.isRail(dep.route) }, dep.stop, { stopId: dep.stopId, lat: dep.place.lat, lng: dep.place.lng, station: dep.place.ids.length > 2 }, dep.walk, dep.time);
  }

  function follow(mine, theirs, at, to, walk, leave, arrive = Math.round(at.eta / 1000)) {
    const pair = {
      mine, theirs, walk, arrive, leave,
      at: { stopId: at.stopId, stopName: at.stopName || "your stop", lat: at.lat, lng: at.lng },
      to: { stopId: to.stopId, lat: to.lat, lng: to.lng, station: Boolean(to.station), gate: to.gate ?? stops?.byStop.get(to.stopId)?.where.get(to.stopId) ?? "" }
    };
    watch(pair);
    fit();
  }

  function watch(pair) {
    set({ stage: "watch", pair, overAt: null });
    keep(pair);
    ask(pair.mine.trip); // for the lines, and where exactly the other one stops
    ask(pair.theirs.trip);
    drawLines();
    syncFeed();
    host.changed();
    const own = view;
    if (!stops) host.loadStops().then((file) => { if (file) { stops = file; if (view === own) render(); } }); // after a reload: for the next bus
  }

  function close() {
    if (view) set(null);
  }

  // --- What the relay says --------------------------------------------------------------

  function syncFeed() {
    const ids = !view || document.visibilityState !== "visible" ? []
      : view.stage === "watch" ? [...new Set([view.pair.at.stopId, view.pair.to.stopId])]
      : view.stage === "theirs" && view.reach ? idsToWatch(view.reach, view.route) : [];
    if (!ids.length) { feed?.stop(); return; }
    feed ??= host.createFeed((message) => {
      if (!view) return;
      view.message = message;
      render();
      host.changed();
    });
    feed.watch(ids.slice(0, MAX_WATCH_IDS));
  }
  document.addEventListener("visibilitychange", () => { syncFeed(); render(); });

  function tripReply(trip, result) {
    if (!view?.asked.has(trip)) return;
    if (view.stage === "theirs") {
      if (trip === view.mine.trip) {
        if (result.stops?.length) takeMyStops(result.stops);
        else if (!view.ahead) say(result.error ? "Couldn't load your stops right now." : "RTD publishes no stops for this one.");
      } else if (trip === view.wanted?.trip) {
        if (result.stops?.length) tryWanted();
        else { view.wanted = null; say("Couldn't load that one's stops right now."); }
      }
      return;
    }
    host.forgetTrip(trip); // once is enough: from here on the times come from the stops
    view.asked.delete(trip);
    if (!result.stops?.length) return;
    const { pair } = view;
    if (trip === pair.theirs.trip) {
      const to = result.stops.find((s) => s.stopId === pair.to.stopId && Number.isFinite(s.lat) && Number.isFinite(s.lng));
      if (to) { pair.to = { ...pair.to, lat: to.lat, lng: to.lng }; pair.walk = walkSeconds(pair.at, pair.to); keep(pair); render(); }
    }
    drawLines();
  }

  const list = (route) => connections({ reach: view.reach, message: view.message, nowMs: now(), stops, trip: view.mine.trip, route, liveTrips: new Set(host.vehicles().filter((v) => v.tripId && !v.positionUncertain).map((v) => String(v.tripId))) });

  // --- The card ---------------------------------------------------------------------------

  function html() {
    if (view.stage === "mine") {
      const person = host.person();
      return mineHtml(nearVehicles(host.vehicles(), person, now()), host.look, { located: Boolean(person), problem: view.problem });
    }
    if (view.stage === "theirs") {
      const { mine, route, reach, message, late } = view;
      const found = reach && message ? list(route) : late ? null : undefined;
      const coming = new Set((route ? [] : found ?? []).map((g) => g.route)); // a route with nothing out and nothing predicted is not offered
      for (const v of host.vehicles()) if (v.routeId) coming.add(bus(v).route);
      const routes = [...new Set((reach ?? []).map((r) => r.route))].filter((r) => coming.has(r) || r === route);
      const problem = view.problem || (reach && !reach.length ? "Nothing else stops near the stops you have left." : "");
      return theirsHtml({ mine, routes, route, list: found, problem }, host.look);
    }
    const { pair, message } = view;
    const state = connectionNow(pair, message, now());
    pair.arrive = state.arrive;
    pair.leave = state.leave;
    if (state.state === "left") view.overAt ??= now() + OVER_MS;
    else if (state.state !== "waiting") { view.overAt = null; keep(pair); }
    return watchHtml({ pair, now: state, next: state.state === "waiting" ? null : nextAfter(pair, message, now(), stops), reporting: Boolean(vehicleOn(pair.theirs.trip)) }, host.look);
  }

  function render() {
    if (view?.overAt && now() > view.overAt) return close();
    if (view) {
      const next = html();
      if (body.dataset.html !== next) { // an unchanged card is left alone, so a tap on a row is never swallowed by a redraw
        const top = body.scrollTop, side = body.querySelector(".connect-routes")?.scrollLeft ?? 0;
        body.innerHTML = next;
        body.dataset.html = next;
        body.scrollTop = top;
        const chips = body.querySelector(".connect-routes");
        if (chips) chips.scrollLeft = side;
      }
    }
    card.hidden = !view || host.covered();
  }

  card.addEventListener("click", (event) => {
    const at = event.target.closest("[data-connect-mine], [data-connect-route], [data-connect-trip], [data-connect-other]");
    if (!at || !view) return;
    const { connectMine, connectRoute, connectTrip } = at.dataset;
    if (connectMine !== undefined) {
      const vehicle = host.vehicles().find((v) => String(v.id) === connectMine);
      if (vehicle) startTheirs(bus(vehicle));
    } else if (connectRoute !== undefined) {
      chooseRoute(view.route === connectRoute ? null : connectRoute);
    } else if (connectTrip !== undefined) pickTrip(connectTrip);
    else startTheirs(view.pair.mine);
  });

  /** A vehicle tapped on the map or found by the search: true when it answers the question on the card, so its own card does not open. */
  function picked(vehicle) {
    if (!view || view.stage === "watch" || card.hidden) return false;
    if (view.stage === "theirs") want(vehicle);
    else if (bus(vehicle).trip) startTheirs(bus(vehicle));
    else say("That one has no trip, so its stops aren't known.");
    return true;
  }

  /** A route picked in the search while the card asks what they want to catch: true when it is taken as the answer, narrowing the list to it. */
  function pickedRoute(id) {
    if (view?.stage !== "theirs" || !view.reach || card.hidden) return false;
    const route = riderRoute(id);
    if (!view.reach.some((r) => r.route === route)) say(`The ${route} doesn't come near your stops from here.`);
    else chooseRoute(route);
    return true;
  }
  function chooseRoute(route) {
    view.route = route;
    view.problem = "";
    body.scrollTop = 0;
    syncFeed();
    render();
  }

  /** Something else was opened: a question nobody answered goes, a pair being followed waits behind it. */
  function giveWay() {
    if (view && view.stage !== "watch") close();
    else render();
  }

  // --- The map ----------------------------------------------------------------------------------

  function drawLines() {
    layer.clearLayers();
    const { mine, theirs, at, to } = view.pair;
    for (const [one, end] of [[mine, at], [theirs, to]]) {
      const times = host.cachedStops(one.trip) ?? [];
      const last = times.find((s) => s.stopId === end.stopId)?.stopSequence;
      const line = routeLineLatLngs(times.filter((s) => last === undefined || s.stopSequence <= last));
      if (line.length > 1) L.polyline(line, { pane: "tripStops", color: host.look(one.route).color, weight: 5, opacity: 0.8, lineCap: "round", lineJoin: "round", interactive: false, className: "trip-route-line connect-line" }).addTo(layer);
    }
    L.circleMarker([at.lat, at.lng], { pane: "tripStops", radius: 9, weight: 4, color: "#ffd83d", fillColor: "#0b0a09", fillOpacity: 1, interactive: false, className: "found-stop" })
      .bindTooltip(hubEscape(at.stopName), { className: "trip-stop-tooltip", direction: "top", offset: [0, -10], permanent: true }).addTo(layer);
  }

  // Both buses and the stop in view above the card, once per pick: after that the map is theirs to move.
  function fit() {
    const { mine, theirs, at } = view.pair;
    const points = [mine, theirs].map((one) => vehicleOn(one.trip)).filter(Boolean).map((v) => [v.lat, v.lng]);
    const under = map.getSize().y - card.getBoundingClientRect().top + map.getContainer().getBoundingClientRect().top;
    map.fitBounds(L.latLngBounds([[at.lat, at.lng], ...points]), { paddingTopLeft: [80, 90], paddingBottomRight: [90, Math.max(98, under + 24)], maxZoom: 16, animate: false });
  }

  // --- Kept over a reload --------------------------------------------------------------------------

  function keep(pair) {
    try {
      if (pair) host.storage.setItem(KEPT_KEY, keptText(pair));
      else host.storage.removeItem(KEPT_KEY);
    } catch { /* storage blocked or full: it lasts until the page is closed */ }
  }

  function restore() {
    let text = null;
    try { text = host.storage.getItem(KEPT_KEY); } catch { /* blocked */ }
    const pair = view ? null : keptPair(text, now());
    if (pair) watch(pair);
    else if (!view && text) keep(null);
  }

  return {
    start, close, picked, pickedRoute, giveWay, tripReply, render, restore,
    /** The two trips being followed, and what their badges say on the map: null while there is no pair. */
    pair: () => (view?.stage === "watch"
      ? { trips: [view.pair.mine.trip, view.pair.theirs.trip], message: view.message, deps: [{ trip: view.pair.mine.trip, stop: view.pair.at.stopId }, { trip: view.pair.theirs.trip, stop: view.pair.to.stopId }] }
      : null)
  };
}
