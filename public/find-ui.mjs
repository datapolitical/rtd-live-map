// The glue behind the search button's box: reads what the box is typed, shows the results (find.mjs
// decides them), and runs what a pick does. Loaded by map.js after the first vehicles are drawn, or when
// the panel is first opened, so it never delays them.
//
// The route filter itself lives in map.js (visibleVehicles is the one place the page filters vehicles),
// so the station lists, combined badges and counts all agree. This file asks map.js to set it and keeps
// what belongs to the search: the results, the chip, the route's line and the view to go back to.
import { delayBand, displayRouteId, routeLineLatLngs, routeLongName } from "./display.mjs";
import { MAX_TRIPS, buildCatalog, countOut, dataIsLive, findResults, firstPickable, outWords, resultsHtml, routeFilterFor, tripGroupKey, tripsToRequest } from "./find.mjs";
import { searchStops } from "./stops.mjs";
import { savedStopsHtml } from "./saved-stops.mjs";

// What the fit leaves clear, in pixels: the button column on the right, the bar and credit along the bottom.
const FIT_PAD_TOP_LEFT = [24, 24];
const FIT_PAD_BOTTOM_RIGHT = [64, 98];
const FIT_MAX_ZOOM = 14; // a single bus must not zoom in to street level
// Under the saved stops while nothing is typed (connection-ui.mjs does the rest).
const CONNECT_ROW = '<button type="button" class="map-find-connect" data-find="connect">On a bus? Will I make my connection? ›</button>';

export function createFindUi(host) {
  const { map, L } = host;
  const $ = (id) => document.getElementById(id);
  const input = $("map-find-input");
  const list = $("map-find-results");
  const chip = $("map-find-chip");
  const chipBadge = $("map-find-chip-badge");
  const chipCount = $("map-find-chip-count");
  const chipName = $("map-find-chip-name");
  const chipClear = $("map-find-chip-clear");

  const lineLayer = L.layerGroup().addTo(map); // the route's line: its own layer, so a bus card opening or closing leaves it alone
  const lines = new Map(); // trip group -> polyline
  const pending = new Map(); // trip id asked for -> trip group
  const taken = new Set(); // trip groups drawn or asked for: at most MAX_TRIPS per pick, never asked twice
  const failed = [];
  let asked = 0;
  let hiddenGroup = null;

  let prevView = null; // where the map was before the filter fitted it
  let movedByHand = false; // the rider panned or zoomed since the fit
  let fitting = false;
  let listHtml = "";
  let chipSig = "";

  let stops = null; // the stop file (map.js, loadStopsFile); fetched when something is typed
  let stopsLoading = false;
  let stopsFailed = false; // a saved stop was tapped and the file could not be had

  const live = () => dataIsLive(host.status());
  const counted = (vehicle) => host.counted(vehicle);

  // --- Results -----------------------------------------------------------------

  async function loadStops() {
    if (stops || stopsLoading) return;
    stopsLoading = true;
    stops = await host.loadStops(); // null offline: routes and buses still work, and the next letter typed tries again
    stopsLoading = false;
    if (host.panelOpen()) renderResults();
  }

  const find = (query) => findResults({ query, names: host.routeNames(), vehicles: host.vehicles(), counted, stops: searchStops(stops, query, map.getCenter()) });

  function renderResults() {
    const query = input.value.trim();
    let html = "";
    if (query) html = resultsHtml(find(query), { live: live(), loading: stopsLoading });
    else html = `${stopsFailed ? '<p class="map-find-none">Couldn\'t load that stop right now</p>' : ""}${savedStopsHtml(host.savedStops.list(), stops)}${CONNECT_ROW}`;
    if (html === listHtml) return; // an unchanged list is left alone, so a tap on a row is never swallowed by a redraw
    listHtml = html;
    list.innerHTML = html;
  }

  // The panel is open: with nothing typed it lists the saved stops, so the file they need is fetched now.
  function opened() {
    stopsFailed = false;
    if (input.value.trim() || host.savedStops.list().length) loadStops();
    renderResults();
  }

  function reset() {
    input.value = "";
    listHtml = "";
    list.innerHTML = "";
  }

  // Closes the panel and the keyboard: what every pick does first.
  function putAway() {
    input.blur();
    host.closePanel();
    reset();
  }

  input.addEventListener("input", () => { if (input.value.trim()) loadStops(); renderResults(); });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const row = firstPickable(find(input.value.trim()).rows);
    if (row) pick(row.type, row.type === "route" ? row.id : row.type === "stop" ? row.place.id : row.vehicleId);
  });
  list.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-find]");
    if (!button || button.disabled) return;
    pick(button.dataset.find, button.dataset.route ?? button.dataset.stop ?? button.dataset.vehicle);
  });

  function pick(type, id) {
    if (type === "route") pickRoute(id);
    else if (type === "stop") pickStop(id);
    else if (type === "connect") { putAway(); host.startConnection(); }
    else if (type === "gone") {
      host.savedStops.remove(id);
      renderResults();
      input.focus({ preventScroll: true }); // the tapped row is gone: the focus stays in the panel, so Escape still closes it
    }
    else pickBus(id);
  }

  // --- A route ---------------------------------------------------------------------

  function pickRoute(routeId) {
    if (host.takeRoute(routeId)) { putAway(); return; } // the connection's card asked which one they want
    const filter = routeFilterFor(buildCatalog(host.routeNames(), host.vehicles().filter(counted)), routeId);
    const routeVehicles = filter ? host.vehicles().filter((v) => counted(v) && filter.ids.has(displayRouteId(v))) : [];
    if (!filter || !routeVehicles.length) return; // the row said none out: nothing to show
    putAway();
    // The view to go back to is the one before the first pick; picking again after the rider moved it starts over.
    if (!host.filter() || movedByHand) prevView = { center: map.getCenter(), zoom: map.getZoom() };
    clearLines();
    host.setFilter(filter);
    renderChip();
    fit(routeVehicles);
    movedByHand = false;
    host.paint();
    syncLines();
  }

  // Fits the map to the route's vehicles, once per pick: later updates never refit.
  function fit(vehicles) {
    fitting = true; // our own zoom is not the rider's
    try {
      map.fitBounds(L.latLngBounds(vehicles.map((v) => [v.lat, v.lng])), { paddingTopLeft: FIT_PAD_TOP_LEFT, paddingBottomRight: FIT_PAD_BOTTOM_RIGHT, maxZoom: FIT_MAX_ZOOM, animate: false });
    } finally {
      fitting = false;
    }
  }
  map.on("dragstart zoomstart", () => { if (!fitting) movedByHand = true; });

  function clearFilter({ restore = true } = {}) {
    if (!host.filter()) return;
    const view = prevView;
    const moved = movedByHand;
    prevView = null;
    clearLines();
    // Back to the view they had, unless they have moved the map themselves since the fit.
    if (restore && view && !moved) {
      fitting = true;
      try { map.setView(view.center, view.zoom, { animate: false }); } finally { fitting = false; }
    }
    host.setFilter(null);
    renderChip();
  }
  chipClear.addEventListener("click", () => clearFilter());

  // --- The bar while a route is shown ------------------------------------------------------------------------

  function renderChip() {
    const filter = host.filter();
    chip.hidden = !filter;
    document.body.classList.toggle("map-filtered", Boolean(filter));
    if (!filter) { chipSig = ""; return; }
    const bands = { ontime: 0, late: 0, early: 0 };
    for (const v of host.vehicles()) if (counted(v) && filter.ids.has(displayRouteId(v)) && delayBand(v.delayMin)) bands[delayBand(v.delayMin)] += 1;
    const text = [
      outWords(countOut(host.vehicles(), counted, filter.ids), live()),
      bands.ontime && `${bands.ontime} on time`, bands.late && `${bands.late} late`, bands.early && `${bands.early} early`
    ].filter(Boolean).join(" · ");
    const name = [...filter.ids].map((id) => routeLongName(id, host.routeNames())).find(Boolean) || `Route ${filter.label}`;
    const sig = `${filter.label}|${name}|${text}`;
    if (sig === chipSig) return;
    chipSig = sig;
    chipBadge.textContent = filter.label;
    chipBadge.style.background = filter.color;
    chipBadge.style.color = filter.textColor;
    chipName.textContent = name;
    chipCount.textContent = text;
    chip.setAttribute("aria-label", `Showing route ${filter.label} only, ${text}`);
  }

  // --- The line ---------------------------------------------------------------------------

  function clearLines() {
    for (const tripId of pending.keys()) host.forgetTrip(tripId);
    pending.clear();
    taken.clear();
    failed.length = 0;
    asked = 0;
    lineLayer.clearLayers();
    lines.clear();
    hiddenGroup = null;
  }

  function drawLine(group, stops) {
    const filter = host.filter();
    const path = routeLineLatLngs(stops);
    if (!filter || path.length < 2) { failed.push(group); return; }
    // The tapped-bus line's own style (see drawTripStops in map.js), in the same pane under the vehicles.
    lines.set(group, L.polyline(path, { pane: "tripStops", color: filter.color, weight: 5, opacity: 0.8, lineCap: "round", lineJoin: "round", interactive: false, className: "trip-route-line find-route-line" }));
    showLines();
  }

  // One line per direction and headsign, asked for over the page's own trip request and kept in its cache.
  // A trip that cannot be had costs nothing but that line.
  function syncLines() {
    const filter = host.filter();
    if (!filter) return;
    const mine = host.vehicles().filter((v) => counted(v) && filter.ids.has(displayRouteId(v)));
    for (const { key, tripId } of tripsToRequest(mine, { taken, budget: MAX_TRIPS - taken.size })) {
      taken.add(key);
      const cached = host.cachedStops(tripId);
      if (cached?.length) { drawLine(key, cached); continue; }
      pending.set(tripId, key);
      asked += 1;
      host.requestTrip(tripId);
    }
  }

  function tripReply(tripId, result) {
    const group = pending.get(String(tripId));
    if (group === undefined) return;
    pending.delete(String(tripId));
    host.forgetTrip(String(tripId));
    if (result.error || !result.stops?.length) { failed.push(group); return; }
    drawLine(group, result.stops);
  }

  // While a bus of this route has its card open, the card draws its own line for that direction: the
  // route's line for the same direction steps aside so the same road is not drawn twice.
  function showLines() {
    const filter = host.filter();
    const bus = host.selectedVehicle();
    hiddenGroup = filter && bus && host.cardLineDrawn() && filter.ids.has(displayRouteId(bus)) ? tripGroupKey(bus) : null;
    for (const [group, line] of lines) {
      const want = group !== hiddenGroup;
      if (want && !lineLayer.hasLayer(line)) lineLayer.addLayer(line);
      if (!want && lineLayer.hasLayer(line)) lineLayer.removeLayer(line);
    }
  }

  // --- A bus -------------------------------------------------------------------------------

  function pickBus(vehicleId) {
    const vehicle = host.vehicles().find((v) => String(v.id) === String(vehicleId));
    if (!vehicle) return;
    putAway();
    // On another route than the one shown: that filter would hide it, so it goes first. The map is going to the bus anyway.
    const filter = host.filter();
    if (filter && !filter.ids.has(displayRouteId(vehicle))) clearFilter({ restore: false });
    host.openVehicle(vehicle);
  }

  // --- A stop --------------------------------------------------------------------------------

  async function pickStop(stopId) {
    if (!stops) { // a saved stop, tapped before the file is in
      stops = await host.loadStops();
      if (!host.panelOpen()) return;
      stopsFailed = !stops;
      renderResults();
      if (stopsFailed) input.focus({ preventScroll: true });
    }
    const place = stops?.byStop.get(String(stopId));
    if (!place) return;
    putAway();
    clearFilter({ restore: false }); // the stop's buses are of every route
    host.openStop(place, stops);
  }

  // --- Kept in step with the page ------------------------------------------------------------

  // After every drawn state or move of the map.
  function refresh() {
    renderChip();
    syncLines();
    if (!host.panelOpen()) return;
    renderResults();
  }
  // Every second, like the status message: "now" goes when the page stops showing live data.
  function tick() {
    renderChip();
    if (host.panelOpen()) renderResults();
  }

  // Read by the page checks (scripts/webkit-check.mjs).
  Object.defineProperty(window, "__find", {
    configurable: true,
    get: () => ({
      ids: [...(host.filter()?.ids ?? [])],
      asked,
      pending: pending.size,
      failed: failed.length,
      drawn: lines.size,
      shown: lineLayer.getLayers().length,
      groups: [...lines.keys()],
      hiddenGroup,
      selectedGroup: host.selectedVehicle() ? tripGroupKey(host.selectedVehicle()) : null
    })
  });

  if (host.panelOpen()) opened(); // opened, and maybe typed in, before this file arrived
  return { refresh, tick, tripReply, opened, clearFilter, selectionChanged: showLines };
}
