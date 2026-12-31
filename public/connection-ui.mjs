// The page's side of "Will I make my connection?" (connection.mjs has the rules and the words): one card in the bottom bar's place that asks which
// bus somebody is on, then which one they want, and then follows both. Loaded by map.js when it is first asked for, never before.
//
// The times come over a small relay socket like the stop card's, open only while this card is; the pair being followed is kept on this phone
// (localStorage) so that a page opened again goes on with it. Nothing is sent anywhere but the stop ids to the relay.
import { MAX_WATCH_IDS, nearVehicles } from "./arrival.mjs";
import { routeLineLatLngs } from "./display.mjs";
import { KEPT_KEY, busOf, connectingStops, connectionNow, connections, idsToWatch, keptPair, keptText, lineAhead, meetingOf, mineHtml, nextAfter, stopsAhead, theirsHtml, walkSeconds, watchHtml } from "./connection.mjs";
import { riderRoute } from "./departures.mjs";
import { tripOf } from "./stops.mjs";

const WAIT_MS = 12_000; // no answer for this long: say so
const REFRESH_MS = 30_000; // the bus's own stops, while the list of connections is open
const REDRAW_MS = 5000;
const FRAMING_MS = 700; // longer than Leaflet's own animation, which starts and ends in later frames
const MAX_ZOOM = 16; // no closer than this, however close the two are
const STOPS_AFTER_MS = 3000; // the vehicles and the times come first
const OVER_MS = 5 * 60_000; // the card goes by itself this long after the other bus has left

export function createConnectionUi(host) {
  const { map, L, card } = host;
  const body = card.querySelector(".stop-card-body");
  const layer = L.layerGroup().addTo(map); // both routes' lines up to the stop, and the ring at the stop
  let view = null; // null, or { stage: "mine" | "theirs" | "watch", ... }
  let stops = null; // stops.json, decoded
  let feed = null;
  let refreshTimer = null;
  let framingUntil = 0; // until then a move of the map is this file's own, not made by hand
  let drawn = ""; // what the lines and the ring were drawn from

  const vehicleOn = (trip) => host.vehicles().find((v) => v.tripId != null && String(v.tripId) === trip) ?? null;
  const now = () => Date.now();
  const bus = (vehicle) => busOf(vehicle, { rail: host.isRail(vehicle.routeId) });

  // --- The three stages ---------------------------------------------------------------

  /** `vehicle`: the bus they are on, or none: then it is the only one beside them that goes their way, and with none or several they are asked. */
  function start(vehicle = null) {
    if (vehicle) return startTheirs(bus(vehicle));
    const beside = nearVehicles(host.vehicles(), host.person(), now()).filter((n) => !n.against);
    if (beside.length === 1) return startTheirs(bus(beside[0].vehicle), true);
    askMine();
  }

  function askMine() {
    set({ stage: "mine", problem: "" });
    const person = host.person();
    if (person && !map.getBounds().contains([person.lat, person.lng])) map.setView([person.lat, person.lng], Math.max(map.getZoom(), 15), { animate: false }); // the bus to tap is where they are
  }

  function set(next) {
    for (const trip of view?.asked ?? []) host.forgetTrip(trip);
    clearInterval(refreshTimer);
    refreshTimer = null;
    layer.clearLayers();
    drawn = "";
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

  async function startTheirs(mine, guessed = false) {
    const mineView = { stage: "theirs", mine, guessed, ahead: null, reach: null, route: null, wanted: null, problem: "" };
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
  }

  function watch(pair) {
    set({ stage: "watch", pair, overAt: null, state: null, waitingAt: null, moved: false });
    keep(pair);
    ask(pair.mine.trip); // for the lines, and where exactly the other one stops
    ask(pair.theirs.trip);
    syncFeed();
    frame({ jump: true });
    refreshTimer = setInterval(render, REDRAW_MS); // minutes pass without a word from the relay
    const own = view;
    if (!stops) setTimeout(() => host.loadStops().then((file) => { if (file) { stops = file; if (view === own) render(); } }), STOPS_AFTER_MS); // after a reload: for the next bus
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
  // Back at the page after another app or a locked phone: new times at once, and the two buses in view again wherever the map was left.
  function back() {
    if (view?.stage === "watch" && document.visibilityState === "visible") {
      view.moved = false;
      frame({ jump: true }); // there at once, not on its way there
    }
    syncFeed();
    render();
  }
  document.addEventListener("visibilitychange", back);
  window.addEventListener("pageshow", (event) => { if (event.persisted) back(); });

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
    drawn = "";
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
      return theirsHtml({ mine, routes, route, list: found, problem, guessed: view.guessed }, host.look);
    }
    const { pair, message } = view;
    const state = connectionNow(pair, message, now());
    pair.arrive = state.arrive;
    pair.leave = state.leave;
    const waiting = state.state === "waiting";
    if (waiting) view.waitingAt ??= now();
    else { view.waitingAt = null; view.state = state.state; }
    if (state.state === "left") view.overAt ??= now() + OVER_MS;
    else if (!waiting) { view.overAt = null; keep(pair); }
    const late = waiting && now() - view.waitingAt > WAIT_MS;
    return watchHtml({ pair, now: state, next: waiting ? null : nextAfter(pair, message, now(), stops), reporting: Boolean(vehicleOn(pair.theirs.trip)), late, moved: view.moved }, host.look);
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
    const away = card.hidden;
    card.hidden = !view || host.covered();
    if (view?.stage !== "watch" || card.hidden) return;
    if (away) view.moved = false; // back from another card
    drawLines();
    frame({ jump: away });
  }

  card.addEventListener("click", (event) => {
    const at = event.target.closest("[data-connect-mine], [data-connect-route], [data-connect-trip], [data-connect-other], [data-connect-not], [data-connect-show]");
    if (!at || !view) return;
    const { connectMine, connectRoute, connectTrip } = at.dataset;
    if (connectMine !== undefined) {
      const vehicle = host.vehicles().find((v) => String(v.id) === connectMine);
      if (vehicle) startTheirs(bus(vehicle));
    } else if (connectRoute !== undefined) {
      chooseRoute(view.route === connectRoute ? null : connectRoute);
    } else if (connectTrip !== undefined) pickTrip(connectTrip);
    else if (at.dataset.connectNot !== undefined) askMine();
    else if (at.dataset.connectShow !== undefined) { view.moved = false; render(); frame({ jump: true }); }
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

  // The buses that still matter: both; once theirs has let them off, the other one alone; none after that one has left.
  const legs = () => {
    const { mine, theirs, at, to } = view.pair;
    return view.state === "left" ? [] : [...(view.state === "there" ? [] : [[mine, at]]), [theirs, to]];
  };

  // The way each bus still has to go, and a ring at the stop. Drawn again only when a bus has moved.
  function drawLines() {
    const { at } = view.pair;
    const lines = legs().map(([one, end]) => {
      const times = host.cachedStops(one.trip) ?? [];
      const last = times.find((s) => s.stopId === end.stopId)?.stopSequence;
      const vehicle = vehicleOn(one.trip);
      return { route: one.route, line: vehicle ? lineAhead(routeLineLatLngs(times.filter((s) => last === undefined || s.stopSequence <= last)), vehicle) : [] };
    });
    const next = JSON.stringify(lines);
    if (next === drawn) return;
    drawn = next;
    layer.clearLayers();
    for (const { route, line } of lines) {
      if (line.length > 1) L.polyline(line, { pane: "tripStops", color: host.look(route).color, weight: 5, opacity: 0.8, lineCap: "round", lineJoin: "round", interactive: false, className: "trip-route-line connect-line" }).addTo(layer);
    }
    L.circleMarker([at.lat, at.lng], { pane: "tripStops", radius: 9, weight: 4, color: "#ffd83d", fillColor: "#0b0a09", fillOpacity: 1, interactive: false, className: "found-stop" }).addTo(layer); // the card has its name
  }

  // The buses and the stop stay in view above the card as they move: the map follows when one is about to leave it, or when they have come so close
  // together that a whole zoom level is to be had. Moved by hand it is left alone, until "Show both" or the next visit.
  function frame({ jump = false } = {}) {
    if (view?.stage !== "watch" || view.moved || card.hidden || document.visibilityState !== "visible" || !legs().length) return;
    const { at } = view.pair;
    const points = [[at.lat, at.lng], ...legs().map(([one]) => vehicleOn(one.trip)).filter(Boolean).map((v) => [v.lat, v.lng])];
    const size = map.getSize();
    const under = map.getContainer().getBoundingClientRect().bottom - card.getBoundingClientRect().top;
    const topLeft = L.point(70, 60), bottomRight = L.point(70, Math.max(98, under + 30));
    const bounds = L.latLngBounds(points);
    if (!jump) {
      const clear = L.bounds(topLeft.subtract([30, 20]), size.subtract(bottomRight).add([30, 20]));
      const best = Math.min(MAX_ZOOM, map.getBoundsZoom(bounds, false, topLeft.add(bottomRight)));
      if (best < map.getZoom() + 1 && points.every((p) => clear.contains(map.latLngToContainerPoint(p)))) return;
    }
    framingUntil = performance.now() + FRAMING_MS;
    map.fitBounds(bounds, { paddingTopLeft: topLeft, paddingBottomRight: bottomRight, maxZoom: MAX_ZOOM, animate: jump ? false : undefined }); // undefined: a slide when it is near, else at once
  }
  const byHand = () => {
    if (view?.stage !== "watch" || view.moved || card.hidden) return;
    view.moved = true;
    render();
  };
  map.on("dragstart", byHand);
  map.on("movestart", () => { if (performance.now() > framingUntil) byHand(); }); // a pinch, the zoom and location buttons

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
    /** The trips being followed, and what their badges say on the map: null while there are none. */
    pair() {
      const on = view?.stage === "watch" ? legs() : [];
      return on.length ? { trips: on.map(([one]) => one.trip), message: view.message, deps: on.map(([one, end]) => ({ trip: one.trip, stop: end.stopId })) } : null;
    }
  };
}
