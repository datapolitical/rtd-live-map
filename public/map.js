// RTD Live Map: every RTD vehicle, live, fed by the RTD system map's Live relay over
// a single WebSocket. Nothing here waits on a fetch or on the browser's
// location before the first draw: the map appears at once, vehicles arrive
// with the relay's first message, and the map moves when a location arrives.
import { freeRideMapPosition, syncVehicleMarkers } from "/map-core.mjs";
import { arrivalFor, choosePlaces, decodePlaces, mayCarryBubble, pickBubbles, MAX_BUBBLES, MAX_WATCH_IDS, MIN_ZOOM as ARRIVAL_MIN_ZOOM } from "/arrival.mjs";
import { slideBadges, stackOrder, SLIDE_CAP_PX } from "/badge-slide.mjs";
import { createArrivalFeed } from "/arrival-feed.mjs";
import { createStopPhotoUi, decodePhotoList, photoFor, stopPhotoFor } from "/stop-photos.mjs";
import { createBoxClock, decodeStationTrips, groupDepartures, listHtml, nextAtStation, pickedBubbleFor, pickedCardHtml, restingHtml, stationDepartures } from "/departures.mjs";
import { decodeStops, stopCardHtml, stopDepartures } from "/stops.mjs";
import { SAVED_KEY, createSavedStops } from "/saved-stops.mjs";
import { createRelay, createTripMemory, hasPosition, parseFrame, vehicleFromRow } from "/relay.mjs";
import { SNAPSHOT_FORMAT, dataAgeSeconds, readableSnapshot, resolveSelection, snapshotStamp, vehicleReportTime, watchdogAction, withSelectedVehicle } from "/live-status.mjs";
import { targetFromDirectionName } from "/freeride.mjs";
import { offlineHelperState, retireOldWorkerWhenIdle, updateNow } from "/offline.mjs";
import { ROUTE_COLOURS } from "/routes.mjs";
import {
  cardBarHtml, cardHeadHtml as cardHeadHtmlFor, cardTripId, clockTime, displayRouteId, drawnVehicles, guessedFreeRideEnd, hubEscape, inferredRouteOf, isGuessed, isRail, isUnrouted, markerLook, routeColours, statusPill, dataOldWords,
  lightState, routeLineLatLngs, routeLongName, routeNamesFrom, toggleHub
} from "/display.mjs";

// The map (early-map.js) and this file wait for the stylesheets, so sizes are measured with the styles applied.
await window.__cssReady;

// Route colours are a module of this page (routes.mjs), so nothing is fetched to colour a badge. Route names come from the relay (see onRelayState).

// Performance marks (read by ?perf=1, see perf.mjs, and by scripts/perf-run.mjs). Each is one cheap call.
if (!performance.getEntriesByName("leaflet-ready").length) performance.mark("leaflet-ready");
let decodedOnce = false;
let decodeMs = 0; // how long the last frame took to gunzip and parse
const updateLog = (window.__updateLog = []); // one row per relay state: when, decode ms, process ms, sizes

const statusEl = document.getElementById("map-status");
const statusTextEl = document.getElementById("map-status-text");
const buildEl = document.getElementById("map-build");
const zoomEl = document.getElementById("map-zoom");

// The deploy this page came from: index.html carries "<full commit>;<ISO build time>" (scripts/build.mjs
// fills it in; "dev;" when served straight from public/).
const [BUILD_COMMIT, BUILD_TIME] = (document.querySelector('meta[name="build-info"]')?.content || "dev;").split(";");
const SHORT_COMMIT = BUILD_COMMIT.slice(0, 7) || "dev";
const BUILD_LABEL = `Copy debug info · ${SHORT_COMMIT}`;
buildEl.textContent = BUILD_LABEL;
const debugEl = document.getElementById("map-debug");
const debugTextEl = document.getElementById("map-debug-text");
let renderDebugStrip = null; // set once the map exists
let copyFlash = null; // "Copied" for a moment after a tap

function setStatus(text, state, accessibleText = text) {
  statusTextEl.textContent = text;
  statusEl.hidden = false;
  statusEl.title = accessibleText;
  statusEl.setAttribute("aria-label", accessibleText);
  if (state) statusEl.dataset.state = state;
  else delete statusEl.dataset.state;
  renderDebugStrip?.();
}

// Ticks independently of whether updates are arriving, so a stale page shows its age
// (see statusPill in display.mjs; the vehicle count is not shown).
let lastUpdateAt = null;
let lastVehicleCount = null;
let lastHiddenCount = 0;
let socketDown = false;
let needsReload = false; // the relay speaks a schema this page cannot read
let lastVehiclesAtS = null; // `vehicles.at` of the newest relay state: epoch seconds of the newest vehicle data
let relayHolding = false; // the relay's first snapshot is old and not drawn (relay.mjs onHold); `heldAtS` is its vehicle time
let heldAtS = null;
let lastDrawnCount = 0;
let httpSnapshotAt = null; // performance.now() when the snapshot fetched over HTTP was drawn (null: the socket was first, or it failed)
let firstMessageAt = null; // performance.now() of the first relay message this page saw
let socketOpenAt = null; // performance.now() when the socket opened, when this page saw it open
const PAGE_LOADED_AT = new Date();
// The last relay snapshot, kept in localStorage and drawn at once on the next open, dimmed and marked
// "Last seen ... ago" until the live snapshot replaces it. Not used when older than ten minutes.
const SNAPSHOT_KEY = "rtd-last-snapshot";
const SNAPSHOT_SAVE_EVERY_MS = 15_000;
let snapshotAt = null; // epoch ms of the snapshot on screen; null once live data replaces it
let lastSnapshotSaveAt = 0;
function ageWords(seconds) {
  return seconds < 90 ? `${Math.max(0, seconds)}s` : `${Math.round(seconds / 60)} min`;
}
function saveSnapshot(state) {
  if (!state?.vehicles?.list?.length) return;
  // Stamped with when the vehicle data was measured (the relay's `vehicles.at`), not with the save time,
  // so "Last seen" and the ten-minute limit are true even when the socket has been dead for a while.
  const t = snapshotStamp(state, Date.now());
  if (t === null) return;
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ f: SNAPSHOT_FORMAT, t, routes: state.routes ?? null, vehicles: { at: state.vehicles.at ?? 0, list: state.vehicles.list, uncertain: state.vehicles.uncertain ?? [] } }));
    lastSnapshotSaveAt = Date.now();
  } catch { /* storage full or private mode: the next open just starts without one */ }
}
const COLD_LOAD = new URLSearchParams(location.search).has("cold"); // ?cold=1: measure a load with no local help
window.__cold = COLD_LOAD;
function readSnapshot() {
  if (COLD_LOAD) return null;
  try {
    return readableSnapshot(JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || "null"), Date.now());
  } catch { return null; }
}

function renderStatus() {
  if (lastVehicleCount === null) { // nothing drawn yet: still the initial "Loading vehicles…" text, unless the relay only had old data
    if (relayHolding && !socketDown) {
      const old = Number.isFinite(heldAtS) ? dataOldWords(dataAgeSeconds(heldAtS, Date.now())) : "old";
      setStatus("Waiting for RTD…", "loading", `RTD's vehicle data is ${old}; the vehicles appear as soon as it updates`);
    }
    return;
  }
  if (needsReload) {
    const pill = statusPill({ needsReload, shown: lastVehicleCount, total: lastVehicleCount + lastHiddenCount });
    setStatus(pill.text, pill.state, pill.title);
    return;
  }
  if (snapshotAt !== null) {
    const age = ageWords(Math.round((Date.now() - snapshotAt) / 1000));
    setStatus(`Last seen ${age} ago · connecting…`, "old", `Showing vehicles as they were ${age} ago while the live data connects`);
    return;
  }
  const pill = statusPill({
    ageSeconds: lastUpdateAt === null ? NaN : (Date.now() - lastUpdateAt) / 1000,
    socketDown,
    needsReload,
    dataAge: lastVehiclesAtS === null ? NaN : dataAgeSeconds(lastVehiclesAtS, Date.now()),
    shown: lastVehicleCount,
    total: lastVehicleCount + lastHiddenCount
  });
  setStatus(pill.text, pill.state || (pill.text === "Waiting…" ? "loading" : undefined), pill.title); // no state, nothing drawn
}
// The open card's age text counts too, between frames and while the socket is down. (Defined with the card, below.)
setInterval(() => { renderStatus(); refreshOpenCardAge(); findUi?.tick(); }, 1000);

// --- Options ---------------------------------------------------------------
//
// Overnight, and to a lesser extent all day, a large share of what the feed
// reports is vehicles sitting in RTD's yards. They pile up densely enough to
// bury the map in overlapping badges, which is most of what you'd see on a
// zoomed-out map and none of what you opened it for. Platte is always folded
// into one count marker; the checkbox controls the other known facilities.
//
// The relay says which vehicles those are and at which yard (relay.mjs, atGarage and garageName).
const OPTIONS_STORAGE_KEY = "rtd-map-options";
// combineBadges: fold badges whose rendered boxes would collide into one badge
// listing the routes involved, hiding the folded-away vehicles' markers.
//
// OFF by default. Combining reads as the tidier option and is why the folding
// code exists at all, but it buys "no two badges overlap" by not drawing
// vehicles: measured downtown at z15, 34 of 94 badges drawn with it on versus
// 94 of 94 with it off. Two thirds of the vehicles simply weren't on the map,
// and a combined badge can't be tapped through to the ones it stands for.
// Crowded and complete beats tidy and missing, so the default shows everything
// and this switch turns the folding back on.
// showZoomButtons: off on phones and tablets, where people pinch; on with a mouse.
const options = { showGarageVehicles: false, combineBadges: false, colourByDelay: false, showDebugInfo: true, showZoomButtons: !(innerWidth <= 520 || matchMedia("(pointer: coarse)").matches) };
try {
  const stored = JSON.parse(localStorage.getItem(OPTIONS_STORAGE_KEY) || "{}");
  // Only known keys, so a setting renamed in a later version doesn't linger
  // in storage forever as a dead field.
  for (const key of Object.keys(options)) {
    if (typeof stored[key] === "boolean") options[key] = stored[key];
  }
} catch {
  /* private mode, corrupt value, storage disabled — defaults are fine */
}


function persistOptions() {
  try {
    localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(options));
  } catch {
    /* the setting still applies for this session; nothing else to do */
  }
}

// What the options let through (Platte's yard is always a count marker; other garages by the checkbox).
const shownByOptions = (v) => v.garageName !== "Platte" && (options.showGarageVehicles || !v.atGarage);

// The route picked in the search panel (find-ui.mjs), while one route is shown on its own:
// { ids, ... } where ids holds every id the route goes by. Held for this page session only, never saved.
// This is the one place the page filters vehicles, so the station lists, combined badges and counts all agree.
let routeFilter = null;
let findUi = null; // the search box's code, loaded after the first vehicles are drawn (see loadFind)
let findLoading = null;

function visibleVehicles(vehicles) {
  return vehicles.filter((v) => shownByOptions(v) && (!routeFilter || routeFilter.ids.has(displayRouteId(v))));
}

// The last authoritative payload, unfiltered — so toggling the checkbox
// repaints immediately off what's already in hand instead of making you wait
// out a poll to see the effect.
let lastVehiclePayload = null;
let pendingPinKey = null; // a station-box badge was tapped: draw that vehicle's marker for the tap

const optionsRoot = document.getElementById("map-options");
const optionsToggle = document.getElementById("map-options-toggle");
const optionsPanel = document.getElementById("map-options-panel");
const garageInput = document.getElementById("opt-show-garage-vehicles");
const combineInput = document.getElementById("opt-combine-badges");
const delayInput = document.getElementById("opt-colour-by-delay");

garageInput.checked = options.showGarageVehicles;
combineInput.checked = options.combineBadges;
delayInput.checked = options.colourByDelay;
const zoomInput = document.getElementById("opt-zoom-buttons");
zoomInput.checked = options.showZoomButtons;
const showZoomButtons = () => document.body.classList.toggle("map-zoom-off", !options.showZoomButtons);
showZoomButtons();
const debugInput = document.getElementById("opt-debug-info");
debugInput.checked = options.showDebugInfo;
const showDebugInfo = () => document.body.classList.toggle("map-debug-off", !options.showDebugInfo);
showDebugInfo();
debugInput.addEventListener("change", () => {
  options.showDebugInfo = debugInput.checked;
  persistOptions();
  showDebugInfo();
});
zoomInput.addEventListener("change", () => {
  options.showZoomButtons = zoomInput.checked;
  persistOptions();
  showZoomButtons();
});

optionsToggle.addEventListener("click", () => {
  const opening = optionsPanel.hidden;
  optionsPanel.hidden = !opening;
  optionsToggle.setAttribute("aria-expanded", String(opening));
});

// Tapping the map (or anywhere else) puts the panel away — on a phone it
// covers a corner of the thing you're trying to look at.
document.addEventListener("pointerdown", (e) => {
  if (optionsPanel.hidden || optionsRoot.contains(e.target)) return;
  optionsPanel.hidden = true;
  optionsToggle.setAttribute("aria-expanded", "false");
});

combineInput.addEventListener("change", () => {
  options.combineBadges = combineInput.checked;
  persistOptions();
  // Re-lay out from the markers already on the map: this only changes which
  // badges get drawn, not which vehicles are in hand, so there's nothing to
  // refetch and no reason to wait out a poll to see it.
  layOutMarkerBadges();
  applySelectionHighlight();
});

delayInput.addEventListener("change", () => {
  options.colourByDelay = delayInput.checked;
  persistOptions();
  paintVehicles();
});

garageInput.addEventListener("change", () => {
  options.showGarageVehicles = garageInput.checked;
  persistOptions();
  paintVehicles();
});

// The map opens at once: where the rider last was, or downtown the first
// time. The browser's location, when it arrives, moves it (see
// updateLiveCurrentLocation); nothing here waits for it.
const LAST_PLACE_KEY = "rtd-map-last-place";
let initialCenter = [39.7455, -104.9926];
const initialZoom = 14;
let riderMovedMap = false;
try {
  const place = JSON.parse(localStorage.getItem(LAST_PLACE_KEY) || "null");
  if (Array.isArray(place) && place.length === 2 && place.every(Number.isFinite)) initialCenter = place;
} catch {
  /* private mode or a corrupt value: start downtown */
}

function locationReading(position) {
  const { latitude, longitude, accuracy } = position.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    latLng: [latitude, longitude],
    accuracy: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null
  };
}

// early-map.js normally built the map (and started the tiles) as soon as Leaflet loaded; build it here
// only if that script did not run.
const map = window.__earlyMap || L.map("map", {
  // Zooming out further would draw the whole network at once.
  minZoom: 9,
  // A pinch past the limits stops there instead of springing back.
  bounceAtZoomLimits: false
}).setView(initialCenter, initialZoom);
// Pinch zoom stays where the fingers leave it (see early-map.js).
window.__rtdZoomFeel?.(map);
if (!window.__earlyMap) performance.mark("map-created");
// The "Leaflet |" prefix is optional; the credit is only OpenStreetMap's.
map.attributionControl.setPrefix(false);

// The zoom level, shown in the settings panel: z15, or z14.5 when the zoom is fractional.
const zoomLabel = () => {
  const z = Math.round(map.getZoom() * 10) / 10;
  return `z${Number.isInteger(z) ? z : z.toFixed(1)}`;
};
const showZoom = () => { zoomEl.textContent = zoomLabel(); };
showZoom();
map.on("zoomend", showZoom);

// The strip along the bottom: zoom (one decimal, it can be fractional), short commit, and what the top message would
// say (data age or connection state). Repaints in place: text is only written when it changes, zoom at most once a frame.
renderDebugStrip = () => {
  const status = statusTextEl.textContent.replace(/ · connecting….*$/, "");
  const text = copyFlash ?? `${map.getZoom().toFixed(1)} · ${SHORT_COMMIT} · ${status}`;
  if (debugTextEl.textContent !== text) debugTextEl.textContent = text;
  // Never reach the credit: leave its width and an 8px gap.
  const credit = document.querySelector(".leaflet-control-attribution");
  if (credit) debugEl.style.maxWidth = `${Math.max(44, innerWidth - credit.offsetWidth - 3 * 8)}px`;
};
let debugFrame = 0;
map.on("zoom", () => { if (!debugFrame) debugFrame = requestAnimationFrame(() => { debugFrame = 0; renderDebugStrip(); }); });
window.addEventListener("resize", () => renderDebugStrip());

// Bus and train icons grow when zoomed in close: --bus-scale on the map container is 1 up to zoom 16, 1.5 from zoom 18 and
// in step with the zoom between (the sizes in app.css are calc() from it, so text stays a real size, not a scaled bitmap).
// One property write per zoom change, not one per marker; it follows a pinch frame by frame, so nothing jumps when the fingers lift.
const BUS_GROW_FROM_ZOOM = 16, BUS_GROW_TO_ZOOM = 18, BUS_MAX_SCALE = 1.5;
let busScale = 1;
function applyBusScale(zoom = map.getZoom()) {
  const t = Math.min(1, Math.max(0, (zoom - BUS_GROW_FROM_ZOOM) / (BUS_GROW_TO_ZOOM - BUS_GROW_FROM_ZOOM)));
  const next = Math.round((1 + (BUS_MAX_SCALE - 1) * t) * 1000) / 1000;
  if (next === busScale && map.getContainer().style.getPropertyValue("--bus-scale")) return;
  busScale = next;
  map.getContainer().style.setProperty("--bus-scale", String(next));
}
map.on("zoom", () => applyBusScale());
map.on("zoomanim", (event) => applyBusScale(event.zoom)); // a button or double tap: the target size at once, not a jump at the end
applyBusScale();
renderDebugStrip();

// Keep the last location we know about so the locate control can return to
// the same place. A click may refresh this with a newer browser fix.
let lastKnownLocation = [...initialCenter];
const currentLocationIcon = L.divIcon({
  className: "current-location-icon",
  html: '<span class="current-location-marker" role="img" aria-label="Your current location"><span class="current-location-ripple" aria-hidden="true"></span><span class="current-location-dot" aria-hidden="true"></span></span>',
  iconSize: [44, 44],
  iconAnchor: [22, 22]
});
let currentLocationMarker = null;
let currentLocationAccuracyLayer = null;

function showCurrentLocationAccuracy(latLng, accuracy) {
  if (!Number.isFinite(accuracy) || accuracy <= 0) {
    currentLocationAccuracyLayer?.remove();
    currentLocationAccuracyLayer = null;
    return;
  }
  if (currentLocationAccuracyLayer) {
    currentLocationAccuracyLayer.setLatLng(latLng);
    currentLocationAccuracyLayer.setRadius(accuracy);
    return;
  }
  currentLocationAccuracyLayer = L.circle(latLng, {
    className: "current-location-accuracy",
    radius: accuracy,
    color: "#0a84ff",
    weight: 1.25,
    opacity: 0.42,
    fillColor: "#0a84ff",
    fillOpacity: 0.1,
    interactive: false
  }).addTo(map);
}

// A location fix is meaningful in its own right: retain an Apple Maps-style
// blue dot and its real accuracy area after the user pans away, rather than
// only using the coordinate to choose an initial center or locate response.
function showCurrentLocationMarker(location) {
  if (!location?.latLng) return;
  const { latLng, accuracy } = location;
  showCurrentLocationAccuracy(latLng, accuracy);
  if (currentLocationMarker) {
    currentLocationMarker.setLatLng(latLng);
    return;
  }
  currentLocationMarker = L.marker(latLng, {
    icon: currentLocationIcon,
    interactive: false,
    keyboard: false,
    title: "Your current location",
    zIndexOffset: 10_000
  }).addTo(map);
}


// The initial getCurrentPosition() above lets the map choose a sensible first
// view without delaying its first paint. Keep a visible-page, high-accuracy
// watch after that so the blue dot stays live as the person moves, but never
// chase it with the map viewport — panning away should stay put until the
// rider explicitly uses the locate control.
let liveLocationWatchId = null;
let personFix = null; // the person's own position once the browser has given one (not the map's starting view)
let personWay = {}; // { heading, speed } as the phone gives them while it moves
let hasCenteredOnBrowserLocation = false;
function updateLiveCurrentLocation(position) {
  const location = locationReading(position);
  if (!location) return;
  lastKnownLocation = [...location.latLng];
  personFix = [...location.latLng];
  personAcc = location.accuracy;
  personWay = { heading: position.coords.heading ?? NaN, speed: position.coords.speed ?? NaN };
  showCurrentLocationMarker(location);
  syncArrivals();
  updateAtStation();
  // If the first fix arrived after the short initial-location timeout, make
  // it visible once. After that, preserve the rider's chosen map viewport.
  if (!hasCenteredOnBrowserLocation) {
    hasCenteredOnBrowserLocation = true;
    try {
      localStorage.setItem(LAST_PLACE_KEY, JSON.stringify(lastKnownLocation));
    } catch {
      /* the map still moves; the next visit just starts downtown */
    }
    if (!riderMovedMap && !connectKept && !connectUi?.pair()) map.setView(lastKnownLocation, Math.max(map.getZoom(), 15), { animate: false }); // a connection being followed keeps the view
  }
}

function startLiveLocationTracking() {
  if (liveLocationWatchId !== null || typeof navigator.geolocation?.watchPosition !== "function") return;
  liveLocationWatchId = navigator.geolocation.watchPosition(
    updateLiveCurrentLocation,
    () => {}, // A temporary lost fix should leave the last known marker visible.
    { enableHighAccuracy: true, timeout: 30_000, maximumAge: 10_000 }
  );
}

function stopLiveLocationTracking() {
  if (liveLocationWatchId === null) return;
  navigator.geolocation?.clearWatch(liveLocationWatchId);
  liveLocationWatchId = null;
}

function syncLiveLocationTracking() {
  if (document.visibilityState === "visible") startLiveLocationTracking();
  else stopLiveLocationTracking();
}

document.addEventListener("visibilitychange", syncLiveLocationTracking);
window.addEventListener("pagehide", stopLiveLocationTracking);
window.addEventListener("pageshow", syncLiveLocationTracking);
syncLiveLocationTracking();

// A quick, low-power reading (a fix from the last few minutes answers at once)
// so the map can move to the rider without waiting for the high-accuracy watch.
navigator.geolocation?.getCurrentPosition?.(
  updateLiveCurrentLocation,
  () => {}, // denied or unavailable: the map stays where it opened
  { enableHighAccuracy: false, timeout: 5000, maximumAge: 300_000 }
);

function finishLocate(button) {
  button.disabled = false;
  button.classList.remove("is-loading");
}

function recenterOnCurrentLocation(button) {
  if (button.disabled) return;
  const fallback = [...lastKnownLocation];
  const zoom = Math.max(map.getZoom(), 15);
  if (!navigator.geolocation) {
    map.setView(fallback, zoom, { animate: true });
    return;
  }
  button.disabled = true;
  button.classList.add("is-loading");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const location = locationReading(position);
      if (!location) {
        map.setView(fallback, zoom, { animate: true });
        finishLocate(button);
        return;
      }
      lastKnownLocation = [...location.latLng];
      personFix = [...location.latLng];
      personAcc = location.accuracy;
      hasCenteredOnBrowserLocation = true;
      showCurrentLocationMarker(location);
      map.setView(lastKnownLocation, zoom, { animate: true });
      finishLocate(button);
    },
    () => {
      map.setView(fallback, zoom, { animate: true });
      finishLocate(button);
    },
    { enableHighAccuracy: false, timeout: 8_000, maximumAge: 30_000 }
  );
}

// The buttons sit in the lower right, just above the bar, where a thumb reaches: search, locate,
// settings from the top. Leaflet stacks a bottom corner upward, so they are added in reverse.
// The gear's element stays the one in index.html (its panel and checkboxes are wired by id).
{
  const gearControl = L.control({ position: "bottomright" });
  gearControl.onAdd = () => {
    const container = document.getElementById("map-options");
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.disableScrollPropagation(container);
    return container;
  };
  gearControl.addTo(map);
}

{
  const locationControl = L.control({ position: "bottomright" });
  locationControl.onAdd = () => {
    const container = L.DomUtil.create("div", "leaflet-bar leaflet-control map-location-control");
    const button = L.DomUtil.create("button", "map-location-button", container);
    button.type = "button";
    button.title = "Return to current location";
    button.setAttribute("aria-label", "Return to current location");
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="5.25"></circle><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"></path></svg>`;
    button.addEventListener("click", () => recenterOnCurrentLocation(button));
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.disableScrollPropagation(container);
    return container;
  };
  locationControl.addTo(map);
}

// iOS Safari does not reliably synthesize Leaflet's `dblclick` event for a
// two-finger-independent double tap. Use the touch stream directly on touch
// devices, and disable Leaflet's parallel handler so one gesture cannot zoom
// twice. Desktop double-click behavior remains Leaflet's default.
const TOUCH_DEVICE = (navigator.maxTouchPoints > 0 || "ontouchstart" in window);
if (TOUCH_DEVICE) {
  map.doubleClickZoom.disable();
  let touchStart = null;
  let touchMoved = false;
  let lastTouchTap = null;
  const mapContainer = map.getContainer();
  mapContainer.addEventListener("touchstart", (event) => {
    if (event.target?.closest?.(".leaflet-control")) {
      touchStart = null;
      touchMoved = true;
      lastTouchTap = null;
      return;
    }
    if (event.touches.length !== 1) {
      touchStart = null;
      touchMoved = true;
      lastTouchTap = null;
      return;
    }
    const touch = event.touches[0];
    touchStart = { x: touch.clientX, y: touch.clientY };
    touchMoved = false;
  }, { passive: true, capture: true });
  mapContainer.addEventListener("touchmove", (event) => {
    if (!touchStart || event.touches.length !== 1) return;
    const touch = event.touches[0];
    touchMoved ||= Math.hypot(touch.clientX - touchStart.x, touch.clientY - touchStart.y) > 12;
  }, { passive: true, capture: true });
  mapContainer.addEventListener("touchend", (event) => {
    const touch = event.changedTouches[0];
    if (event.target?.closest?.(".leaflet-control") || touch?.target?.closest?.(".leaflet-control")) {
      touchStart = null;
      lastTouchTap = null;
      return;
    }
    if (!touch || touchMoved || event.changedTouches.length !== 1) {
      touchStart = null;
      lastTouchTap = null;
      return;
    }
    const now = performance.now();
    const point = mapContainer.getBoundingClientRect();
    const x = touch.clientX - point.left;
    const y = touch.clientY - point.top;
    const isDoubleTap = lastTouchTap && now - lastTouchTap.at <= DOUBLE_TAP_WINDOW_MS && Math.hypot(x - lastTouchTap.x, y - lastTouchTap.y) <= 28;
    if (isDoubleTap) {
      // An array is interpreted by Leaflet as a LatLng, not a container
      // point. Passing [screenX, screenY] here sent the map to a nonsensical
      // latitude/longitude on iOS. Use an explicit pixel point.
      map.setZoomAround(L.point(x, y), map.getZoom() + (map.options.zoomDelta || 1));
      lastTouchTap = null;
      suppressNextMarkerTapUntil = now + 450;
    } else {
      lastTouchTap = { x, y, at: now };
    }
    touchStart = null;
  }, { passive: true, capture: true });
}

// Dynamic browser bars can change a phone's visible viewport without a
// conventional window resize. The CSS page uses `dvh` to follow that space;
// Leaflet still needs to be told that its container changed so its tiles and
// bottom controls use the same new edge.
let viewportSyncFrame = null;
function syncMapViewport() {
  if (viewportSyncFrame !== null) return;
  viewportSyncFrame = requestAnimationFrame(() => {
    viewportSyncFrame = null;
    map.invalidateSize();
    renderStatus();
  });
}

window.addEventListener("resize", syncMapViewport);
window.visualViewport?.addEventListener("resize", syncMapViewport);

// Exposed for the UX/smoke tests (test/map.ux.mjs), which need to drive
// zoom and read bounds. Also handy from a browser console when debugging.
window.__leafletMap = map;

if (!window.__earlyMap) {
  window.__rtdTiles(L, map).once("tileload", () => performance.mark("first-tile")).once("load", () => performance.mark("tiles-loaded"));
}
// The font stylesheet is off until the first vehicles are drawn (it would share the link with Leaflet).
let fontsOn = false;
function loadFonts() {
  if (fontsOn) return;
  fontsOn = true;
  const sheet = document.getElementById("fonts-css");
  if (sheet) sheet.media = "all";
  document.fonts?.load('400 14px "Noto Sans"').then(() => performance.mark("font-ready"), () => {});
}
// The font file is 35 KB and would share the link with the map's tiles: start it once the first view's tiles are in.
{
  let waited = 0;
  const waitForTiles = setInterval(() => {
    waited += 250;
    if (performance.getEntriesByName("tiles-loaded").length || waited >= 12_000) { clearInterval(waitForTiles); loadFonts(); }
  }, 250);
}

let routeNames = new Map(); // the relay's route table: names, mode, aliases
const longNameOf = (routeId) => routeLongName(routeId, routeNames);

const markers = new Map(); // vehicle id -> L.Marker
const garageMarkers = new Map(); // garage name -> aggregate L.Marker
const expandedHubs = new Set(); // hub ids tapped open; lives for the page session only
const hubMarkers = new Map(); // station id -> compact aggregate L.Marker
const hubCatchmentLayers = new Map(); // station id -> subtle boundary line
const mapHubStrip = document.getElementById("map-hub-strip");
// The station boxes' two modes (departures.mjs): away from a station the box starts as the slim line, a tap opens it to list the
// vehicles there, and it folds itself again; at Union Station or Civic Center the box lists departures and is open.
const DEPARTURE_HUBS = new Set(["union", "civic"]);
const boxClock = createBoxClock();
let stopPick = null; // a stop found by the search or picked on a bus's card, while its card is open or waits behind a bus's: { place, stops, message, departures, late }
let stopsFile = null; // /stops.json, decoded (loadStopsFile)
let connectUi = null; // "Will I make my connection?": its code, once it was asked for (loadConnect)
let connectLoading = null;
let connectKept = false; // the last visit left one being followed, and it is on its way back (restoreConnection)
const connectCardEl = document.getElementById("connect-card");
const connectRowEl = document.getElementById("vehicle-card-connect");
const connectCovered = () => Boolean(selected) || stopPick !== null || depState.picked !== null || routeFilter !== null; // another card has the bar's place
// While a connection is followed the map shows its two buses and no others. Something else picked (a stop, a route, another bus) brings the rest
// back until it is closed; the card of one of the two does not.
function connectFocus() {
  const trips = stopPick !== null || depState.picked !== null || routeFilter !== null ? null : connectUi?.pair()?.trips;
  return trips && (!selected || trips.includes(String(selected.marker?._vehicle?.tripId))) ? trips : null;
}
let connectFocused = false; // as last drawn
const depState = { at: new Map(), directory: null, loading: false, feed: null, message: null, hub: null, picked: null, unknown: 0, groups: new Map() };
let personAcc = null;

// These are the downtown transfer hubs whose vehicles routinely stack on
// the same few GPS points. When a hub is inside the current map viewport, its
// nearby vehicles are represented by one compact station marker and summary
// strip instead of painting every route badge on top of the pile-up.
const HUBS = [
  // Include the bus bays and the immediate approach lanes, not just the
  // station building's footprint, so the downtown pile-up becomes one map
  // badge instead of a halo of individual route markers.
  {
    id: "union",
    name: "Union Station",
    lat: 39.7528,
    lng: -105.0001,
    // Request padding only; the catchment polygon below decides AT status.
    queryRadiusM: 450,
    // The drawn polygon is also the source of truth for whether a vehicle is
    // actually at DUS. Keep the visual boundary and classification together.
    catchment: [
      [39.75305, -104.99980],
      [39.75315, -105.00100],
      [39.75480, -105.00325],
      [39.75570, -105.00355],
      [39.75605, -105.00280],
      [39.75525, -105.00180],
      [39.75405, -104.99980]
    ]
  },
  // Civic Center's bus bays wrap around the station plaza rather than
  // clustering at one point. Follow the actual gates and drop-off platforms
  // so a bus in any of the station lanes is classified as AT.
  {
    id: "civic",
    name: "Civic Center",
    lat: 39.7393,
    lng: -104.9902,
    queryRadiusM: 450,
    // The compact map badge reads better sitting clear of the catchment
    // outline than centered on it — markerLat/markerLng only move the drawn
    // badge (here, straight south of the catchment, under its centroid
    // longitude); lat/lng above stay put since they still anchor the query
    // radius and the in-viewport visibility check.
    markerLat: 39.7393,
    markerLng: -104.9869,
    // East side extended to cover the east curb of Lincoln St, up to the
    // north side of E 16th Ave — real street geometry from OpenStreetMap
    // (Lincoln St centerline ~-104.9861, E 16th Ave centerline ~39.74168),
    // padded to each street's far curb the same way the rest of this ring
    // already tracks real gate/platform edges rather than a center point.
    catchment: [
      [39.74043, -104.98725],
      [39.74043, -104.98622],
      [39.74043, -104.98590],
      [39.74180, -104.98590],
      [39.74180, -104.98693],
      [39.74166, -104.98738],
      [39.74118, -104.98748],
      [39.74065, -104.98736]
    ]
  },
  // A second recurring downtown pile-up. Only promote it to a station card
  // when several vehicles are actually there, so a lone passing bus does not
  // consume screen space.
  {
    id: "decatur",
    name: "Decatur-Federal",
    lat: 39.7372,
    lng: -105.0242,
    queryRadiusM: 350,
    minVehicles: 3,
    // The Decatur Federal bus gates wrap around the light-rail platform;
    // use the gate line rather than treating the station as one center pin.
    catchment: [
      [39.73680, -105.02615],
      [39.73822, -105.02620],
      [39.73835, -105.02245],
      [39.73798, -105.02220],
      [39.73710, -105.02305],
      [39.73670, -105.02450]
    ]
  }
];

function renderHubCatchments() {
  const seen = new Set();
  for (const hub of connectFocused ? [] : HUBS) { // a followed connection: its two buses and nothing else
    if (!Array.isArray(hub.catchment) || hub.catchment.length < 3) continue;
    let layer = hubCatchmentLayers.get(hub.id);
    if (!layer) {
      layer = L.polygon(hub.catchment, {
        color: "#f5a623",
        weight: 4,
        opacity: 0.9,
        fill: false,
        interactive: false,
        lineCap: "round",
        lineJoin: "round",
        dashArray: "10 7"
      }).addTo(map);
      hubCatchmentLayers.set(hub.id, layer);
    }
    seen.add(hub.id);
  }
  for (const [id, layer] of hubCatchmentLayers) {
    if (seen.has(id)) continue;
    map.removeLayer(layer);
    hubCatchmentLayers.delete(id);
  }
}

renderHubCatchments();

function hubIsVisible(hub, rows) {
  const count = [...rows.values()].reduce((total, vehicles) => total + vehicles.length, 0);
  return count >= (hub.minVehicles || 1);
}

function freeRideTarget(vehicle, preferredHub = null, preferredDirection = null) {
  // A guessed FreeRide has only the end the relay is sure of (display.mjs, guessedFreeRideEnd): not the
  // direction name, not the hub row, which are about buses RTD itself says are FreeRides.
  if (!vehicle?.routeId) return guessedFreeRideEnd(vehicle) || "unknown";
  if (preferredHub?.id === "union" || preferredHub?.id === "civic") {
    // Once a vehicle has been assigned to a station row, use that row's
    // direction rather than re-inferring from a noisy/stale bearing. An
    // outbound vehicle is headed for the other endpoint.
    if (preferredDirection === "inbound") return preferredHub.id;
    if (preferredDirection === "outbound") return preferredHub.id === "union" ? "civic" : "union";
  }
  if (vehicle?.freeRideTarget === "union" || vehicle?.freeRideTarget === "civic") return vehicle.freeRideTarget;
  // RTD supplies the FreeRide's actual service direction. It is more reliable
  // than a vehicle bearing on the downtown loop, where buses turn frequently
  // and the feed often reports a stale or zero bearing.
  // Eastbound trips end at Civic Center and westbound ones at Union Station (freeride.mjs).
  return targetFromDirectionName(vehicle?.directionName) ?? "unknown";
}

// What the open card knows from the trip's stops once they have arrived: where the
// trip ends (for a bus with no headsign) and the stop the vehicle is at or near.
function tripDetails(vehicle) {
  const times = tripStopsCache.get(vehicle.tripId)?.times;
  if (!times?.length) return { destination: "", near: "" };
  const ref = vehicle.stopRef;
  const named = ref ? times.find((t) => t.stopId === ref) : null;
  return {
    destination: times.at(-1)?.stopName || "",
    near: named?.stopName || (ref && !/^\d+$/.test(ref) ? ref : "")
  };
}

// The header is generated separately from the whole-card HTML below because
// it's the only part that changes on a background refresh, and the open card
// is patched header-only (see patchOpenCardHead). Rewriting the whole card
// instead threw away the stop list's scroll position and visibly flashed the
// card every few seconds. The words themselves are built in display.mjs.
function cardHeadHtml(vehicle) {
  return cardHeadHtmlFor(vehicle, { details: tripDetails(vehicle) });
}

function cardHtml(vehicle) {
  const tripId = cardTripId(vehicle);
  return `
    <div class="vehicle-card-head">${cardHeadHtml(vehicle)}</div>
    ${
      tripId
        ? `<div class="vehicle-card-stops" data-trip-id="${hubEscape(tripId)}">Loading upcoming stops…</div>`
        : ""
    }
  `;
}

// Replaces only the changing text of an already-open card, leaving the
// element identity — and therefore the scroll position of the stop list and
// any text selection below it — untouched. Skips entirely when nothing
// changed, which is the common case between refreshes.
function patchOpenCardHead(head) {
  paintCardBar();
  const el = cardBodyEl.querySelector(".vehicle-card-head");
  if (!el || el.innerHTML === head) return;
  el.innerHTML = head;
}

// Keyed by tripId, not vehicle id, and holding the raw stop times rather than
// rendered HTML: the list is re-rendered from these whenever it is expanded,
// a stop is picked, or a refresh lands. Re-opening a card you looked at
// seconds ago draws straight from here instead of waiting on RTD again.
const tripStopsCache = new Map(); // tripId -> { times, createdAt }
// While a card is open its list is refreshed this often, so stops the bus
// has passed drop off and the times track the predictions. One request per
// open card per interval, on top of the map's own polling — kept well
// above the server's 15s tripTimes cache.
const TRIP_STOPS_REFRESH_MS = 30_000;


// The opened card lists every remaining stop, scrolling inside the list so
// the card itself never grows past its fixed height. Each one is also drawn
// on the map as a small dot while a vehicle is picked, and tapping a stop —
// in the list or on the map — picks it out on both.

// Per open card: reset whenever a different vehicle is opened.
const stopView = {
  tripId: "",
  upcoming: [],
  all: [],
  loaded: false, // the relay has answered for this trip, with stops or without
  selectedSeq: null,
  refreshTimer: null,
};

function upcomingStops(times) {
  const now = Date.now();
  return (times || [])
    .map((t) => ({ ...t, eta: t.predictedArrivalTime || t.scheduledArrivalTime }))
    .filter((t) => t.eta && t.eta >= now)
    .sort((a, b) => a.stopSequence - b.stopSequence);
}


function stopsListHtml(upcoming) {
  if (upcoming.length === 0) return "<em>No more scheduled stops on this trip.</em>";
  const rows = upcoming
    .map((t, i) => {
      const classes = ["vehicle-card-stop-row"];
      if (i === 0) classes.push("vehicle-card-stop-next");
      if (t.stopSequence === stopView.selectedSeq) classes.push("vehicle-card-stop-selected");
      return `<button type="button" class="${classes.join(" ")}" data-stop-seq="${t.stopSequence}">
          <span class="vehicle-card-stop-name">${hubEscape(t.stopName || "Unnamed stop")}</span>
          <span class="vehicle-card-stop-time">${clockTime(t.eta)}</span>
        </button>${t.stopSequence === stopView.selectedSeq && stopsFile?.byStop.has(t.stopId) ? '<button type="button" class="vehicle-card-stop-all" data-open-stop>All arrivals here ›</button>' : ""}`;
    })
    .join("");
  // A picked stop with a photo gets "Show me the stop" beside "Back to bus" (no position or nearby-stop rule); the label
  // shortens to make room.
  const withPhoto = Boolean(pickedStopPhoto());
  const label = upcoming.length === 1 ? "Last stop" : withPhoto ? `${upcoming.length} stops` : `${upcoming.length} upcoming stops`;
  const backToBus = stopView.selectedSeq == null
    ? ""
    : '<button type="button" class="vehicle-card-back-to-bus" data-back-to-bus>Back to bus</button>';
  const showStop = withPhoto ? '<button type="button" class="stop-photo-button" data-show-stop>Show me the stop</button>' : "";
  return `<div class="vehicle-card-stops-header"><div class="vehicle-card-stops-label">${label}</div><div class="vehicle-card-stops-actions">${showStop}${backToBus}</div></div>
    <div class="vehicle-card-stops-list">${rows}</div>`;
}

// --- Info card -------------------------------------------------------------
//
// One slim bar, always in the same place: along the bottom of the screen just
// above the map credit, whichever vehicle you tap, so the map stays in view.
// Tapping the bar opens the rest (vehicle, how full, every stop) upward from
// it; tapping it again folds it. It's a plain element outside the Leaflet map
// (see `.vehicle-card` in app.css), not a Leaflet popup.
//
// That distinction is the whole point. A Leaflet popup is glued to a
// marker's latlng, so it slid around the screen every time the marker's
// position was rewritten by a poll, and Leaflet's own autoPan dragged the
// entire map whenever a re-laid-out popup would overflow. An earlier fix
// kept the popup but re-derived its latlng from a fixed screen pixel on
// every map move, zoom and marker update — that worked, but it meant
// continuously fighting the popup back to where it belonged, plus hiding
// the tip, disabling autoPan, and re-clamping whenever content resized.
// Anchoring to the document instead makes "it doesn't move" true by
// construction, and deletes all of that machinery.
//
// It also deletes a whole class of bug: there's no Leaflet-held content
// string to fall out of step with the DOM, so patching the card in place
// can't be silently reverted by a later popup.update() (which is exactly
// what used to revert freshly-loaded stops back to "Loading…").
const cardEl = document.getElementById("vehicle-card");
const cardBodyEl = document.getElementById("vehicle-card-body");
const cardCloseEl = document.getElementById("vehicle-card-close");
const cardBarEl = document.getElementById("vehicle-card-bar");
const cardSummaryEl = document.getElementById("vehicle-card-summary");

// "Show me the stop" (stop-photos.mjs): the button's row under the card's bar, shown only while updateStopPhotoButton finds
// a photo for the selected bus; the photo itself is fetched only when the button is tapped.
const stopPhotoRowEl = document.getElementById("vehicle-card-photo");
const stopPhotoOpenEl = document.getElementById("stop-photo-open");
let stopPhotoNow = null; // the photo the button would open, or null
let stopPhotoList = null; // /stop-photos.json, decoded; loaded after the first vehicles
const stopPhotoUi = createStopPhotoUi({
  root: document.getElementById("stop-photo"),
  dialog: document.getElementById("stop-photo-dialog"),
  frame: document.getElementById("stop-photo-frame"),
  img: document.getElementById("stop-photo-img"),
  caption: document.getElementById("stop-photo-caption"),
  close: document.getElementById("stop-photo-close"),
  retry: document.getElementById("stop-photo-retry"),
  fallbackFocus: () => (stopCardEl.hidden ? cardBodyEl.querySelector("[data-show-stop]") ?? cardBarEl : stopCardEl.querySelector("[data-stop-photo]"))
});

// The photo of the stop picked in the card's list or on the route line, matched by stop id; null with nothing picked or no photo.
function pickedStopPhoto() {
  const stop = stopView.selectedSeq == null ? null : stopView.upcoming.find((t) => t.stopSequence === stopView.selectedSeq);
  return stop ? photoFor(stopPhotoList, stop.stopId) : null;
}
stopPhotoOpenEl.addEventListener("click", () => {
  if (stopPhotoNow) stopPhotoUi.open(stopPhotoNow, stopPhotoOpenEl);
});

// Folded for every newly picked vehicle; tapping from one vehicle to the next leaves it as it is.
function setCardOpen(open) {
  cardEl.classList.toggle("vehicle-card-open", open);
  cardBarEl.setAttribute("aria-expanded", String(open));
}

let cardBarHtmlNow = "";
function paintCardBar() {
  const vehicle = selected?.marker?._vehicle;
  if (!vehicle) return;
  const next = upcomingStops(stopView.all)[0];
  const html = cardBarHtml(vehicle, {
    longName: longNameOf(vehicle.routeId),
    details: tripDetails(vehicle),
    next: next ? { name: next.stopName || "Unnamed stop", time: clockTime(next.eta) } : null,
    loading: Boolean(stopView.tripId) && !stopView.loaded,
    gone: selected.gone ? { seenAt: selected.seenAt } : null
  });
  if (html === cardBarHtmlNow) return;
  cardBarHtmlNow = html;
  cardSummaryEl.innerHTML = html;
}

cardBarEl.addEventListener("click", () => {
  setCardOpen(!cardEl.classList.contains("vehicle-card-open"));
  if (stopView.selectedSeq != null) scrollStopRowIntoView(stopView.selectedSeq);
  keepSelectedInView();
});

let selected = null; // { key, marker, vehicleId, seenAt, gone }: gone is true once the relay no longer lists the vehicle
let selectedRoute = ""; // the tapped bus's route: its vehicles stay lit, the rest fade
let markerSelectionCycle = null; // { entries: [{ key, marker }], latlng: where it was tapped }
let lastMarkerTap = null; // { key, at }
let suppressNextMarkerTapUntil = 0;
const DOUBLE_TAP_WINDOW_MS = 350;
// Auto-following is a convenience, not a rule: the moment you pan or zoom
// yourself you've chosen a viewport, and yanking it back on the next poll
// would be worse than losing sight of the vehicle. Re-arms on the next tap.
let followSelected = false;

// The card's own box in map-container coordinates, so keepSelectedInView can
// treat it as blocked space. Read from the live element rather than computed
// from the CSS, so it stays correct as the content changes height.
function cardRect() {
  if (cardEl.hidden) return null;
  const mapRect = map.getContainer().getBoundingClientRect();
  const rect = cardEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    left: rect.left - mapRect.left,
    top: rect.top - mapRect.top,
    right: rect.right - mapRect.left,
    bottom: rect.bottom - mapRect.top
  };
}

// The card holds still; the map is what chases the vehicle. Only pans when
// the vehicle has actually left the usable area, so a bus sitting still
// doesn't produce a twitch on every poll.
const FOLLOW_MARGIN_PX = 48;
const FOLLOW_CLEARANCE_PX = 20;
let followPanInFlight = false;
function keepSelectedInView() {
  if (!selected?.key || !followSelected) return;
  const marker = markers.get(selected.key);
  if (!marker) return;

  const size = map.getSize();
  const at = map.latLngToContainerPoint(marker.getLatLng());
  let x = Math.min(Math.max(at.x, FOLLOW_MARGIN_PX), size.x - FOLLOW_MARGIN_PX);
  let y = Math.min(Math.max(at.y, FOLLOW_MARGIN_PX), size.y - FOLLOW_MARGIN_PX);

  // On screen but behind the card is the same as not on screen. The card
  // sits at the bottom, so this lifts the vehicle clear above it.
  const card = cardRect();
  if (card && x > card.left && x < card.right && y > card.top - FOLLOW_CLEARANCE_PX) {
    y = card.top - FOLLOW_CLEARANCE_PX;
  }

  const dx = at.x - x;
  const dy = at.y - y;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
  // Suppresses the moveend-triggered refetch below: this pan is a reaction
  // to data that just landed, and it only exposes a sliver of new map.
  // Re-querying RTD for it would double the request rate for the whole time
  // you're following a vehicle, on APIs that are flaky enough already.
  followPanInFlight = true;
  map.panBy([dx, dy], { animate: true, duration: 0.35 });
}

// The card sits at the bottom of the screen rather than next to the vehicle, so
// the marker itself has to say which one is being described. Re-applied
// after every render because setIcon replaces the element and drops the
// class with it.
function applySelectionHighlight() {
  const pair = connectFocus(); // a connection being followed: both its buses stand out
  for (const [key, marker] of markers) {
    const wrap = marker.getElement()?.querySelector(".vehicle-marker-wrap");
    if (!wrap) continue;
    const paired = Boolean(pair?.includes(String(marker._vehicle?.tripId)));
    wrap.classList.toggle("vehicle-selected", key === selected?.key || paired);
    wrap.classList.toggle("vehicle-gone", key === selected?.key && Boolean(selected?.gone));
    wrap.classList.toggle("vehicle-faded", pair ? !paired : key !== selected?.key && lightState(marker._vehicle, selectedRoute) === "faded");
  }
  findUi?.selectionChanged();
}

function closeCard() {
  if (!selected) return;
  selected = null;
  selectedRoute = "";
  markerSelectionCycle = null;
  followSelected = false;
  resetStopView();
  cardEl.hidden = true;
  setCardOpen(false);
  updateStopPhotoButton();
  cardBodyEl.innerHTML = "";
  syncStopCard();
  layOutMarkerBadges();
  applySelectionHighlight();
  slideArrivalBadges(); // the bus that was held at its true position may be slid again
  paintVehicles(); // a marker drawn only for the card (a vehicle that left, or one the options hide) goes with it
}

function openCard(key, marker) {
  const vehicle = marker._vehicle;
  if (!vehicle) return;
  if (depState.picked) { depState.picked = null; syncDepartureCard(null); }
  perf.tap = Math.round(performance.now());
  perf.stops = null;
  selected = { key, marker, vehicleId: vehicle.id, seenAt: vehicleReportTime(vehicle, Date.now()) ?? Date.now(), gone: false };
  syncStopCard(); // it gives way to the bus, and comes back when the bus is closed
  selectedRoute = displayRouteId(vehicle);
  followSelected = true;
  startCardTrip(vehicle);
  loadStopPhotoList(); // for a stop picked in the card's list; needs no position (a card opens only after the first vehicles)
  const wasOpen = !cardEl.hidden;
  cardEl.hidden = false;
  cardEl.scrollTop = 0;
  if (wasOpen) for (const glow of cardEl.getAnimations?.() ?? []) glow.cancel(), glow.play(); // another vehicle: glow again
  updateStopPhotoButton();
  layOutMarkerBadges();
  applySelectionHighlight();
  slideArrivalBadges(); // the selected bus is not slid: whoever overlapped it moves, it stays at its true position
  keepSelectedInView();
}

// The card's body and stop list for a vehicle's trip: on a tap, and again when the selected bus starts its next trip.
function startCardTrip(vehicle) {
  resetStopView();
  stopView.tripId = cardTripId(vehicle);
  cardBodyEl.innerHTML = cardHtml(vehicle);
  paintCardBar();
  const cached = tripStopsCache.get(stopView.tripId);
  if (cached) showStops(stopView.tripId, cached.times);
  loadStopsIntoCard(stopView.tripId);
  if (stopView.tripId) {
    stopView.refreshTimer = setInterval(() => {
      if (!document.hidden) loadStopsIntoCard(stopView.tripId);
    }, TRIP_STOPS_REFRESH_MS);
  }
}

// What the card says about the selected vehicle now: its last frame, or "No longer reporting" once the relay dropped it.
function openCardHead(vehicle) {
  return cardHeadHtmlFor(vehicle, { details: tripDetails(vehicle), gone: selected?.gone ? { seenAt: selected.seenAt } : null });
}
function refreshOpenCardAge() {
  const vehicle = selected?.marker?._vehicle;
  if (vehicle && !cardEl.hidden) patchOpenCardHead(openCardHead(vehicle));
}

// Timings the WebKit check reads (ms since navigation start): when the first vehicle was drawn,
// when a vehicle was last tapped and when its stops were drawn. Nothing else uses them.
const perf = (window.__perf = { firstVehicle: null, tap: null, stops: null });

// --- Trip stops on the map -------------------------------------------------
//
// Small dots for every remaining stop of the open card's trip, in their own
// pane between the base map and the vehicle badges, so they never cover a
// vehicle. Clicks on them don't bubble to the map (which would close the
// card). The picked stop gets a bigger dot and a label that stays open.
map.createPane("tripStops");
map.getPane("tripStops").style.zIndex = 450;
const tripStopLayer = L.layerGroup().addTo(map);

function stopsListEl() {
  return cardBodyEl.querySelector(".vehicle-card-stops");
}

function resetStopView() {
  if (stopView.refreshTimer) clearInterval(stopView.refreshTimer);
  if (stopView.tripId) relay.forgetTrip(stopView.tripId, "card"); // the card no longer needs it; the search's lines may
  stopView.tripId = "";
  stopView.upcoming = [];
  stopView.all = [];
  stopView.loaded = false;
  stopView.selectedSeq = null;
  stopView.refreshTimer = null;
  tripStopLayer.clearLayers();
}

function selectedVehicleColor() {
  const vehicle = selected?.marker?._vehicle;
  return vehicle ? vehicleIconStyle(vehicle, false).color : "#e1bc86";
}

function drawTripStops() {
  tripStopLayer.clearLayers();
  const color = selectedVehicleColor();
  // The tapped bus's route: its trip's stops joined into a line, under the stop dots.
  const line = routeLineLatLngs(stopView.all);
  if (line.length > 1) {
    L.polyline(line, { pane: "tripStops", color, weight: 5, opacity: 0.8, lineCap: "round", lineJoin: "round", interactive: false, className: "trip-route-line" }).addTo(tripStopLayer);
  }
  for (const stop of stopView.upcoming) {
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) continue;
    const picked = stop.stopSequence === stopView.selectedSeq;
    const dot = L.circleMarker([stop.lat, stop.lng], {
      pane: "tripStops",
      radius: picked ? 9 : 4.5,
      color: picked ? "#0b0a09" : color,
      weight: picked ? 3 : 2,
      fillColor: picked ? color : "#0b0a09",
      fillOpacity: 1,
      bubblingMouseEvents: false,
      className: picked ? "trip-stop-dot trip-stop-dot-picked" : "trip-stop-dot"
    });
    dot.bindTooltip(`${hubEscape(stop.stopName || "Unnamed stop")} &middot; ${clockTime(stop.eta)}`, {
      className: "trip-stop-tooltip",
      direction: "top",
      offset: [0, picked ? -10 : -6],
      permanent: picked
    });
    dot.on("click", () => pickStop(stop.stopSequence, { fromMap: true }));
    dot.addTo(tripStopLayer);
  }
  findUi?.selectionChanged(); // the card's line is up: the search's line for the same direction steps aside
}

// Re-renders the list from stopView, keeping the list's scroll position.
function renderStopsList() {
  const el = stopsListEl();
  if (!el) return;
  const oldList = el.querySelector(".vehicle-card-stops-list");
  const scrollTop = oldList ? oldList.scrollTop : 0;
  el.innerHTML = stopsListHtml(stopView.upcoming);
  const list = el.querySelector(".vehicle-card-stops-list");
  if (list) list.scrollTop = scrollTop;
  updateStopPhotoButton(); // a picked stop takes the card's one "Show me the stop" button
}

function showStops(tripKey, times) {
  if (tripKey !== stopView.tripId) return;
  if (perf.tap != null && perf.stops == null && times?.length) perf.stops = Math.round(performance.now());
  stopView.all = times || [];
  stopView.loaded = true;
  stopView.upcoming = upcomingStops(times);
  if (stopView.selectedSeq != null && !stopView.upcoming.some((t) => t.stopSequence === stopView.selectedSeq)) {
    stopView.selectedSeq = null; // the bus has passed it
  }
  renderStopsList();
  paintCardBar();
  drawTripStops();
  keepSelectedInView(); // the stops made an open card taller; the bus must not end up behind it
}

function scrollStopRowIntoView(seq) {
  const list = stopsListEl()?.querySelector(".vehicle-card-stops-list");
  const row = list?.querySelector(`[data-stop-seq="${seq}"]`);
  if (!list || !row) return;
  const rowTop = row.offsetTop - list.offsetTop;
  const last = list.querySelector("[data-open-stop]") ?? row; // the picked stop's button, under its row
  const rowBottom = last.offsetTop - list.offsetTop + last.offsetHeight;
  if (rowTop < list.scrollTop) list.scrollTop = rowTop;
  else if (rowBottom > list.scrollTop + list.clientHeight) list.scrollTop = rowBottom - list.clientHeight;
}

// Puts a stop in the middle of the open part of the map — above the card — and
// zooms in to street level if the map is further out than that. Every pick
// lands the same way, whether or not the stop was in view. Does nothing when
// the stop is already there, or the map is already on its way to put it there.
const STOP_FOCUS_MIN_ZOOM = 15;
let stopFlight = null; // where the flight to a stop that is under way ends: { center, zoom }
map.on("moveend", () => { stopFlight = null; });
function focusStopOnMap(stop) {
  if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return;
  const size = map.getSize();
  const card = cardRect();
  const openBottom = card ? Math.max(card.top, 120) : size.y;
  // While the map is on its way to another stop, its zoom now is not the one it will have there.
  const zoom = Math.max(stopFlight?.zoom ?? map.getZoom(), STOP_FOCUS_MIN_ZOOM);
  const target = L.point(size.x / 2, openBottom / 2);
  const offset = target.subtract(size.divideBy(2));
  const center = map.unproject(map.project([stop.lat, stop.lng], zoom).subtract(offset), zoom);
  const there = stopFlight ?? { center: map.getCenter(), zoom: map.getZoom() };
  if (there.zoom === zoom && map.project(there.center, zoom).distanceTo(map.project(center, zoom)) < 1) return;
  map.flyTo(center, zoom, { duration: 0.6 });
  stopFlight = { center, zoom }; // last: starting a flight ends any other move, which says "moveend"
}

function backToBus() {
  stopView.selectedSeq = null;
  renderStopsList();
  drawTripStops();
  followSelected = true;
  keepSelectedInView();
}

// Picking a stop stops following the bus, since the map is now showing the
// stop. "Back to bus" — or picking the same stop again in the list — un-picks
// it and goes back to following the bus.
function pickStop(seq, { fromMap = false } = {}) {
  const stop = stopView.upcoming.find((t) => t.stopSequence === seq);
  if (!stop) return;
  if (stopView.selectedSeq === seq && !fromMap) {
    backToBus();
    return;
  }
  stopView.selectedSeq = seq;
  renderStopsList();
  drawTripStops();
  scrollStopRowIntoView(seq);
  followSelected = false;
  focusStopOnMap(stop);
  if (!stopsFile) {
    loadStopsFile().then(() => { // the button under the row needs to know the stop
      if (stopView.selectedSeq !== seq || !stopsListEl()) return;
      renderStopsList();
      scrollStopRowIntoView(seq);
      focusStopOnMap(stop); // the card may be taller now
    });
  }
}

// From a bus's stop to everything coming there: the stop's own card, the same one the search opens.
function openPickedStop() {
  const stop = stopView.upcoming.find((t) => t.stopSequence === stopView.selectedSeq);
  const place = stop && stopsFile?.byStop.get(stop.stopId);
  if (!place) return;
  findUi?.clearFilter({ restore: false }); // the stop's buses are of every route
  openStop(place, stopsFile);
}

cardBodyEl.addEventListener("click", (event) => {
  const showStop = event.target.closest("[data-show-stop]");
  if (showStop) {
    const photo = pickedStopPhoto();
    if (photo) stopPhotoUi.open(photo, showStop);
    return;
  }
  if (event.target.closest("[data-back-to-bus]")) {
    backToBus();
    return;
  }
  if (event.target.closest("[data-open-stop]")) {
    openPickedStop();
    return;
  }
  const row = event.target.closest("[data-stop-seq]");
  if (row) pickStop(Number(row.dataset.stopSeq));
});

// Asked over the open socket, only for the vehicle actually tapped, then again
// each TRIP_STOPS_REFRESH_MS while its card stays open. The relay answers from
// a 15-second shared cache or one RTD call.
function loadStopsIntoCard(tripId) {
  const tripKey = tripId == null ? "" : String(tripId);
  if (!tripKey) return;
  const cached = tripStopsCache.get(tripKey);
  if (cached && Date.now() - cached.createdAt < TRIP_STOPS_REFRESH_MS - 1000) return;
  relay.requestTrip(tripKey, "card");
}

function onTripReply(tripKey, result) {
  findUi?.tripReply(tripKey, result);
  if (result.stops?.length) tripStopsCache.set(tripKey, { times: result.stops, createdAt: Date.now() });
  connectUi?.tripReply(tripKey, result);
  const el = stopsListEl();
  // The card may have closed, or moved on to a different vehicle, by the time
  // the answer lands: only touch the DOM if the element is still on screen for this trip.
  const stillShowing = () => Boolean(el?.isConnected && el.dataset.tripId === tripKey && stopView.tripId === tripKey);
  if (result.error) {
    // A failed background refresh keeps the list it already has.
    if (stillShowing() && !tripStopsCache.has(tripKey)) {
      el.textContent = "Couldn't load stops right now.";
      stopView.loaded = true;
      paintCardBar();
    }
    return;
  }
  tripStopsCache.set(tripKey, { times: result.stops, createdAt: Date.now() });
  if (!stillShowing()) return;
  // Loop Extra buses and the CDOT Bustang routes have no published itinerary: an empty list is a real answer.
  if (!result.stops.length) {
    el.textContent = "No published stop itinerary for this trip.";
    stopView.loaded = true;
    paintCardBar();
    return;
  }
  showStops(tripKey, result.stops);
  const vehicle = selected?.marker?._vehicle;
  if (vehicle) {
    patchOpenCardHead(openCardHead(vehicle));
  }
}


cardCloseEl.addEventListener("click", closeCard);

// Tapping the map dismisses the card, the same gesture Leaflet's own
// closePopupOnClick used to provide. Marker clicks don't reach here —
// Leaflet stops propagation on them — so this can't fight the open.
let ignoreMapClicksUntil = 0; // set when a pick in the search panel closes it (see findHost.closePanel)
map.on("click", () => { if (performance.now() >= ignoreMapClicksUntil) closeCard(); });

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCard();
});

map.on("dragstart", () => {
  riderMovedMap = true;
  markerSelectionCycle = null;
  lastMarkerTap = null;
  followSelected = false;
});
map.on("zoomstart", () => {
  riderMovedMap = true;
  markerSelectionCycle = null;
  lastMarkerTap = null;
  followSelected = false;
});

// Most markers are route-number badges — always upright and legible — with
// a solid triangular pointer attached flush to the badge's service-direction side. FreeRide vehicles use
// endpoint-coded circles instead: white with a black border for Union Station
// and black with a white border for Civic Center.
// This is deliberately the trip's broad direction (Eastbound, Westbound,
// etc.), not the vehicle's instantaneous GPS bearing. A bus on an eastbound
// route can briefly travel north around a turn without changing what riders
// need to know.
// The Leaflet icon box is deliberately much bigger than the visible 34x34
// badge (see .vehicle-marker-wrap in map.css, absolutely centered within
// this) — Leaflet sizes a marker's clickable area to its icon box, so this
// is what gives a touch tap some forgiveness around the visually smaller
// badge, on a page meant to be used one-handed on a phone.
const ICON_BOX_PX = 90;

function serviceDirection(directionName) {
  directionName = typeof directionName === "string" ? directionName.trim().toLowerCase() : "";
  if (directionName.includes("east")) return "east";
  if (directionName.includes("west")) return "west";
  if (directionName.includes("north")) return "north";
  if (directionName.includes("south")) return "south";
  return null;
}

function vehicleServiceDirection(vehicle) {
  return serviceDirection(vehicle?.directionName);
}

function markerIcon(color, textColor, bearing, label, positionUncertain, freeRide = false, freeTarget = "union", direction = null, guessed = false) {
  const rotation = Number.isFinite(bearing) ? bearing : 0;
  const html = freeRide
    ? `
    <div class="vehicle-marker-wrap${positionUncertain ? " vehicle-uncertain" : ""}${guessed ? " vehicle-inferred" : ""}" style="--vehicle-color:${color}">
      <div class="vehicle-freeride-bearing" style="transform:rotate(${rotation}deg)">
        <div class="vehicle-freeride-marker vehicle-freeride-${freeTarget}"></div>
      </div>
    </div>
  `
    : `
    <div class="vehicle-marker-wrap${positionUncertain ? " vehicle-uncertain" : ""}${!label ? " vehicle-unassigned" : ""}${guessed ? " vehicle-inferred" : ""}${direction ? ` vehicle-direction-${direction}` : ""}" style="--vehicle-color:${color}">
      <div class="vehicle-badge-shell">
        ${direction ? '<span class="vehicle-direction-bulge" aria-hidden="true"></span>' : ""}
        <div class="vehicle-badge" style="background:${color};color:${textColor}">${hubEscape(label || "")}</div>
      </div>
    </div>
  `;
  return L.divIcon({
    className: "",
    html,
    iconSize: [ICON_BOX_PX, ICON_BOX_PX],
    iconAnchor: [ICON_BOX_PX / 2, ICON_BOX_PX / 2],
    popupAnchor: [0, -17]
  });
}

// Color/label a vehicle's own badge gets, independent of any combining
// below — factored out so the combine pass can regenerate a marker's TRUE
// single-vehicle icon when it stops sharing a pixel with anything else.
// A guessed vehicle (RTD gave no route) is drawn as what the relay thinks it is, ringed in orange
// (.vehicle-inferred); with delay colouring on, the badge takes the relay's delay band instead
// (display.mjs, markerLook). `inferred` is true for every guessed vehicle and only for them.
function vehicleIconStyle(v, byDelay = options.colourByDelay) {
  const { color, textColor, label, inferred, freeRide, freeTarget } = markerLook(v, { byDelay, freeTarget: freeRideTarget(v) });
  return { color, textColor, label, inferred, guess: inferredRouteOf(v), freeRide, freeTarget, direction: vehicleServiceDirection(v) };
}

function pointInCatchment(vehicle, hub) {
  const polygon = hub?.catchment;
  if (!Array.isArray(polygon) || polygon.length < 3 || !Number.isFinite(vehicle?.lat) || !Number.isFinite(vehicle?.lng)) return false;
  const lat = vehicle.lat;
  const lng = vehicle.lng;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [latI, lngI] = polygon[i];
    const [latJ, lngJ] = polygon[j];
    const cross = (lng - lngI) * (latJ - latI) - (lat - latI) * (lngJ - lngI);
    const onSegment = Math.abs(cross) <= 1e-10 &&
      lng >= Math.min(lngI, lngJ) && lng <= Math.max(lngI, lngJ) &&
      lat >= Math.min(latI, latJ) && lat <= Math.max(latI, latJ);
    if (onSegment) return true;
    const crosses = (latI > lat) !== (latJ > lat);
    if (crosses && lng < ((lngJ - lngI) * (lat - latI)) / (latJ - latI) + lngI) inside = !inside;
  }
  return inside;
}

function hubIsAtStation(vehicle, hub) {
  return pointInCatchment(vehicle, hub);
}

function hubAssignments(vehicles) {
  const assignments = new Map();
  const bounds = map.getBounds();
  for (const vehicle of vehicles) {
    for (const hub of HUBS) {
      if (!bounds.contains([hub.lat, hub.lng])) continue;
      if (!hubIsAtStation(vehicle, hub)) continue;
      assignments.set(vehicleKey(vehicle), { hub, direction: "station" });
      break;
    }
  }
  return assignments;
}

// A hub summary is anchored at the station center, but its catchment extends
// beyond the current viewport when the map is zoomed in or the station sits
// near an edge. Expand the vehicle request around every visible hub so the
// summary represents the complete catchment, not just the slice on screen.
function vehicleQueryBounds(viewBounds) {
  const queryBounds = L.latLngBounds(viewBounds.getSouthWest(), viewBounds.getNorthEast());
  for (const hub of HUBS) {
    if (!viewBounds.contains([hub.lat, hub.lng])) continue;
    const queryRadiusM = Number(hub.queryRadiusM);
    if (!Number.isFinite(queryRadiusM) || queryRadiusM <= 0) continue;
    const latDelta = queryRadiusM / 111_320;
    const lngDelta = queryRadiusM / (111_320 * Math.cos((hub.lat * Math.PI) / 180));
    queryBounds.extend([
      [hub.lat - latDelta, hub.lng - lngDelta],
      [hub.lat + latDelta, hub.lng + lngDelta]
    ]);
  }
  return queryBounds;
}

// Rail first (the relay's mode), then buses by route, same-route vehicles kept adjacent;
// vehicles with no route last.
function sortHubVehicles(vehicles) {
  return [...vehicles].sort((a, b) => {
    const routeA = displayRouteId(a);
    const routeB = displayRouteId(b);
    if (!routeA && !routeB) return 0;
    if (!routeA) return 1;
    if (!routeB) return -1;
    const rail = Number(isRail(routeB, routeNames)) - Number(isRail(routeA, routeNames));
    return rail || routeA.localeCompare(routeB, "en", { numeric: true });
  });
}

function hubVehicleHtml(vehicle, hub, direction) {
  const key = hubEscape(vehicleKey(vehicle));
  const { color, textColor, label, freeRide, inferred } = vehicleIconStyle(vehicle);
  const ring = inferred ? " map-hub-guessed" : "";
  if (freeRide) {
    const target = freeRideTarget(vehicle, hub, direction);
    const aria = inferred ? `Likely route FREE to ${hub?.name || target}, from schedule match` : `FreeRide vehicle to ${hub?.name || target}`;
    return `<span class="map-hub-vehicle" data-vehicle-key="${key}" aria-label="${aria}"><span class="map-hub-free vehicle-freeride-${target}${ring}"></span></span>`;
  }
  // No route to badge — a deadhead or layover sitting in the catchment. It
  // still gets an entry, as a plain dot, because the hub's count includes it
  // and a listing shorter than the number above it reads as a broken box.
  // A guessed FreeRide with no end yet is one of these until the relay is sure.
  if (!label) {
    const aria = inferred ? "Likely route FREE, from schedule match" : "Vehicle with no route given";
    return `<span class="map-hub-vehicle" data-vehicle-key="${key}" aria-label="${aria}"><span class="map-hub-unassigned${ring}"></span></span>`;
  }
  if (inferred) {
    return `<span class="map-hub-vehicle" data-vehicle-key="${key}" aria-label="Likely route ${hubEscape(label)}, from schedule match"><span class="map-hub-badge map-hub-guessed" style="background:${color};color:${textColor}">${hubEscape(label)}</span></span>`;
  }
  return `<span class="map-hub-vehicle" data-vehicle-key="${key}" aria-label="${hubEscape(label)}"><span class="map-hub-badge" style="background:${color};color:${textColor}">${hubEscape(label)}</span></span>`;
}

// Every vehicle in the row gets an entry, routed or not: this listing and the
// hub's own map badge (hubCounts) must be the same set, or Union reads "11" over
// a row of 9 badges. Unrouted ones show as a dot rather than a route label.
function hubRowsHtml(rows, hub) {
  const vehicles = sortHubVehicles(rows.get("station") || []);
  const badges = vehicles.map((vehicle) => hubVehicleHtml(vehicle, hub, "station")).join("");
  return `<div class="map-hub-vehicles">${badges || '<span class="map-hub-empty">—</span>'}</div>`;
}

function hubCounts(rows) {
  return { station: rows.get("station")?.length || 0 };
}

function hubSummaryText(counts) {
  return counts.station ? `At hub ${counts.station}` : "No vehicles";
}

function hubSummaryBadge(counts, classPrefix = "map") {
  const parts = counts.station ? `<span class="${classPrefix}-hub-summary-at">AT${counts.station}</span>` : "";
  return `<span class="${classPrefix}-hub-summary-badge" aria-label="${hubEscape(hubSummaryText(counts))}">${parts || `<span class="${classPrefix}-hub-summary-empty">0</span>`}</span>`;
}

function hubMapLabel(hub) {
  return hub.id === "union" ? "Union" : hub.id === "civic" ? "Civic" : hub.id === "decatur" ? "Decatur" : hub.name;
}

// The station boxes sit along the top. At rest every station on screen is the slim line of names, each a button (the box
// opens on a tap, and at a station it is open). While something else is
// picked (a bus, a route, the search panel) they fold to one slim line of names, each a button; the bus or route card
// stays at the bottom. A tap on a folded name, or on a station's marker, opens just that station and leaves the
// others folded, whatever else is picked. When the other thing is closed they go back to what they were (a slim line, or open at a station).
let pickedHub = null; // at rest: the station whose whole list is open, the others folded; null when all are open
let foldOpenHub = null; // while something else is picked: the one station opened from its folded name or marker
const topOther = () => Boolean(selected) || depState.picked !== null || stopPick !== null || !connectCardEl.hidden || !document.getElementById("map-find-panel")?.hidden || document.body.classList.contains("map-filtered");
const shownHub = () => (topOther() ? foldOpenHub : pickedHub); // the station whose box is open alone, if any

// Tap a station (its marker or its half of the box) to pick it: the box shows its whole list and
// the map draws its vehicles one by one. Tapping it again, or the box's close button, folds both
// back. Redraws from the payload already in hand, so nothing waits on the relay.
function tapHub(hubId) {
  boxClock.open(hubId, Date.now());
  if (topOther()) {
    const closing = foldOpenHub === hubId;
    if (foldOpenHub) expandedHubs.delete(foldOpenHub);
    foldOpenHub = closing ? null : hubId;
    if (!closing) expandedHubs.add(hubId);
  } else {
    const folding = pickedHub === hubId;
    if (folding === expandedHubs.has(hubId)) toggleHub(expandedHubs, hubId);
    pickedHub = folding ? null : hubId;
  }
  if (lastVehiclePayload) renderVehicles(lastVehiclePayload);
}

// A vehicle badge in the station bar opens that vehicle's card, the same one a tap on the map
// opens. Inside a collapsed hub the vehicle has no marker yet, so it is drawn for the tap.
function openCardFromBadge(key) {
  pendingPinKey = key;
  try {
    if (lastVehiclePayload) renderVehicles(lastVehiclePayload);
  } finally {
    pendingPinKey = null;
  }
  const marker = markers.get(key);
  if (marker) openClickedCard(key, marker, null);
}

mapHubStrip.addEventListener("click", (event) => {
  const badge = event.target.closest?.("[data-vehicle-key]");
  if (badge) {
    event.stopPropagation();
    openCardFromBadge(badge.dataset.vehicleKey);
    return;
  }
  const minimize = event.target.closest?.("[data-hub-minimize]");
  if (minimize) { event.stopPropagation(); boxClock.fold(minimize.dataset.hubMinimize); if (lastVehiclePayload) renderVehicles(lastVehiclePayload); return; }
  const unmin = event.target.closest?.("[data-hub-unmin]");
  if (unmin) { boxClock.open(unmin.dataset.hubFold, Date.now()); if (lastVehiclePayload) renderVehicles(lastVehiclePayload); return; }
  const depRow = event.target.closest?.(".dep-row");
  if (depRow) { pickDeparture(depRow.closest("[data-hub-id]")?.dataset.hubId, depRow.dataset.depKey); return; }
  const fold = event.target.closest?.("[data-hub-fold]");
  if (fold) { tapHub(fold.dataset.hubFold); return; }
  const section = event.target.closest?.("[data-hub-id]");
  if (section && (section.dataset.hubId !== shownHub() || event.target.closest("[data-hub-heading]"))) tapHub(section.dataset.hubId);
});

function renderHubMarkers(grouped, bounds) {
  const seen = new Set();
  for (const { hub, rows } of grouped.values()) {
    if (!bounds.contains([hub.lat, hub.lng]) || !hubIsVisible(hub, rows)) continue;
    const counts = hubCounts(rows);
    const expanded = expandedHubs.has(hub.id);
    const signature = `${counts.station}|${expanded ? 1 : 0}`;
    let marker = hubMarkers.get(hub.id);
    const html = `<div class="map-hub-map-marker map-hub-map-marker-${hub.id}${expanded ? " map-hub-map-marker-open" : ""}" role="button" aria-expanded="${expanded}" aria-label="${hubEscape(hub.name)}: ${hubEscape(hubSummaryText(counts))}. ${expanded ? "Tap to hide vehicles" : "Tap to show vehicles"}"><span class="map-hub-map-name">${hubEscape(hubMapLabel(hub))}</span><span class="map-hub-map-badge">${counts.station}</span></div>`;
    const markerLatLng = [hub.markerLat ?? hub.lat, hub.markerLng ?? hub.lng];
    if (!marker) {
      marker = L.marker(markerLatLng, {
        icon: L.divIcon({ className: "map-hub-map-marker-icon", html, iconSize: [1, 1], iconAnchor: [0, 0] }),
        interactive: true,
        keyboard: false,
        zIndexOffset: STATION_Z_OFFSET
      }).addTo(map);
      marker.on("click", () => tapHub(hub.id));
      marker._hubSignature = signature;
      hubMarkers.set(hub.id, marker);
    } else {
      marker.setLatLng(markerLatLng);
      if (marker._hubSignature !== signature) {
        marker.setIcon(L.divIcon({ className: "map-hub-map-marker-icon", html, iconSize: [1, 1], iconAnchor: [0, 0] }));
        marker._hubSignature = signature;
      }
    }
    seen.add(hub.id);
  }
  for (const [id, marker] of hubMarkers) {
    if (seen.has(id)) continue;
    map.removeLayer(marker);
    hubMarkers.delete(id);
  }
}

const depLook = (route) => ({ ...routeColours(route, ROUTE_COLOURS), label: route });

// What the box lists while the person is at a station: null unless they are, the stop times are fresh and the file is loaded.
function departuresView(hub) {
  if (!depState.at.get(hub.id) || !depState.directory || !depState.message || depState.hub !== hub.id) return null;
  const liveTrips = new Set();
  const inStation = new Set();
  for (const vehicle of lastVehiclePayload ?? []) {
    if (!vehicle.tripId) continue;
    liveTrips.add(vehicle.tripId);
    if (hubIsAtStation(vehicle, hub)) inStation.add(vehicle.tripId);
  }
  const result = stationDepartures({ directory: depState.directory, stopIds: depState.directory.stations[hub.id] ?? [], message: depState.message, nowMs: Date.now(), liveTrips, inStation });
  if (!result) return null;
  depState.unknown = result.unknown;
  const groups = groupDepartures(result.list);
  return { groups, list: result.list };
}

function departuresSectionHtml(hub, view, open) {
  const label = `${hubEscape(hub.name)}: departures`;
  if (open) {
    return `<section class="map-hub-section map-hub-section-dep map-hub-slot-${hubEscape(hub.id)}" data-hub-id="${hubEscape(hub.id)}" aria-label="${label}"><div class="map-hub-heading" data-hub-heading><span class="map-hub-name">${hubEscape(hub.name)}</span><span class="dep-more">tap to fold \u25B4</span></div>${listHtml(view.groups, depLook)}</section>`;
  }
  const { items, more } = restingHtml(view.groups, depLook);
  return `<section class="map-hub-section map-hub-section-dep map-hub-slot-${hubEscape(hub.id)}" data-hub-id="${hubEscape(hub.id)}" aria-label="${label}"><div class="map-hub-heading" data-hub-heading><span class="map-hub-name">${hubEscape(hub.name)}</span>${more > 0 ? `<span class="dep-more">+${more}</span>` : ""}<button type="button" class="dep-minimize" data-hub-minimize="${hubEscape(hub.id)}" aria-label="Fold ${hubEscape(hub.name)}">\u25B4</button></div>${items}</section>`;
}

function pickDeparture(hubId, key) {
  if (!hubId || !key) return;
  closeStop();
  depState.picked = { hubId, key };
  connectUi?.giveWay();
  pickedHub = null;
  if (foldOpenHub) { expandedHubs.delete(foldOpenHub); foldOpenHub = null; }
  syncHubFold();
  if (lastVehiclePayload) renderVehicles(lastVehiclePayload);
}

function clearDeparturePick() {
  if (!depState.picked) return;
  depState.picked = null;
  syncHubFold();
  if (lastVehiclePayload) renderVehicles(lastVehiclePayload);
}

// The info box for a picked line: its gate, destination and minutes; the slim line above shows only the stations.
const departureCard = document.getElementById("departure-card");
function syncDepartureCard(group) {
  if (!group) { departureCard.hidden = true; depState.group = null; return; }
  depState.group = group;
  const html = pickedCardHtml(group, depLook);
  const body = departureCard.querySelector(".dep-card-body");
  if (body.dataset.html !== html) { body.innerHTML = html; body.dataset.html = html; }
  departureCard.hidden = false;
}
document.getElementById("departure-card-close").addEventListener("click", clearDeparturePick);

// Folds are timed from the data, not from timers per box: one timer, set to the next box due, redraws the strip.
let boxClockTimer = null;
function scheduleBoxClock() {
  clearTimeout(boxClockTimer);
  const due = boxClock.nextDue(Date.now());
  if (due === null) return;
  boxClockTimer = setTimeout(() => { if (lastVehiclePayload) renderVehicles(lastVehiclePayload); }, due + 20);
}
function touchBoxes() {
  const now = Date.now();
  for (const hub of HUBS) if (!mapHubStrip.hidden) boxClock.touch(hub.id, now);
  scheduleBoxClock();
}
mapHubStrip.addEventListener("pointerdown", touchBoxes);
mapHubStrip.addEventListener("touchstart", touchBoxes, { passive: true });
mapHubStrip.addEventListener("scroll", touchBoxes, { passive: true });
mapHubStrip.addEventListener("wheel", touchBoxes, { passive: true });

let hubStripHtml = "";
let hubStripWasOpen = false; // the last drawing had a box open
function renderHubStrip(vehicles, assignments, away = false) { // away: a connection is followed, and the stations are not shown
  const grouped = new Map(HUBS.map((hub) => [hub.id, { hub, rows: new Map() }]));
  const bounds = map.getBounds();
  for (const vehicle of vehicles) {
    const assignment = assignments.get(vehicleKey(vehicle));
    if (!assignment) continue;
    const group = grouped.get(assignment.hub.id);
    const row = group.rows.get(assignment.direction) || [];
    row.push(vehicle);
    group.rows.set(assignment.direction, row);
  }

  const sections = [];
  const nowMs = Date.now();
  const depViews = new Map(); // station id -> its departures, while the person is at that station and the feed is fresh
  for (const { hub } of grouped.values()) {
    const view = departuresView(hub);
    if (view) depViews.set(hub.id, view);
  }
  const inView = [...grouped.values()].filter(({ hub, rows }) => bounds.contains([hub.lat, hub.lng]) && (hubIsVisible(hub, rows) || depViews.has(hub.id)));
  for (const { hub } of grouped.values()) boxClock.update(hub.id, { auto: !depViews.has(hub.id) }, nowMs);
  if (!inView.some(({ hub }) => hub.id === pickedHub)) pickedHub = null; // moved away from it
  if (!inView.some(({ hub }) => hub.id === foldOpenHub)) foldOpenHub = null;
  if (depState.picked && !depViews.has(depState.picked.hubId)) depState.picked = null; // not at that station any more
  const other = topOther();
  const open = shownHub();
  for (const { hub, rows } of away ? [] : inView) {
    const foldedByOther = (other || open) && hub.id !== open;
    const minimized = boxClock.isMinimized(hub.id) && hub.id !== open;
    if (foldedByOther || minimized) {
      sections.push(`<button type="button" class="map-hub-fold" data-hub-fold="${hubEscape(hub.id)}"${foldedByOther ? "" : " data-hub-unmin"} aria-expanded="false" aria-label="${hubEscape(hub.name)}: show ${depViews.has(hub.id) ? "departures" : "vehicles"}"><span class="map-hub-fold-name">${hubEscape(hub.name)}</span><span class="map-hub-fold-arrow" aria-hidden="true">\u25BE</span></button>`);
      continue;
    }
    const dv = depViews.get(hub.id);
    if (dv) {
      sections.push(departuresSectionHtml(hub, dv, open === hub.id));
      continue;
    }
    const counts = hubCounts(rows);
    const detailHtml = hubRowsHtml(rows, hub);
    const close = open ? '<button type="button" class="vehicle-card-close" data-hub-heading aria-label="Close station">&times;</button>' : "";
    sections.push(`<section class="map-hub-section map-hub-slot-${hubEscape(hub.id)}${expandedHubs.has(hub.id) ? " map-hub-section-open" : ""}" data-hub-id="${hubEscape(hub.id)}" aria-expanded="${expandedHubs.has(hub.id)}" aria-label="${hubEscape(hub.name)}: ${hubEscape(hubSummaryText(counts))}"><div class="map-hub-heading" data-hub-heading><span class="map-hub-name">${hubEscape(hub.name)}</span><span class="map-hub-here">${counts.station}${open ? " here now" : ""}</span></div>${detailHtml}${close}</section>`);
  }
  renderHubMarkers(away ? new Map() : grouped, bounds);
  const stripHtml = sections.join("");
  if (stripHtml !== hubStripHtml) mapHubStrip.innerHTML = hubStripHtml = stripHtml; // left alone when unchanged, so a tap is never swallowed
  mapHubStrip.classList.toggle("map-hub-strip-picked", open !== null);
  // The line lights up once as an open box folds into it, never on the first paint or when another station joins it.
  const allFolded = sections.length > 0 && sections.every((html) => html.startsWith("<button"));
  mapHubStrip.classList.toggle("map-hub-strip-folded", allFolded);
  mapHubStrip.classList.toggle("map-hub-strip-folding", allFolded && (hubStripWasOpen || mapHubStrip.classList.contains("map-hub-strip-folding")));
  hubStripWasOpen = sections.length > 0 && !allFolded;
  mapHubStrip.hidden = sections.length === 0;
  syncDepartureCard(depState.picked ? depViews.get(depState.picked.hubId)?.groups.find((g) => g.key === depState.picked.key) ?? null : null);
  scheduleBoxClock();
  syncTopExtra(); // same task as the redraw, before anything is painted: the status line and search panel follow the box
}

// The box at rest wraps each station's badges onto as many rows as they need, so every vehicle in the count is visible,
// and is as tall as its tallest station needs (one row is the same height as always, --bar-height). What hangs below it
// (the "Connecting..." line, the search panel) follows the measured height through --top-extra. The height is read when the
// box is redrawn (which only happens when what it shows changed) and when its size changes (rotation, resize, fonts), and
// written only when it differs, so a data refresh that changes nothing moves nothing. No transition: the box and what
// follows it change in the same frame, and a jump never lags behind.
let topExtraPx = -1;
function syncTopExtra() {
  const shown = !mapHubStrip.hidden && getComputedStyle(mapHubStrip).display !== "none";
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--edge-gap")) || 8;
  const extra = shown ? Math.round(mapHubStrip.offsetHeight + gap) : 0;
  if (extra === topExtraPx) return;
  topExtraPx = extra;
  document.documentElement.style.setProperty("--top-extra", `${extra}px`);
  try { fitFindPanel(); } catch { /* the search panel is not set up yet */ }
}
if (window.ResizeObserver) new ResizeObserver(syncTopExtra).observe(mapHubStrip);
document.fonts?.ready.then(syncTopExtra);

// Vehicles report their true position, always — nothing here nudges a badge
// away from where it actually is. What it does instead is decide which
// badges get *drawn*: where two would visually collide, they're combined
// into one badge (listing the routes involved) sitting on one of the real
// vehicle positions, rather than both drawing on top of each other.
//
// This used to test center-to-center distance against a flat 3px, on the
// theory that only literally-coincident badges needed combining. That was
// measurably wrong, because a badge is not a point: they run 20px wide for
// "9" and 120px+ for a combined label, so two badges 30px apart never
// merged yet overlapped almost completely. Measured downtown at zoom 15:
// 34 visible badges producing 41 overlapping pairs, with the widest
// combined labels smothering everything near them. Collision is now tested
// against the actual rendered box.
//
// The box is predicted, not measured from the DOM: measuring would mean
// laying out, reading back, relabeling, and re-reading every poll — and
// relabeling changes the width, so it feeds back on itself. Canvas text
// measurement with the same font gives the same answer up front, verified
// against every rendered badge at the time of writing to within 1px.
// BADGE_FONT and BADGE_CHROME_PX must stay in step with `.vehicle-badge` in
// map.css (font shorthand; horizontal padding + border).
const BADGE_FONT = '700 11px "Noto Sans", "DIN Alternate", "Avenir Next Condensed", sans-serif';
const BADGE_CHROME_PX = 15; // 6px padding + 1.5px border, both sides
const BADGE_HEIGHT_PX = 21;
const EMPTY_BADGE_WIDTH_PX = 14; // no route to print — a small dot, not a full-height pill
const EMPTY_BADGE_HEIGHT_PX = 10;
// Breathing room, so badges don't merely fail to overlap but read as separate.
const BADGE_GAP_PX = 3;
const DIRECTION_BULGE_EXTENSION_PX = 10;
// A combined badge speaks for vehicles it isn't sitting exactly on top of,
// so cap how far that can stretch: past this, badges are left to overlap
// rather than have one claim a route from most of a block away.
const MAX_BADGE_GROUP_SPREAD_PX = 56;
// Two, not four. Four produced the 108-123px labels measured above, which
// were themselves the main source of collisions — a badge that wide is both
// unreadable and smothers its neighbours.
const MAX_COMBINED_ROUTE_LABELS = 2;

let badgeMeasureCtx = null;
function badgeSize(label) {
  if (!label) return { w: EMPTY_BADGE_WIDTH_PX, h: EMPTY_BADGE_HEIGHT_PX };
  if (!badgeMeasureCtx) {
    badgeMeasureCtx = document.createElement("canvas").getContext("2d");
    badgeMeasureCtx.font = BADGE_FONT;
  }
  return { w: badgeMeasureCtx.measureText(label).width + BADGE_CHROME_PX, h: BADGE_HEIGHT_PX };
}

// The badge is centered on the vehicle's own point (see .vehicle-badge's
// translate(-50%, -50%) in map.css), so its box straddles that point.
function badgeBox(point, label, direction = null) {
  const { w, h } = badgeSize(label);
  let halfW = (w / 2) * busScale + BADGE_GAP_PX;
  let halfH = (h / 2) * busScale + BADGE_GAP_PX;
  if (direction === "east" || direction === "west") halfW += DIRECTION_BULGE_EXTENSION_PX * busScale;
  if (direction === "north" || direction === "south") halfH += DIRECTION_BULGE_EXTENSION_PX * busScale;
  return { left: point.x - halfW, right: point.x + halfW, top: point.y - halfH, bottom: point.y + halfH };
}

// A rotated 20x12 FreeRide dart fits inside a 20px square at every bearing.
// Use that real footprint for optional collision folding instead of the much
// wider box the hidden word "FREE" would have occupied.
function vehicleMarkerBox(point, vehicle) {
  const { label, direction, freeRide } = vehicleIconStyle(vehicle);
  if (!freeRide) return badgeBox(point, label, direction);

  const half = 10 * busScale + BADGE_GAP_PX;
  return { left: point.x - half, right: point.x + half, top: point.y - half, bottom: point.y + half };
}

// The tap area of a badge carrying minutes: the box it is drawn in (measured, as offsets from the vehicle's true position,
// the slide included) with the same margin and pointer room as any badge's.
function arrivalTapBox(point, drawn, vehicle) {
  const { direction } = vehicleIconStyle(vehicle);
  const pointer = DIRECTION_BULGE_EXTENSION_PX * busScale;
  return {
    left: point.x + drawn.left - BADGE_GAP_PX - (direction === "west" ? pointer : 0),
    right: point.x + drawn.right + BADGE_GAP_PX + (direction === "east" ? pointer : 0),
    top: point.y + drawn.top - BADGE_GAP_PX - (direction === "north" ? pointer : 0),
    bottom: point.y + drawn.bottom + BADGE_GAP_PX + (direction === "south" ? pointer : 0)
  };
}

function boxesIntersect(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function combinedIconStyle(vehicles) {
  const routes = [...new Set(vehicles.map(displayRouteId).filter(Boolean))];
  if (routes.length === 0) {
    // All out-of-service — same colour as a single no-route badge, since
    // that's genuinely what this still is; ×N is the only thing a lone
    // blank badge couldn't already tell you.
    const { color, textColor } = vehicleIconStyle({ routeId: "" }, false);
    return { color, textColor, label: `×${vehicles.length}` };
  }
  if (routes.length === 1) {
    // Same route, multiple vehicles on top of each other (e.g. two buses
    // at the same stop) — it's not really "combined," so keep that route's
    // real colour rather than a generic one.
    return { ...vehicleIconStyle({ routeId: routes[0] }, false), label: routes[0] };
  }
  // Genuinely different routes sharing one pixel. Must not borrow any one
  // of their colours — that would make the badge look like it belongs to
  // that route alone.
  const shown = routes.slice(0, MAX_COMBINED_ROUTE_LABELS).join(" · ");
  const label =
    routes.length > MAX_COMBINED_ROUTE_LABELS ? `${shown} +${routes.length - MAX_COMBINED_ROUTE_LABELS}` : shown;
  return { color: "#2b2724", textColor: "#f5efe6", label };
}

function showMarkerWrap(marker) {
  const wrap = marker.getElement()?.querySelector(".vehicle-marker-wrap");
  if (wrap) wrap.style.removeProperty("display");
}
function hideMarkerWrap(marker) {
  const wrap = marker.getElement()?.querySelector(".vehicle-marker-wrap");
  if (wrap) wrap.style.display = "none";
}

function markerStackAtPoint(point, anchorMarker = null) {
  if (!point) return [];
  const entries = new Map();
  for (const [key, marker] of markers) {
    const vehicle = marker._vehicle;
    if (!vehicle) continue;
    const markerPoint = map.latLngToContainerPoint(marker.getLatLng());
    // A badge carrying minutes is wider than the number's own and may be slid off its true position: the tap area is where it is drawn.
    const drawn = marker._arrivalBox ? { x: markerPoint.x + marker._arrivalBox.dx, y: markerPoint.y + marker._arrivalBox.dy } : markerPoint;
    const box = marker._arrivalBox ? arrivalTapBox(markerPoint, marker._arrivalBox, vehicle) : vehicleMarkerBox(markerPoint, vehicle);
    if (point.x < box.left || point.x > box.right || point.y < box.top || point.y > box.bottom) continue;
    entries.set(key, { key, marker, distance: Math.hypot(drawn.x - point.x, drawn.y - point.y) });
  }

  // When badge combining is enabled, the leader still represents every
  // hidden marker in its slot. Include those members even when their own
  // small badge does not cover the exact pixel that was tapped.
  for (const member of anchorMarker?._combinedMembers || []) {
    if (!member?.key || !member.marker?._vehicle || entries.has(member.key)) continue;
    const memberPoint = map.latLngToContainerPoint(member.marker.getLatLng());
    entries.set(member.key, {
      key: member.key,
      marker: member.marker,
      distance: Math.hypot(memberPoint.x - point.x, memberPoint.y - point.y)
    });
  }

  return [...entries.values()].sort((a, b) => {
    const z = (b.marker._zOffset || 0) - (a.marker._zOffset || 0);
    return a.distance - b.distance || z || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  });
}

// Where the finger landed, in map pixels. Leaflet's own containerPoint for a marker click is the marker's centre, not
// the tap, so going by it always opened whichever vehicle was on top. A tap that misses every badge but lands in a
// marker's larger tap box counts as a tap on the nearest one; a combined badge is tapped as a whole.
function markerTapPoint(marker, event) {
  const original = event?.originalEvent;
  if (!Number.isFinite(original?.clientX) || !Number.isFinite(original?.clientY)) return event?.containerPoint ?? null;
  if (marker._combinedMembers?.length > 1) return map.latLngToContainerPoint(marker.getLatLng());
  const tap = map.mouseEventToContainerPoint(original);
  if (markerStackAtPoint(tap).length) return tap;
  let nearest = map.latLngToContainerPoint(marker.getLatLng());
  for (const other of markers.values()) {
    if (!other._vehicle) continue;
    const centre = map.latLngToContainerPoint(other.getLatLng());
    if (centre.distanceTo(tap) < nearest.distanceTo(tap)) nearest = centre;
  }
  return nearest;
}

// Tapping the same spot again steps through the vehicles stacked there. Kept as a place on the map, since opening a
// card can move the map under the finger.
const SAME_SPOT_PX = 12;
function isSameSpot(point) {
  const last = markerSelectionCycle?.latlng;
  return Boolean(point && last && map.latLngToContainerPoint(last).distanceTo(point) <= SAME_SPOT_PX);
}

function openClickedCard(key, marker, event) {
  const now = performance.now();
  if (now < suppressNextMarkerTapUntil) {
    suppressNextMarkerTapUntil = 0;
    return;
  }
  const detail = event?.originalEvent?.detail;
  const isDoubleTap = detail >= 2 || (lastMarkerTap?.key === key && now - lastMarkerTap.at <= DOUBLE_TAP_WINDOW_MS);
  lastMarkerTap = { key, at: now };
  if (isDoubleTap) return;

  let targetKey = key;
  let targetMarker = marker;
  const point = markerTapPoint(marker, event);
  const latlng = point ? map.containerPointToLatLng(point) : null;
  const hitStack = markerStackAtPoint(point, marker);
  if (selected?.key === key) {
    // The enlarged Leaflet hit box can deliver a tap to a neighbouring
    // marker when zoomed out. If another badge is actually closer to the
    // tap, treat this as a new selection instead of advancing the old stack.
    if (hitStack[0]?.key !== key && !isSameSpot(point)) {
      markerSelectionCycle = { entries: hitStack.length ? hitStack : [{ key, marker }], latlng };
      if (hitStack[0]) {
        targetKey = hitStack[0].key;
        targetMarker = hitStack[0].marker;
      }
    } else {
      const currentEntries = markerSelectionCycle?.entries?.filter((entry) => markers.get(entry.key) === entry.marker) || [];
      const stack = currentEntries.length > 1 ? currentEntries : hitStack;
      const current = stack.findIndex((entry) => entry.key === key);
      if (current >= 0 && stack.length > 1) {
        const next = stack[(current + 1) % stack.length];
        targetKey = next.key;
        targetMarker = next.marker;
      }
    }
  } else {
    const stack = hitStack;
    markerSelectionCycle = { entries: stack.length ? stack : [{ key, marker }], latlng };
    if (stack[0]) {
      targetKey = stack[0].key;
      targetMarker = stack[0].marker;
    }
  }
  if (connectUi?.picked(targetMarker._vehicle)) return; // the card at the bottom asked which bus: this tap is the answer
  openCard(targetKey, targetMarker);
}

function zoomOnMarkerDoubleClick(event) {
  if (TOUCH_DEVICE) return;
  const point = event?.containerPoint;
  if (!point) return;
  map.setZoomAround(point, map.getZoom() + (map.options.zoomDelta || 1));
  lastMarkerTap = null;
}

// Reverts a marker that was displaying a combined badge back to its own
// true single-vehicle icon — used when regrouping (a poll, a zoom) leaves
// it no longer sharing a pixel with anything.
function restoreOwnIcon(marker) {
  if (!marker._combinedLabel) return;
  const v = marker._vehicle;
  const { color, textColor, label, freeRide, freeTarget, direction, inferred, guess } = vehicleIconStyle(v);
  marker.setIcon(markerIcon(color, textColor, v.bearing, label, v.positionUncertain, freeRide, freeTarget, direction, inferred));
  marker._iconSignature = iconSignature(color, textColor, v.bearing, label, v.positionUncertain, freeRide, freeTarget, direction, guess);
  marker._combinedLabel = null;
  marker._combinedMembers = null;
}

// Leaflet stacks markers by screen row (further south on top) plus this offset. A red pill (no route, known or
// guessed) goes under every vehicle that has one, wherever they overlap: far enough below that no row can win.
const UNROUTED_Z_OFFSET = -1_000_000;
// A vehicle carrying arrival minutes goes over every vehicle without them. Each step is taller than a screen, so
// the row never decides between two steps: vehicle 0, combined badge 1000, minutes 3000, then stations and the picked one.
const ARRIVING_Z_OFFSET = 3000;
// Among the vehicles carrying minutes the order is badge-slide.mjs' stackOrder (the sooner on top where two overlap, a badge a pointer lands
// on above that pointer's own): each place in it is a step of this, far more than the rows of two badges that touch differ by, and the
// twelve of them stay clear of the garage and picked offsets.
const ARRIVING_Z_STEP = 100;
const GARAGE_Z_OFFSET = 5900;
const STATION_Z_OFFSET = 6000;
const PICKED_Z_OFFSET = 6000;
function baseZOffset(marker) {
  if (isUnrouted(marker._vehicle)) return UNROUTED_Z_OFFSET;
  return marker._arriving ? ARRIVING_Z_OFFSET + (MAX_BUBBLES - (marker._arrivalRank ?? 0)) * ARRIVING_Z_STEP : 0;
}

function setMarkerZOffset(marker, offset) {
  if (marker._zOffset === offset) return;
  marker.setZIndexOffset(offset);
  marker._zOffset = offset;
}

// Greedy placement: walk the markers in a stable order, drawing each badge
// where it fits and folding it into an already-drawn one where it doesn't.
// Whichever badges end up drawn are guaranteed not to collide with each
// other, and each sits exactly on a real vehicle — no badge is ever nudged
// off its position to make room.
//
// Greedy-with-folding rather than the connected-components grouping this
// replaced: components grouped by mutual proximity, which says nothing
// about whether the *drawn result* collides, and produced both the 41
// overlapping pairs and the runaway-width labels measured above. Deciding
// placement one badge at a time against what's already on screen is what
// makes "these don't overlap" a property of the algorithm instead of a hope.
function layOutMarkerBadges() {
  // Combining off: every vehicle keeps its own badge on its own true position
  // and they're free to overlap. Still walks every marker rather than simply
  // returning, because markers may be carrying a combined label and a hidden
  // wrap from when it was on.
  if (!options.combineBadges) {
    for (const [key, marker] of markers) {
      restoreOwnIcon(marker);
      marker._combinedMembers = null;
      // The selected vehicle's badge is how you find the vehicle whose card
      // you're reading, and with overlap allowed it can end up buried.
      setMarkerZOffset(marker, key === selected?.key ? PICKED_Z_OFFSET : baseZOffset(marker));
      showMarkerWrap(marker);
    }
    return;
  }

  // Sorted by key, not Map insertion order: insertion order shuffles as
  // vehicles enter and leave the viewport, which would hand the combined
  // badge to a different vehicle (and a different position) on any poll
  // where an unrelated vehicle happened to appear. Sorting on the stable
  // tripId-derived key keeps the same vehicle representing the same cluster
  // across polls, so the badge doesn't jump between neighbours.
  const entries = [...markers.entries()]
    .map(([key, marker]) => ({ key, marker, point: map.latLngToContainerPoint(marker.getLatLng()) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  // The open card's marker is placed first and never folded into anything —
  // its badge is how you find the vehicle you're reading about, so it has to
  // survive regardless of what crowds in around it.
  if (selected?.key) {
    const i = entries.findIndex((e) => e.key === selected.key);
    if (i > 0) entries.unshift(entries.splice(i, 1)[0]);
  }

  const slots = [];
  for (const marker of markers.values()) marker._combinedMembers = null;
  for (const entry of entries) {
    const box = vehicleMarkerBox(entry.point, entry.marker._vehicle);
    const host =
      entry.key === selected?.key
        ? null
        : slots.find(
            (slot) =>
              slot.key !== selected?.key &&
              boxesIntersect(slot.box, box) &&
              Math.hypot(slot.point.x - entry.point.x, slot.point.y - entry.point.y) <= MAX_BADGE_GROUP_SPREAD_PX
          );
    if (host) {
      host.members.push(entry);
      // The badge just got wider, so later badges must be tested against
      // its new extent, not the one it had when it was alone.
      host.box = badgeBox(host.point, combinedIconStyle(host.members.map((m) => m.marker._vehicle)).label);
    } else {
      slots.push({ ...entry, members: [entry], box });
    }
  }

  // Folding widens a badge, and a slot placed *before* that growth was never
  // tested against the wider box — which left a handful of overlaps at dense
  // zooms (measured: 3 of 40 badges at z13, 2 of 57 at z12). Sweep until no
  // two drawn badges collide. Bounded rather than `while (true)`: each pass
  // strictly reduces the slot count so it does terminate on its own, but a
  // layout pass runs on every poll and every pan, and a cap is cheaper than
  // trusting that argument holds for every future edit to the fold rules.
  for (let pass = 0; pass < 4; pass++) {
    let foldedAny = false;
    for (let i = 0; i < slots.length; i++) {
      for (let j = i + 1; j < slots.length; j++) {
        const a = slots[i];
        const b = slots[j];
        // The selected marker keeps its own badge here too — it's allowed to
        // overlap rather than be folded away.
        if (a.key === selected?.key || b.key === selected?.key) continue;
        if (!boxesIntersect(a.box, b.box)) continue;
        if (Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y) > MAX_BADGE_GROUP_SPREAD_PX) continue;
        a.members.push(...b.members);
        a.box = badgeBox(a.point, combinedIconStyle(a.members.map((m) => m.marker._vehicle)).label);
        slots.splice(j, 1);
        j--;
        foldedAny = true;
      }
    }
    if (!foldedAny) break;
  }

  for (const slot of slots) {
    const leader = slot.marker;
    if (slot.members.length === 1) {
      restoreOwnIcon(leader);
      leader._combinedMembers = null;
      setMarkerZOffset(leader, slot.key === selected?.key ? PICKED_Z_OFFSET : baseZOffset(leader));
    } else {
      const { color, textColor, label } = combinedIconStyle(slot.members.map((m) => m.marker._vehicle));
      // A folded badge stands for every vehicle in it, so it wears the orange ring when any of them is a guess.
      const guessed = slot.members.some((m) => isGuessed(m.marker._vehicle));
      const shown = guessed ? `${label}|guessed` : label;
      if (leader._combinedLabel !== shown) {
        leader.setIcon(markerIcon(color, textColor, leader._vehicle.bearing, label, false, false, "union", null, guessed));
        leader._combinedLabel = shown;
      }
      leader._combinedMembers = slot.members.map(({ key, marker }) => ({ key, marker }));
      // Above the single badges: a combined one is wider and stands for more
      // vehicles, so if anything does end up clipped it shouldn't be this.
      setMarkerZOffset(leader, 1000);
    }
    showMarkerWrap(leader);
    for (const member of slot.members) {
      if (member.marker !== leader) hideMarkerWrap(member.marker);
    }
  }
}

// Keeps the open card on its vehicle across frames. Looks at the relay's whole list, so a vehicle hidden by an
// option or outside the view is not "gone". A bus that starts its next trip changes key (the key is trip-first):
// the selection moves to the new key. `carried` is the vehicle when it did (so the card loads the new trip's
// stops); `present` is the selected vehicle's row in the list, or null when it is gone.
function followSelection(allVehicles) {
  if (!selected) return { carried: null, present: null };
  const found = resolveSelection(selected, allVehicles, vehicleKey, Date.now());
  const moved = !found.gone && found.key !== selected.key;
  if (moved) selected.key = found.key;
  selected.vehicleId = found.vehicleId;
  selected.seenAt = found.seenAt;
  selected.gone = found.gone;
  return { carried: moved ? found.vehicle : null, present: found.vehicle };
}

// Identity for marker reuse across updates. tripId first: the relay falls back
// to RTD's public feed for a whole cycle when GraphQL fails, and that feed
// names vehicles by long AVL GUIDs where GraphQL uses short fleet numbers.
// Keying on `id` alone would match nothing across the switch and rebuild every
// marker. tripId is the one identifier both share.
function vehicleKey(v) {
  return v.tripId ? `trip:${v.tripId}` : `veh:${v.id}`;
}

function garageMarkerIcon(name, count) {
  const safeName = hubEscape(name);
  return L.divIcon({
    className: "map-garage-marker-icon",
    html: `<div class="map-garage-marker map-garage-marker-${String(name).toLowerCase()}" aria-label="${safeName}: ${count} vehicles"><span>${safeName}</span><strong>${count}</strong></div>`,
    iconSize: [1, 1],
    iconAnchor: [0, 0]
  });
}

function renderGarageMarkers(vehicles) {
  const groups = new Map();
  for (const vehicle of vehicles) {
    if (!vehicle.atGarage || vehicle.garageName !== "Platte") continue;
    if (!Number.isFinite(vehicle.lat) || !Number.isFinite(vehicle.lng)) continue;
    const group = groups.get(vehicle.garageName) || { count: 0, lat: 0, lng: 0 };
    group.count += 1;
    group.lat += vehicle.lat;
    group.lng += vehicle.lng;
    groups.set(vehicle.garageName, group);
  }

  for (const [name, group] of groups) {
    const position = [group.lat / group.count, group.lng / group.count];
    let marker = garageMarkers.get(name);
    if (!marker) {
      marker = L.marker(position, {
        icon: garageMarkerIcon(name, group.count),
        interactive: false,
        zIndexOffset: GARAGE_Z_OFFSET
      }).addTo(map);
      garageMarkers.set(name, marker);
    } else {
      marker.setLatLng(position);
      marker.setIcon(garageMarkerIcon(name, group.count));
    }
  }

  for (const [name, marker] of garageMarkers) {
    if (groups.has(name)) continue;
    map.removeLayer(marker);
    garageMarkers.delete(name);
  }
}

// Cheap signature of everything markerIcon() renders. Rebuilding an icon
// replaces its DOM node, which is both wasteful and disruptive to an open
// popup, so only do it when something visible actually changed.
// `guess`: the route the relay guessed for the vehicle ("" when it is not a guess), so a marker redraws when a guess appears, changes or goes.
function iconSignature(color, textColor, bearing, label, uncertain, freeRide = false, freeTarget = "union", direction = null, guess = "") {
  const bearingKey = freeRide ? Math.round(bearing ?? 0) : "";
  return `${color}|${textColor}|${bearingKey}|${label}|${uncertain ? 1 : 0}|${freeRide ? 1 : 0}|${freeTarget}|${direction || ""}|${guess}`;
}

// Only ever called with the GraphQL-backed authoritative response — see the
// comment above refreshVehicles() for why there's no second, faster source
// racing it anymore. Every vehicle here is trusted equally, so nothing in
// this function needs to ask "which source is this from."
function renderVehicles(allVehicles) {
  // Filtered here rather than at the call site so the pruning pass below
  // sees the same set: flip the checkbox off and the hidden vehicles fall
  // out of `seen` and get removed like any other vehicle that left.
  const focus = connectFocus();
  if (connectFocused !== (focus !== null)) {
    connectFocused = focus !== null;
    renderHubCatchments();
  }
  currentLocationMarker?.setZIndexOffset(connectFocused ? -10_000 : 10_000); // on their own bus the dot would cover its number
  renderGarageMarkers(routeFilter || focus ? [] : allVehicles); // nothing parked in a yard is "out": no count markers while one route is shown
  const { carried, present } = followSelection(allVehicles);
  const vehicles = visibleVehicles(allVehicles);
  const stationVehicles = hubAssignments(vehicles);
  // The relay sends the whole network; only what is near the view is drawn as markers.
  const nearView = map.getBounds().pad(0.4);
  const drawn = drawnVehicles(vehicles, stationVehicles, expandedHubs, vehicleKey, pendingPinKey || selected?.key);
  // The selected vehicle is always drawn while the relay lists it, whatever the options or the hubs say
  // (a bus that parks at a garage with that option off would otherwise leave a frozen marker and card).
  // Only the map markers see it: the hub strips and the counts stay as the options make them.
  // So are both buses of a connection being followed.
  const followed = (connectUi?.pair()?.trips ?? []).map((trip) => allVehicles.find((v) => String(v.tripId) === trip));
  const mapVehicles = followed.reduce((list, vehicle) => withSelectedVehicle(list, vehicle), withSelectedVehicle(focus ? [] : drawn, present)).filter((vehicle) => {
    const key = vehicleKey(vehicle);
    return (key === selected?.key || nearView.contains([vehicle.lat, vehicle.lng]));
  });
  renderHubStrip(vehicles, stationVehicles, connectFocused);
  syncVehicleMarkers({
    map,
    Leaflet: L,
    markers,
    vehicles: mapVehicles,
    keyOf: vehicleKey,
    positionOf: (vehicle) => freeRideMapPosition(vehicle, freeRideTarget),
    iconOf: (vehicle) => {
      const { color, textColor, label, freeRide, freeTarget, direction, inferred } = vehicleIconStyle(vehicle);
      return markerIcon(color, textColor, vehicle.bearing, label, vehicle.positionUncertain, freeRide, freeTarget, direction, inferred);
    },
    signatureOf: (vehicle) => {
      const { color, textColor, label, freeRide, freeTarget, direction, guess } = vehicleIconStyle(vehicle);
      return iconSignature(color, textColor, vehicle.bearing, label, vehicle.positionUncertain, freeRide, freeTarget, direction, guess);
    },
    keepMarker: (_marker, key) => selected?.key === key,
    onCreate: (marker, _vehicle, key) => {
      marker._combinedLabel = null;
      marker._combinedMembers = null;
      marker.on("click", (event) => openClickedCard(key, marker, event));
      marker.on("dblclick", zoomOnMarkerDoubleClick);
    },
    onUpdate: (marker, vehicle, key) => {
      // The card lives outside the map and only ever describes the selected
      // vehicle, so a poll updates it in place — header only, leaving the
      // loaded stop list and its scroll position alone.
      if (selected?.key === key) patchOpenCardHead(openCardHead(vehicle));
    },
    onIconChanged: (marker) => {
      // A source update may replace an icon that the badge-combining pass had
      // customized. Let the next layout pass apply the combined state again.
      marker._combinedLabel = null;
      marker._combinedMembers = null;
    }
  });

  if (selected && markers.has(selected.key)) selected.marker = markers.get(selected.key);
  // The open card starts its stops over when the bus begins its next trip, or when RTD names the route of one that had none.
  const named = selected && !selected.gone && !stopView.tripId && cardTripId(selected.marker?._vehicle) ? selected.marker._vehicle : null;
  if (carried || named) { selectedRoute = displayRouteId(carried || named); startCardTrip(carried || named); }
  layOutMarkerBadges();
  applySelectionHighlight();
  keepSelectedInView();
  if (markers.size && perf.firstVehicle == null) { perf.firstVehicle = Math.round(performance.now()); performance.mark("first-vehicles"); setTimeout(loadFind, 1500); setTimeout(() => { syncArrivals(); updateAtStation(); syncDepartures(); }, 800); } // syncDepartures: the location may have come first
  connectUi?.render();
  applyArrivalBubbles();
}

// --- Arrival minutes ("4m") ---------------------------------------------------
//
// Nothing here runs until the first vehicles are drawn and the person's own position is known. The stops near them
// come from /near-stops.json (a static file made in the build from RTD's schedule), the predicted times from a second
// small relay socket that watches only those stops. Logic and constants: arrival.mjs.
let arrivalPlaces = null;
let arrivalLoading = null;
let arrivalChosen = null;
let arrivalMessage = null;
let arrivalFeed = null;
let arrivalShown = false;
let arrivalWinners = new Set(); // the buses that carry a bubble now (the cap keeps them while others are barely closer)
window.__arrivalStops = [];

const minutesDrawn = () => perf.firstVehicle != null && map.getZoom() >= ARRIVAL_MIN_ZOOM && document.visibilityState === "visible";
const arrivalActive = () => personFix !== null && minutesDrawn();

// /near-stops.json, decoded, or null when it cannot be had now (the next call tries again).
function loadArrivalPlaces() {
  if (arrivalPlaces) return Promise.resolve(arrivalPlaces);
  arrivalLoading ??= fetch("/near-stops.json")
    .then((response) => (response.ok ? response.json() : null))
    .then(decodePlaces)
    .catch(() => null)
    .then((file) => {
      arrivalPlaces = file;
      arrivalLoading = null;
      if (file) { syncArrivals(); loadStopPhotoList(); }
      return file;
    });
  return arrivalLoading;
}

// Which stops have a photo: a small file, fetched once after near-stops.json (so after the first vehicles). A failure
// just means no button. The photos themselves are not touched until a tap.
let stopPhotoLoading = false;
async function loadStopPhotoList() {
  if (stopPhotoList || stopPhotoLoading) return;
  stopPhotoLoading = true;
  try {
    const response = await fetch("/stop-photos.json");
    stopPhotoList = response.ok ? decodePhotoList(await response.json()) : null;
  } catch {
    stopPhotoList = null;
  }
  stopPhotoLoading = false;
  if (stopPhotoList && !cardEl.hidden) renderStopsList();
  syncStopCard();
  updateStopPhotoButton();
}

// The button shows when the selected bus is coming to one of the person's chosen stops (the stop its minutes bubble is
// for) and that stop has a photo; otherwise the row is hidden and takes no room.
function updateStopPhotoButton() {
  const vehicle = selected?.marker?._vehicle;
  const photo =
    vehicle && !cardEl.hidden && stopView.selectedSeq == null && arrivalActive() && arrivalMessage
      ? stopPhotoFor({ vehicle, places: bubblePlaces(), message: arrivalMessage, now: Date.now(), list: stopPhotoList })
      : null;
  stopPhotoNow = photo;
  stopPhotoRowEl.hidden = !photo;
  updateConnectRow(vehicle);
}

function arrivalSocketUrl() {
  const url = new URL("/live/stream", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  if ("DecompressionStream" in globalThis) url.searchParams.set("gz", "1");
  url.searchParams.set("for", "card");
  return url.href;
}

function syncArrivals() {
  if (!arrivalActive()) {
    arrivalFeed?.stop();
    arrivalMessage = null;
    window.__arrivalStops = [];
    applyArrivalBubbles();
    return;
  }
  if (!arrivalPlaces) {
    loadArrivalPlaces();
    return;
  }
  arrivalChosen = choosePlaces(arrivalPlaces.places, { lat: personFix[0], lng: personFix[1] }, arrivalChosen, arrivalPlaces.routes);
  window.__arrivalStops = arrivalChosen.ids;
  if (!arrivalChosen.ids.length) {
    arrivalFeed?.stop();
    arrivalMessage = null;
  } else {
    arrivalFeed ??= createArrivalFeed({
      url: arrivalSocketUrl(),
      parse: parseFrame,
      onMessage: (message) => {
        arrivalMessage = message.problem ? null : message;
        applyArrivalBubbles();
      }
    });
    arrivalFeed.watch(arrivalChosen.ids);
  }
  applyArrivalBubbles();
}

// The bus sign: the minutes sit in a dark inset at the right end of the badge, which grows to the right only, so the route
// number stays where it was. The sign is a child of the badge (absolutely placed, so it takes no room in the badge's own layout);
// app.css draws it. Eastbound, the heading pointer moves into the sign so it stays at the right end of the whole badge.
// The badge's outline is drawn at whole device pixels (1.5px comes out as 1.33px on a 3x screen), so the sign takes the width the
// badge really has: its own outline then matches the badge's, and the inset stays 3px in from the outer edge all round.
let arrBorderKey = "";
let arrBorderPx = "";
function arrivalBorderPx(badge) {
  const key = `${busScale}|${window.devicePixelRatio}`;
  if (key !== arrBorderKey) {
    const width = parseFloat(getComputedStyle(badge).borderTopWidth);
    arrBorderKey = key;
    arrBorderPx = width > 0 ? `${width}px` : "";
  }
  return arrBorderPx;
}

function setArrivalBubble(wrap, badge, result) {
  let sign = badge?.querySelector(":scope > .arr-sign") ?? null;
  if (!result || !badge) {
    sign?.remove();
    wrap.classList.remove("arr-coming", "arr-soon", "arr-now");
    return;
  }
  if (!sign) {
    sign = document.createElement("span");
    sign.className = "arr-sign";
    sign.setAttribute("role", "img");
    if (wrap.classList.contains("vehicle-direction-east")) {
      const tip = document.createElement("span");
      tip.className = "vehicle-direction-bulge";
      tip.setAttribute("aria-hidden", "true");
      sign.append(tip);
    }
    const text = document.createElement("span");
    text.className = "arr-text";
    sign.append(text);
    badge.append(sign);
  }
  const border = arrivalBorderPx(badge);
  if (border && sign.style.getPropertyValue("--arr-b") !== border) sign.style.setProperty("--arr-b", border);
  const text = sign.querySelector(":scope > .arr-text");
  if (text.dataset.label !== result.label) {
    text.dataset.label = result.label;
    text.textContent = result.label === "now" ? "now" : result.label.slice(0, -1);
    if (result.label !== "now") {
      const unit = document.createElement("span");
      unit.className = "arr-m";
      unit.textContent = result.label.slice(-1);
      text.append(unit);
    }
    sign.setAttribute("aria-label", result.label === "now" ? "arriving now" : `${result.label.slice(0, -1)} ${result.label === "1m" ? "minute" : "minutes"}`);
  }
  wrap.classList.add("arr-coming");
  wrap.classList.toggle("arr-soon", result.soon);
  wrap.classList.toggle("arr-now", result.label === "now");
}

// Union Station and Civic Center: dozens of buses share a few gates and most end their trip there, so minutes to the
// gates pile up unreadably. The station's own gates carry no bubbles; the street stops around it keep theirs.
const NO_BUBBLE_HUBS = HUBS.filter((hub) => hub.id === "union" || hub.id === "civic");
const bubblePlaces = () => (arrivalChosen?.ordered ?? []).filter((place) => !NO_BUBBLE_HUBS.some((hub) => pointInCatchment(place, hub)));

function applyArrivalBubbles() {
  updateStopPhotoButton();
  // A departure picked in a station's box, or a stop found by the search: minutes for its buses only.
  // The two buses of a connection being followed: minutes to where they meet, at any zoom.
  const pair = depState.picked || stopPick ? null : connectUi?.pair() ?? null;
  const pickedGroup = depState.picked ? depState.group : stopPick ? { deps: stopPick.departures ?? [] } : pair;
  const pickedMessage = depState.picked ? depState.message : stopPick?.message ?? pair?.message ?? null;
  const places = bubblePlaces();
  const live = pickedGroup
    ? (minutesDrawn() || Boolean(pair)) && Boolean(pickedMessage)
    : arrivalActive() && arrivalMessage && places.length > 0;
  if (!live && !arrivalShown) return; // nothing drawn, nothing to take off: no work on the first paint
  arrivalShown = Boolean(live);
  const now = Date.now();
  // Every drawn bus that qualifies; then the cap: the MAX_BUBBLES whose stop is closest get a bubble.
  const results = new Map();
  const candidates = [];
  for (const [key, marker] of markers) {
    const wrap = marker.getElement()?.querySelector(".vehicle-marker-wrap");
    if (!wrap) continue;
    const vehicle = marker._vehicle;
    const single = !marker._combinedMembers && !marker._combinedLabel && wrap.style.display !== "none";
    // a marker with no badge (the small grey dots) cannot show a bubble, so it must not use up a slot
    let result = null;
    if (live && single && wrap.querySelector(".vehicle-badge") && mayCarryBubble(vehicle)) {
      result = pickedGroup
        ? pickedBubbleFor(pickedGroup, vehicle.tripId, pickedMessage, now, { arrivalFor }) // only a bus on one of the listed trips
        : arrivalFor(vehicle.tripId, places, arrivalMessage, now);
    }
    if (result) {
      results.set(key, result);
      candidates.push({ key, distance: result.distance ?? 0, seconds: result.seconds });
    }
  }
  const winners = pickBubbles(candidates, arrivalWinners);
  arrivalWinners = winners;
  // Of two that overlap the one arriving sooner is on top: its place in the order of arrival is its step in the layering.
  const order = [...winners].sort((a, b) => results.get(a).seconds - results.get(b).seconds || (a < b ? -1 : a > b ? 1 : 0));
  const rank = new Map(order.map((key, i) => [key, i]));
  for (const [key, marker] of markers) {
    const wrap = marker.getElement()?.querySelector(".vehicle-marker-wrap");
    if (!wrap) continue;
    const single = !marker._combinedMembers && !marker._combinedLabel && wrap.style.display !== "none";
    const result = winners.has(key) ? results.get(key) : null;
    setArrivalBubble(wrap, wrap.querySelector(".vehicle-badge"), result);
    marker._arriving = Boolean(result);
    marker._arrivalRank = result ? rank.get(key) : 0;
    marker._arrivalSeconds = result ? result.seconds : null;
    if (single && key !== selected?.key) setMarkerZOffset(marker, baseZOffset(marker));
  }
  slideArrivalBadges();
}

// Badges carrying minutes that overlap slide apart (badge-slide.mjs), as a transform on the badge's shell: the marker's own
// latitude and longitude never change. It runs where the minutes are applied (every poll, every ten seconds, each zoom), once per
// run, never per frame, and at most MAX_BUBBLES badges are in it. The measuring is one read of the badges' boxes after all the writes.
let slideAxes = new Map();
function slideArrivalBadges() {
  const items = [];
  const parts = new Map();
  for (const [key, marker] of markers) {
    const wrap = marker.getElement()?.querySelector(".vehicle-marker-wrap");
    const badge = marker._arriving ? wrap?.querySelector(".vehicle-badge") : null;
    const sign = badge?.querySelector(":scope > .arr-sign");
    parts.set(key, { marker, wrap, sign });
    if (!sign) continue;
    const at = map.latLngToContainerPoint(marker.getLatLng());
    const b = badge.getBoundingClientRect();
    const s = sign.getBoundingClientRect();
    // the heading pointer's box, as offsets from the vehicle's point like the badge's: eastbound it is inside the sign
    const tipEl = sign.querySelector(".vehicle-direction-bulge") ?? wrap.querySelector(".vehicle-badge-shell > .vehicle-direction-bulge");
    const t = tipEl?.getBoundingClientRect();
    const tip = t && t.width > 0 ? { left: -b.width / 2 + (t.left - b.left), right: -b.width / 2 + (t.right - b.left), top: -b.height / 2 + (t.top - b.top), bottom: -b.height / 2 + (t.bottom - b.top) } : null;
    items.push({ key, x: at.x, y: at.y, left: -b.width / 2, right: -b.width / 2 + (s.right - b.left), top: -b.height / 2, bottom: b.height / 2, fixed: key === selected?.key, seconds: marker._arrivalSeconds ?? 0, tip });
  }
  const { offsets, axes } = slideBadges(items, { cap: SLIDE_CAP_PX * busScale, axes: slideAxes });
  slideAxes = axes;
  const itemOf = new Map(items.map((item) => [item.key, item]));
  for (const [key, { marker, wrap, sign }] of parts) {
    const offset = sign ? offsets.get(key) : null;
    const dx = offset?.dx ?? 0;
    const dy = offset?.dy ?? 0;
    if (wrap) {
      const x = `${dx}px`;
      const y = `${dy}px`;
      if (wrap.style.getPropertyValue("--nudge-x") !== x) wrap.style.setProperty("--nudge-x", x);
      if (wrap.style.getPropertyValue("--nudge-y") !== y) wrap.style.setProperty("--nudge-y", y);
    }
    const item = itemOf.get(key);
    marker._arrivalBox = item ? { left: item.left + dx, right: item.right + dx, top: item.top + dy, bottom: item.bottom + dy, dx, dy } : null;
  }
  // The drawing order, now the badges are where they end up: the one arriving sooner on top where two overlap, and a badge a
  // pointer lands on above the pointer's own (badge-slide.mjs). The layers around them stay as they are.
  const places = stackOrder(items, offsets);
  for (const [key, place] of places) {
    const { marker, wrap } = parts.get(key);
    marker._arrivalRank = place;
    const single = !marker._combinedMembers && !marker._combinedLabel && wrap?.style.display !== "none";
    if (single && key !== selected?.key) setMarkerZOffset(marker, baseZOffset(marker));
  }
}

// At a station or away (departures.mjs): decided from the person's position, with a margin so it does not flip.
function updateAtStation() {
  let changed = false;
  for (const hub of HUBS) {
    if (!DEPARTURE_HUBS.has(hub.id)) continue;
    const before = depState.at.get(hub.id) ?? false;
    const after = personFix ? nextAtStation(before, { lat: personFix[0], lng: personFix[1] }, personAcc, hub.catchment) : false;
    if (after === before) continue;
    depState.at.set(hub.id, after);
    changed = true;
    if (after) boxClock.open(hub.id, Date.now()); // arriving: the box opens and shows departures
    else if (depState.picked?.hubId === hub.id) depState.picked = null;
  }
  if (changed) {
    syncDepartures();
    if (lastVehiclePayload) renderVehicles(lastVehiclePayload);
  }
}

async function loadStationTrips() {
  if (depState.loading) return;
  depState.loading = true;
  try {
    const response = await fetch("/station-trips.json");
    depState.directory = response.ok ? decodeStationTrips(await response.json()) : null;
  } catch {
    depState.directory = null;
  }
  depState.loading = false;
  if (depState.directory) syncDepartures();
}

// Predicted times for the station's own stops over a second small socket, only while the person is at it.
function syncDepartures() {
  const hubId = [...depState.at].find(([, at]) => at)?.[0] ?? null;
  if (!hubId || perf.firstVehicle == null || document.visibilityState !== "visible") {
    depState.feed?.stop();
    depState.message = null;
    depState.hub = null;
    return;
  }
  if (!depState.directory) { loadStationTrips(); return; }
  if (depState.hub !== hubId) depState.message = null;
  depState.hub = hubId;
  depState.feed ??= createArrivalFeed({
    url: arrivalSocketUrl(),
    parse: parseFrame,
    onMessage: (message) => {
      depState.message = message.problem ? null : message;
      if (lastVehiclePayload) renderVehicles(lastVehiclePayload);
    }
  });
  depState.feed.watch(depState.directory.stations[hubId] ?? []);
}

// --- A stop found by the search (stops.mjs) --------------------------------------
//
// Its card lists what comes next, its buses on the map carry their minutes to it, and a ring marks the spot. None of it
// needs the person's position; also reached from a stop picked on a bus's card. It stays until its close button, a route or a departure is picked, or another stop is found;
// while a bus's card is open the stop's card waits behind it.
let stopFeed = null;
const stopCardEl = document.getElementById("stop-card");
const stopStarEl = document.getElementById("stop-card-star");
const savedStops = createSavedStops((() => { try { return window.localStorage; } catch { return null; } })());
const stopMarkLayer = L.layerGroup().addTo(map);
const STOP_WAIT_MS = 12_000; // no answer from the relay for this long: say so instead of "Loading"

// /stops.json, decoded, or null when it cannot be had now (the next call tries again). Fetched once, when somebody types in
// the search box, opens it with stops saved, or picks a stop on a bus's card.
let stopsFileLoading = null;
function loadStopsFile() {
  if (stopsFile) return Promise.resolve(stopsFile);
  stopsFileLoading ??= fetch("/stops.json")
    .then((response) => (response.ok ? response.json() : null))
    .then(decodeStops)
    .catch(() => null)
    .then((file) => { stopsFile = file; stopsFileLoading = null; return file; });
  return stopsFileLoading;
}

function openStop(place, stops) {
  closeCard();
  clearDeparturePick();
  if (pickedHub) { expandedHubs.delete(pickedHub); pickedHub = null; }
  const pick = (stopPick = { place, stops, message: null, departures: undefined, late: false });
  connectUi?.giveWay();
  setTimeout(() => { if (stopPick === pick && !pick.message) { pick.late = true; syncStopCard(); } }, STOP_WAIT_MS);
  stopMarkLayer.clearLayers();
  L.circleMarker([place.lat, place.lng], { pane: "tripStops", radius: 9, weight: 4, color: "#ffd83d", fillColor: "#0b0a09", fillOpacity: 1, interactive: false, className: "found-stop" }).addTo(stopMarkLayer);
  // The stop goes above the middle, clear of the card.
  const zoom = Math.max(map.getZoom(), 16);
  map.setView(map.unproject(map.project([place.lat, place.lng], zoom).add([0, map.getSize().y / 6]), zoom), zoom, { animate: false });
  loadStopPhotoList();
  stopFeed?.stop(); // a socket of its own for each stop: an answer for the one before cannot be taken for this one's
  syncStopFeed();
  syncHubFold();
  syncStopCard();
  paintVehicles();
}

function closeStop() {
  if (!stopPick) return;
  stopPick = null;
  stopFeed?.stop();
  stopMarkLayer.clearLayers();
  syncStopCard();
  syncHubFold();
  paintVehicles();
}

function syncStopFeed() {
  if (!stopPick || document.visibilityState !== "visible") { stopFeed?.stop(); return; }
  stopFeed ??= createArrivalFeed({
    url: arrivalSocketUrl(),
    parse: parseFrame,
    onMessage: (message) => {
      if (!stopPick) return;
      stopPick.message = message;
      syncStopCard();
      applyArrivalBubbles();
    }
  });
  stopFeed.watch(stopPick.place.ids.slice(0, MAX_WATCH_IDS));
}

// A photo shows one stop, so a station of several has none here (a bus's list offers the one it calls at).
const foundStopPhoto = () => (stopPick?.place.ids.length === 1 ? photoFor(stopPhotoList, stopPick.place.id) : null);

function syncStopCard() {
  if (stopPick) {
    const liveTrips = new Set((lastVehiclePayload ?? []).filter((v) => v.tripId && !v.positionUncertain).map((v) => String(v.tripId)));
    stopPick.departures = stopPick.message
      ? stopDepartures({ stops: stopPick.stops, place: stopPick.place, message: stopPick.message, nowMs: Date.now(), liveTrips })
      : stopPick.late ? null : undefined;
    const html = stopCardHtml(stopPick.place, stopPick.departures, depLook, { photo: Boolean(foundStopPhoto()) });
    const body = stopCardEl.querySelector(".stop-card-body");
    if (body.dataset.html !== html) { const top = body.scrollTop; body.innerHTML = html; body.dataset.html = html; body.scrollTop = top; }
  }
  if (stopPick) stopStarEl.setAttribute("aria-pressed", String(savedStops.has(stopPick.place)));
  stopCardEl.hidden = !stopPick || Boolean(selected);
  connectUi?.render(); // a connection being followed waits behind either card
}
document.getElementById("stop-card-close").addEventListener("click", closeStop);

// The star saves the stop on this phone; saved stops are listed in the search's panel while nothing is typed (find-ui.mjs).
stopStarEl.addEventListener("click", () => {
  if (!stopPick) return;
  savedStops.toggle(stopPick.place);
  syncStopCard();
});
window.addEventListener("storage", (event) => {
  if (event.key !== SAVED_KEY && event.key !== null) return; // null: everything was cleared
  savedStops.reload();
  syncStopCard();
});
stopCardEl.addEventListener("click", (event) => {
  const showStop = event.target.closest("[data-stop-photo]");
  if (showStop) {
    const photo = foundStopPhoto();
    if (photo) stopPhotoUi.open(photo, showStop);
    return;
  }
  const trip = event.target.closest("[data-stop-trip]")?.dataset.stopTrip;
  const vehicle = trip && (lastVehiclePayload ?? []).find((v) => String(v.tripId) === trip);
  if (vehicle) openVehicleFromFind(vehicle);
});
document.addEventListener("visibilitychange", syncStopFeed);

// --- "Will I make my connection?" (connection-ui.mjs) -----------------------------
//
// Reached from the button in a bus's card or from the search's empty box. Its code is fetched on the first use, or at once when the last visit
// left a connection being followed.
const connectButtonEl = document.getElementById("connect-open");
const connectQuickEl = document.getElementById("connect-quick"); // the same in the folded bar
const CONNECT_WORDS = connectButtonEl.textContent;
const KEPT_CONNECTION = "rtd-map-connection"; // connection.mjs, KEPT_KEY

const connectHost = {
  map,
  L,
  card: connectCardEl,
  vehicles: () => lastVehiclePayload || [],
  person: () => (personFix ? { lat: personFix[0], lng: personFix[1], accuracy: personAcc, ...personWay } : null),
  look: depLook,
  isRail: (route) => isRail(route, routeNames),
  loadStops: loadStopsFile,
  loadPlaces: loadArrivalPlaces,
  cachedStops: (tripId) => tripStopsCache.get(String(tripId))?.times ?? null,
  requestTrip: (tripId) => relay.requestTrip(String(tripId), "connection"),
  forgetTrip: (tripId) => relay.forgetTrip(String(tripId), "connection"),
  createFeed: (onMessage) => createArrivalFeed({ url: arrivalSocketUrl(), parse: parseFrame, onMessage }),
  covered: connectCovered,
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
  // The pair was picked, moved or let go: its badges on the map follow, and the other buses go or come back.
  changed: () => { if (Boolean(connectFocus()) !== connectFocused) paintVehicles(); else { applySelectionHighlight(); applyArrivalBubbles(); } }
};

function loadConnect() {
  connectLoading ||= import("/connection-ui.mjs")
    .then((module) => (connectUi = module.createConnectionUi(connectHost)))
    .catch(() => { connectLoading = null; return null; }); // the next tap tries again
  return connectLoading;
}

/** `vehicle`: the bus somebody is on, or null to be asked. */
async function startConnection(vehicle = null) {
  const ui = await loadConnect();
  connectButtonEl.textContent = ui ? CONNECT_WORDS : "Couldn't load that. Try again";
  if (!ui) { setCardOpen(true); return; } // where the button says so
  findUi?.clearFilter({ restore: false }); // the buses to catch are of every route
  closeCard();
  closeStop();
  clearDeparturePick();
  ui.start(vehicle);
}

function updateConnectRow(vehicle) {
  connectRowEl.hidden = connectQuickEl.hidden = !vehicle || cardEl.hidden || selected.gone || !cardTripId(vehicle) || Boolean(connectFocus()); // not on the two already followed
}
for (const button of [connectButtonEl, connectQuickEl]) button.addEventListener("click", () => {
  const vehicle = selected?.marker?._vehicle;
  if (vehicle) startConnection(vehicle);
});
document.getElementById("connect-card-close").addEventListener("click", () => connectUi?.close());

// Straight away, so that a page opened again shows the two buses and not the map it would otherwise open on.
function restoreConnection() {
  try { connectKept = Boolean(localStorage.getItem(KEPT_CONNECTION)); } catch { /* storage blocked */ }
  if (connectKept) loadConnect().then((ui) => { ui?.restore(); connectKept = false; });
}

map.on("zoomend", syncArrivals);
document.addEventListener("visibilitychange", syncDepartures);
document.addEventListener("visibilitychange", syncArrivals);
setInterval(() => { syncStopCard(); applyArrivalBubbles(); }, 10_000);

// --- The relay ----------------------------------------------------------------
//
// Every vehicle in the network arrives over one WebSocket; the map draws the
// ones in view and redraws when it moves. The socket is opened by a small
// script in the page head (so it is already connecting while this file loads)
// and adopted here.
const relayUrl = new URL("/live/stream", location.href);
relayUrl.protocol = location.protocol === "https:" ? "wss:" : "ws:";
if ("DecompressionStream" in globalThis) relayUrl.searchParams.set("gz", "1");
relayUrl.searchParams.set("all", "1"); // also the buses with no trip: the relay guesses their route

let liveMarked = false;
function onRelayState(state) {
  const startedAt = performance.now();
  processRelayState(state); // a throw here reaches the relay, which drops the state and reconnects: nothing below runs
  lastVehiclesAtS = Number.isFinite(state.vehicles?.at) && state.vehicles.at > 0 ? state.vehicles.at : null;
  // The first live state replaces the snapshot on screen (a tick does not: it carries no vehicles).
  if (snapshotAt !== null) { snapshotAt = null; document.body.classList.remove("showing-snapshot"); }
  if (!liveMarked && snapshotAt === null) { liveMarked = true; performance.mark("first-live-vehicles"); }
  if (Date.now() - lastSnapshotSaveAt >= SNAPSHOT_SAVE_EVERY_MS) saveSnapshot(state);
  const row = { at: Math.round(startedAt), decodeMs: Math.round(decodeMs * 10) / 10, processMs: Math.round((performance.now() - startedAt) * 10) / 10, vehicles: state.vehicles.list.length, markers: markers.size };
  if (updateLog.length < 200) updateLog.push(row);
}

// Keeps directions and headsigns on the badges when the relay has to fall back to RTD's public feed, which has neither.
const completeTrips = createTripMemory();

function processRelayState(state) {
  const uncertain = new Set(state.vehicles.uncertain || []);
  if (state.routes) routeNames = routeNamesFrom(state.routes);
  // A row with no usable position is skipped on its own; the others still draw.
  lastVehiclePayload = completeTrips(state.vehicles.list.filter(hasPosition).map((row) => vehicleFromRow(row, { uncertain })));
  paintVehicles();
}

function paintVehicles() {
  if (!lastVehiclePayload) return;
  renderVehicles(lastVehiclePayload);
  lastVehicleCount = visibleVehicles(lastVehiclePayload).length;
  lastHiddenCount = lastVehiclePayload.length - lastVehicleCount;
  lastDrawnCount = markers.size;
  renderStatus();
  findUi?.refresh();
}

// Draw the saved snapshot now, before the relay's own frames are handled (they run after this code).
{
  const saved = readSnapshot();
  if (saved) {
    snapshotAt = saved.t;
    document.body.classList.add("showing-snapshot");
    processRelayState({ seq: 0, at: saved.t, routes: saved.routes, vehicles: saved.vehicles });
    performance.mark("snapshot-drawn");
  }
}

const relay = createRelay({
  url: relayUrl.href,
  early: window.__early,
  onState: onRelayState,
  parse: async (data) => {
    const t = performance.now();
    const message = await parseFrame(data);
    decodeMs = performance.now() - t;
    if (!decodedOnce) { decodedOnce = true; performance.mark("first-decoded"); }
    return message;
  },
  onTrip: onTripReply,
  // The state just drawn came from the HTTP snapshot (relay.mjs offerSnapshot: readable, no socket state seen yet, vehicle data
  // not old). It is dated by its own `vehicles.at` like every state, so the bar's data age is true; it is not the socket
  // being alive, so the "updated" age and the watchdog wait for the socket's own first message.
  onHttpSnapshot: () => {
    if (httpSnapshotAt === null) httpSnapshotAt = performance.now();
    renderStatus();
  },
  // Called after the state (if any) was applied and drawn, so a frame that failed never reads as live.
  onAlive: () => {
    lastUpdateAt = Date.now(); if (firstMessageAt === null) firstMessageAt = performance.now();
    renderStatus();
  },
  onHold: (held, state) => { relayHolding = held; heldAtS = held ? state?.vehicles?.at ?? null : null; renderStatus(); },
  onFault: () => { lastUpdateAt = null; renderStatus(); }, // until a state is drawn again the bar must not say "now"
  onIncompatible: () => {
    // Another schema version: the page cannot read the relay. Say so, stop pretending to be live, and take the
    // update path (it fetches the new page and reloads onto it, at most once a minute).
    needsReload = true;
    document.body.classList.add("showing-snapshot");
    renderStatus();
    updateNow();
  },
  onConnection: (up) => {
    socketDown = !up;
    if (up) { renderStatus(); return; }
    if (lastVehicleCount === null) setStatus("Connecting…", "loading");
    else renderStatus();
  }
});

// Moving the map changes which vehicles are drawn. Cheap (rows are already in
// hand), so it follows the gesture closely.
let moveDebounce = null;
map.on("moveend", () => {
  followPanInFlight = false;
  clearTimeout(moveDebounce);
  moveDebounce = setTimeout(paintVehicles, 120);
});

// A hidden page costs the relay a socket for nothing: let go of it after a
// minute and take it back, with a fresh snapshot, when the page returns.
const HIDDEN_CLOSE_MS = 60_000;
let hiddenTimer = null;

// Dead-socket watchdog: a phone that slept, lost signal or changed network may hold a socket that looks open
// (or is stuck connecting or closing) and never delivers. No valid message for STALE_RECONNECT_MS replaces it.
// A replacement starts a new window, so this cannot loop faster than once per window; it does nothing while hidden.
function checkSocket() {
  if (watchdogAction({ now: Date.now(), visible: document.visibilityState !== "hidden", stopped: relay.stopped, lastValidAt: lastUpdateAt, startedAt: relay.startedAt }) === "replace") relay.restart();
}
setInterval(checkSocket, 5000);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    hiddenTimer = setTimeout(() => relay.close(), HIDDEN_CLOSE_MS);
    return;
  }
  clearTimeout(hiddenTimer);
  relay.reopen();
  checkSocket();
});

// The browser says the network is back: do not sit out a back-off of up to 30 s. A 0-1 s jitter keeps many
// pages from reconnecting in lock-step.
let onlineTimer = null;
window.addEventListener("online", () => {
  if (document.visibilityState === "hidden" || relay.stopped || relay.open) return;
  clearTimeout(onlineTimer);
  onlineTimer = setTimeout(() => { if (!relay.open && document.visibilityState !== "hidden") relay.restart(); }, Math.random() * 1000);
});

// Keep the snapshot fresh when the page is put away (updates save it at most every 15 s while it is open).
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && snapshotAt === null) saveSnapshot(relay.state); });
window.addEventListener("pagehide", () => { if (snapshotAt === null) saveSnapshot(relay.state); });

// There is no offline helper any more. A phone that still has the old one gets it removed, quietly, after the first vehicles are drawn.
retireOldWorkerWhenIdle();

restoreConnection();

// ?perf=1 shows the timings on the page. The overlay is a separate file, fetched only then.
if (new URLSearchParams(location.search).has("perf")) import("/perf.mjs");

// --- Find a route or a bus -----------------------------------------------------
//
// The search button and its panel are in index.html; its code (find.mjs matches, find-ui.mjs
// runs it) is fetched after the first vehicles are drawn, or when the search button is first tapped, whichever is
// first, so it never delays them. The filter and the vehicle card are this file's; find-ui asks for them here.

// Picking a bus: the map goes to it, wherever it is, and its card opens and follows it, as for a tap. The
// selection is set first so the draw below makes its marker whatever the options or a collapsed station say.
function openVehicleFromFind(vehicle) {
  if (connectUi?.picked(vehicle)) return;
  const key = vehicleKey(vehicle);
  selected = { key, marker: null, vehicleId: vehicle.id, seenAt: vehicleReportTime(vehicle, Date.now()) ?? Date.now(), gone: false };
  pendingPinKey = key;
  try {
    map.setView([vehicle.lat, vehicle.lng], Math.max(map.getZoom(), 15), { animate: false });
    renderVehicles(lastVehiclePayload);
  } finally {
    pendingPinKey = null;
  }
  const marker = markers.get(key);
  if (marker) openCard(key, marker);
  else selected = null;
}

// Showing one route (or all again). The bar then shows the route, so an open bus or station gives way.
function setRouteFilter(next) {
  routeFilter = next;
  if (next) {
    closeCard();
    closeStop();
    connectUi?.giveWay();
    if (pickedHub) expandedHubs.delete(pickedHub);
    pickedHub = null;
  }
  paintVehicles();
}

const findHost = {
  map,
  L,
  vehicles: () => lastVehiclePayload || [], // everything the relay lists, before any option or filter
  counted: shownByOptions,
  routeNames: () => routeNames,
  // What the status message decides "live" from (find.mjs, dataIsLive).
  status: () => ({
    needsReload,
    snapshot: snapshotAt !== null,
    socketDown,
    ageSeconds: lastUpdateAt === null ? NaN : (Date.now() - lastUpdateAt) / 1000,
    dataAge: lastVehiclesAtS === null ? NaN : dataAgeSeconds(lastVehiclesAtS, Date.now())
  }),
  filter: () => routeFilter,
  setFilter: setRouteFilter,
  paint: paintVehicles,
  openVehicle: openVehicleFromFind,
  startConnection: () => startConnection(),
  takeRoute: (routeId) => connectUi?.pickedRoute(routeId) ?? false,
  loadStops: loadStopsFile,
  savedStops,
  openStop,
  selectedVehicle: () => (selected && markers.get(selected.key)?._vehicle) || null,
  cardLineDrawn: () => !cardEl.hidden && tripStopLayer.getLayers().length > 0,
  cachedStops: (tripId) => tripStopsCache.get(String(tripId))?.times ?? null,
  requestTrip: (tripId) => relay.requestTrip(String(tripId), "find"),
  forgetTrip: (tripId) => relay.forgetTrip(String(tripId), "find"),
  panelOpen: () => !findPanel.hidden,
  closePanel: () => {
    setFindOpen(false);
    // The tap that picked a result lands where the panel was; on some touch stacks a trailing click then reaches
    // the map and would close the card the pick just opened.
    ignoreMapClicksUntil = performance.now() + 600;
  }
};

function loadFind() {
  findLoading ||= import("/find-ui.mjs")
    .then((module) => (findUi = module.createFindUi(findHost)))
    .catch(() => { findLoading = null; return null; }); // offline and never cached: the next tap on the search button tries again
  return findLoading;
}

// --- The search button and its panel ---------------------------------------------
//
// A magnifying-glass button at the top of the lower-right column; it opens its panel along the top of the
// screen, clear of the phone's keyboard. The element stays the one in index.html; Leaflet only places it.
const findRoot = document.getElementById("map-find-control");
const findToggle = document.getElementById("map-find-toggle");
const findPanel = document.getElementById("map-find-panel");
const findInput = document.getElementById("map-find-input");
{
  const findControl = L.control({ position: "bottomright" });
  findControl.onAdd = () => {
    L.DomEvent.disableClickPropagation(findRoot);
    L.DomEvent.disableScrollPropagation(findRoot);
    return findRoot;
  };
  findControl.addTo(map);
  map.zoomControl?.setPosition("bottomright"); // last, so it sits on top of the column
}
document.getElementById("map-find-close").addEventListener("click", () => setFindOpen(false));

// The station boxes fold when something else is picked and go back to what they were when it is closed.
let hubsFolded = false;
function syncHubFold() {
  const now = topOther();
  if (now === hubsFolded) return;
  hubsFolded = now;
  if (!now && foldOpenHub) { expandedHubs.delete(foldOpenHub); foldOpenHub = null; } // restored: back to what they were
  if (lastVehiclePayload) renderVehicles(lastVehiclePayload);
}
const foldWatcher = new MutationObserver(syncHubFold);
foldWatcher.observe(findPanel, { attributes: true, attributeFilter: ["hidden"] });
foldWatcher.observe(cardEl, { attributes: true, attributeFilter: ["hidden"] });
foldWatcher.observe(connectCardEl, { attributes: true, attributeFilter: ["hidden"] });
foldWatcher.observe(document.body, { attributes: true, attributeFilter: ["class"] });

// The phone's keyboard covers the lower part of the screen without changing the page's height. The panel is
// held to what the visual viewport shows below its top edge, so the results scroll above the keyboard.
const FIND_PANEL_MIN_PX = 96;
function fitFindPanel() {
  if (findPanel.hidden) return;
  const viewport = window.visualViewport;
  const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
  const room = bottom - findPanel.getBoundingClientRect().top - 8;
  findPanel.style.maxHeight = `${Math.max(FIND_PANEL_MIN_PX, Math.floor(room))}px`;
}
window.visualViewport?.addEventListener("resize", fitFindPanel);
window.visualViewport?.addEventListener("scroll", fitFindPanel);
window.addEventListener("resize", fitFindPanel);

// Only one panel is open at a time. Opening focuses the box inside the tap itself: iOS raises the keyboard only
// for a focus() made in the handler of the gesture, never after the search code has loaded.
function setFindOpen(open) {
  if (open === !findPanel.hidden) return;
  findPanel.hidden = !open;
  findToggle.setAttribute("aria-expanded", String(open));
  if (open) {
    optionsPanel.hidden = true;
    optionsToggle.setAttribute("aria-expanded", "false");
    fitFindPanel();
    findInput.focus({ preventScroll: true });
    loadFind();
    findUi?.opened();
  } else {
    findInput.blur();
  }
}
findToggle.addEventListener("click", () => setFindOpen(findPanel.hidden));
optionsToggle.addEventListener("click", () => { if (!optionsPanel.hidden) setFindOpen(false); });
// A tap anywhere else puts it away, like the gear's panel; Escape does too, and the card stays.
document.addEventListener("pointerdown", (e) => {
  if (!findPanel.hidden && !findRoot.contains(e.target)) setFindOpen(false);
});
findRoot.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || findPanel.hidden) return;
  e.stopPropagation();
  setFindOpen(false);
  findToggle.focus({ preventScroll: true });
});

// --- Debug copy ---------------------------------------------------------------
//
// Tapping the version in the settings panel copies a plain-text snapshot, for pasting into a bug report.

if (window.__early?.ws) {
  const ws = window.__early.ws;
  if (ws.readyState === 0) ws.addEventListener("open", () => { socketOpenAt = performance.now(); }, { once: true });
}

const SOCKET_STATES = ["connecting", "open", "closing", "closed"];
function timingLines() {
  const rounded = (value) => (Number.isFinite(value) && value >= 0 ? `${Math.round(value)} ms` : "n/a");
  const lines = [];
  const nav = performance.getEntriesByType?.("navigation")?.[0];
  if (nav) {
    lines.push(
      `page request: DNS ${rounded(nav.domainLookupEnd - nav.domainLookupStart)}, connect ${rounded(nav.connectEnd - nav.connectStart)}, TLS ${nav.secureConnectionStart ? rounded(nav.connectEnd - nav.secureConnectionStart) : "n/a"}, first byte ${rounded(nav.responseStart - nav.requestStart)} (at ${rounded(nav.responseStart)}), HTML done ${rounded(nav.responseEnd)}, protocol ${nav.nextHopProtocol || "n/a"}`
    );
  }
  const mark = (name) => performance.getEntriesByName(name, "mark")[0]?.startTime;
  lines.push(`tiles: first ${rounded(mark("first-tile"))}, all visible ${rounded(mark("tiles-loaded"))} after navigation start`);
  const tiles = (performance.getEntriesByType?.("resource") || []).filter((r) => /\/tiles\/(img|pm)\//.test(r.name));
  if (tiles.length) {
    const durations = tiles.map((r) => r.duration).sort((a, b) => a - b);
    lines.push(`tile requests: ${tiles.length}, median ${rounded(durations[Math.floor(durations.length / 2)])}, slowest ${rounded(durations[durations.length - 1])}`);
  }
  const connection = navigator.connection;
  if (connection) lines.push(`connection: ${connection.effectiveType || "n/a"}, rtt ${connection.rtt ?? "n/a"} ms, downlink ${connection.downlink ?? "n/a"} Mb/s`);
  return lines;
}

// What the tiles are like right now and what the tile safety net (public/early-map.js) has seen and done: the lines that name the cause
// when the streets go missing.
function tileWatchLines() {
  try { return window.__rtdTileWatch?.report?.() ?? ["tiles: the tile safety net is not running (no report from early-map.js)"]; } catch (error) { return [`tiles: the report failed (${String(error?.message || error).slice(0, 100)})`]; }
}

function debugInfo() {
  const ms = (value) => (value == null ? "n/a" : `${Math.round(value)} ms`);
  const marks = performance.getEntriesByType?.("mark") || [];
  const early = window.__early;
  const lines = [
    `commit: ${BUILD_COMMIT}`,
    `zoom: ${zoomLabel()}`,
    `built: ${BUILD_TIME || "unknown"}`,
    `url: ${location.href}`,
    `page loaded: ${PAGE_LOADED_AT.toISOString()}`,
    `socket open: ${ms(socketOpenAt)} after navigation start${socketOpenAt == null ? " (already open when the page script ran, or never)" : ""}`,
    `first message: ${ms(firstMessageAt)} after navigation start`,
    `http snapshot: ${httpSnapshotAt === null ? (early?.snap != null ? "arrived but the socket was first (dropped)" : "none (not arrived, or the relay has no endpoint yet)") : `drawn at ${ms(httpSnapshotAt)}`}, fetch ${ms(performance.getEntriesByName("snapshot-http-start", "mark")[0]?.startTime)} to ${ms(performance.getEntriesByName("snapshot-http-done", "mark")[0]?.startTime)}`,
    `first vehicles drawn: ${ms(perf.firstVehicle)} after navigation start`,
    `load: ${COLD_LOAD ? "COLD (no snapshot)" : "normal"}`,
    `snapshot on screen: ${snapshotAt === null ? "no" : `yes, saved ${new Date(snapshotAt).toISOString()}`}`,
    `offline helper: ${offlineHelperState()}`,
    `early socket started: ${ms(early?.t0)} after navigation start`
  ];
  if (marks.length) lines.push(`performance marks: ${marks.map((mark) => `${mark.name}=${Math.round(mark.startTime)}`).join(", ")}`);
  const socketState = early?.ws && relay.open === false && !socketDown ? SOCKET_STATES[early.ws.readyState] : null;
  lines.push(
    `relay socket: ${relay.open ? "open" : socketDown ? "down, reconnecting" : socketState || "not open"}`,
    `last relay update: ${lastUpdateAt === null ? "none yet" : `${new Date(lastUpdateAt).toISOString()} (${Math.round((Date.now() - lastUpdateAt) / 1000)} s ago)`}`,
    `vehicles: ${lastDrawnCount} drawn, ${lastHiddenCount} hidden, ${(lastVehicleCount ?? 0) + lastHiddenCount} total`,
    `expanded hubs: ${expandedHubs.size ? [...expandedHubs].join(", ") : "none"}`,
    ...timingLines(),
    ...tileWatchLines(),
    `viewport: ${innerWidth}x${innerHeight} @${window.devicePixelRatio}x`,
    `user agent: ${navigator.userAgent}`,
    `standalone: ${navigator.standalone === true || matchMedia("(display-mode: standalone)").matches ? "yes (home screen)" : "no"}`
  );
  return lines.join("\n");
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through to the old way */ }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  area.remove();
  return ok;
}

let copiedTimer = null;
async function copyDebugAndSay() {
  const ok = await copyText(debugInfo()); // sync: Safari wants the copy inside the tap
  const word = ok ? "Copied" : "Copy failed";
  for (const el of [buildEl, debugEl]) el.dataset.copied = ok ? "yes" : "no";
  buildEl.textContent = word;
  copyFlash = word;
  renderDebugStrip();
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    buildEl.textContent = BUILD_LABEL;
    for (const el of [buildEl, debugEl]) delete el.dataset.copied;
    copyFlash = null;
    renderDebugStrip();
  }, 1500);
}
buildEl.addEventListener("click", copyDebugAndSay);
debugEl.addEventListener("click", copyDebugAndSay);
