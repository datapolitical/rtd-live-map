// Dark map tuner (/dark-tuner). One big live map drawn in the browser by MapLibre from vector data with the same style code
// that makes the tiles (tile-style/style.mjs, copied from tiles/ by the build), the live vehicles on top with the live map's
// badges, and sliders that change the style at once. MapLibre, its worker, the fonts and the vector data come from /tuner-data/
// and load on this page only. Nothing here is on the main page.
import { makeStyle } from "/tile-style/style.mjs";
import { SLIDERS, PRESETS, DEFAULTS, BEFORE, presetById, presetOf, settingsToStyle, parseHash, formatHash, settingsText, normalize } from "/tile-style/tuner.mjs";
import { PMTiles } from "/vendor/pmtiles.mjs";
import { createRelay, parseFrame, vehicleFromRow } from "/relay.mjs";
import { badgeStyle } from "/display.mjs";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const clean = params.has("clean"); // for checks: no controls, no vehicles
if (clean) document.body.classList.add("clean");
const PLACES = [
  { id: "downtown", name: "16th & California", lat: 39.7449, lng: -104.9925 },
  { id: "colfax", name: "Colfax & Broadway", lat: 39.7400, lng: -104.9877 },
  { id: "highland", name: "Highland", lat: 39.7618, lng: -105.0340 }
];
const STORE = "rtd-dark-tuner-v1";
let storage = null;
try { storage = window.localStorage; } catch { /* blocked: versions last until the page is closed */ }

// ---- state ----
const fromHash = parseHash(location.hash);
let settings = fromHash.fromHash ? fromHash.settings : { ...DEFAULTS };
let basePreset = (presetOf(settings) || presetById("best")).id; // what the reset buttons return to
let held = false;
let versions = loadVersions();
let place = PLACES.find((p) => p.id === fromHash.extra.at) || PLACES[0];

function loadVersions() {
  try {
    const raw = storage && storage.getItem(STORE);
    const list = raw ? JSON.parse(raw).versions : [];
    return Array.isArray(list) ? list.filter((v) => v && typeof v.name === "string" && v.settings).map((v) => ({ name: v.name, settings: normalize(v.settings) })) : [];
  } catch { return []; }
}
function saveVersions() { try { storage && storage.setItem(STORE, JSON.stringify({ versions })); } catch { /* full or blocked */ } }

// ---- toast ----
let toastTimer = 0;
function toast(text) { const t = $("dt-toast"); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2200); }

// ---- map ----
const origin = location.origin;
const URLS = { tilesUrl: "rtdpm://denver/{z}/{x}/{y}", glyphsUrl: `${origin}/tuner-data/fonts/{fontstack}/{range}.pbf`, stopsUrl: `${origin}/tuner-data/stops.json` };
const styleFor = (s) => settingsToStyle(s, makeStyle, URLS);

/** The vector data is one small file; it is fetched whole, once, so this works wherever the page is served (no range requests needed). */
class WholeFile {
  constructor(url) { this.url = url; this.pending = null; }
  getKey() { return this.url; }
  async getBytes(offset, length) {
    this.pending ||= fetch(this.url).then((r) => { if (!r.ok) throw new Error(`vector data ${r.status}`); return r.arrayBuffer(); });
    const buf = await this.pending;
    return { data: buf.slice(offset, offset + length) };
  }
}
const archive = new PMTiles(new WholeFile("/tuner-data/denver.pmtiles"));
const gunzip = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());

const errors = [];
let map = null;
const leafletZoom = () => map.getZoom() + 1; // the style's stops are in Leaflet zooms: MapLibre draws the same ground scale one zoom lower

function startMap() {
  const maplibregl = window.maplibregl;
  if (!maplibregl) { $("dt-status").textContent = "The map library did not load."; throw new Error("maplibregl missing"); }
  maplibregl.setWorkerUrl(`${origin}/tuner-data/maplibre-gl-csp-worker.js`);
  maplibregl.addProtocol("rtdpm", async (p) => {
    const m = /^rtdpm:\/\/denver\/(\d+)\/(\d+)\/(\d+)/.exec(p.url);
    const tile = m ? await archive.getZxy(Number(m[1]), Number(m[2]), Number(m[3])) : null;
    let bytes = tile ? new Uint8Array(tile.data) : new Uint8Array(0);
    if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await gunzip(bytes);
    return { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  });
  const zoomWanted = [14, 15, 16].includes(Number(params.get("z"))) ? Number(params.get("z")) : 15;
  const view = (fromHash.extra.v || "").split(",").map(Number);
  const hasView = view.length === 3 && view.every(Number.isFinite);
  map = new maplibregl.Map({
    container: "map", style: styleFor(settings), attributionControl: false, fadeDuration: 0, dragRotate: false, pitchWithRotate: false, touchPitch: false,
    center: hasView ? [view[1], view[0]] : [place.lng, place.lat], zoom: (hasView ? view[2] : zoomWanted) - 1, minZoom: 11, maxZoom: 16, renderWorldCopies: false,
    canvasContextAttributes: { preserveDrawingBuffer: true }
  });
  map.touchZoomRotate.disableRotation();
  map.on("styleimagemissing", (e) => {
    if (!e.id.startsWith("square:")) return;
    const s = 16, cv = document.createElement("canvas"); cv.width = s; cv.height = s;
    const g = cv.getContext("2d"); const [fill, mode] = e.id.slice(7).split(":"); const dim = mode === "dim", a = dim ? 4 : 3, b = dim ? 8 : 10;
    g.fillStyle = fill; g.fillRect(a, a, b, b); g.strokeStyle = dim ? "rgba(0,0,0,0.9)" : "rgba(255,255,255,0.85)"; g.lineWidth = dim ? 1 : 1.2; g.strokeRect(a, a, b, b);
    map.addImage(e.id, g.getImageData(0, 0, s, s), { pixelRatio: 2 });
  });
  map.on("error", (e) => { errors.push(String((e && e.error && e.error.message) || e)); });
  map.on("moveend", () => { drawVehicles(); syncZoomButtons(); writeHash(); });
  map.on("load", () => { $("dt-status").textContent = ""; document.body.dataset.ready = "1"; });
  map.on("idle", () => { document.body.dataset.idle = "1"; });
  applied = JSON.stringify(settings);
  applyPadding();
}

// ---- applying the settings ----
let pendingFrame = 0, applied = null;
const shown = () => (held ? BEFORE : settings);
function applyNow() {
  pendingFrame = 0;
  if (!map) return;
  const s = shown();
  const key = JSON.stringify(s);
  if (key === applied) return;
  applied = key;
  const t0 = performance.now();
  map.setStyle(styleFor(s), { diff: true });
  timings.push(performance.now() - t0); if (timings.length > 200) timings.shift();
}
const timings = [];
function apply() { if (!pendingFrame) pendingFrame = requestAnimationFrame(applyNow); }
function set(next, { base } = {}) {
  settings = normalize(next);
  if (base) basePreset = base;
  apply(); paintControls(); writeHash();
}

let hashTimer = 0;
function writeHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const c = map ? map.getCenter() : null;
    const extra = c ? { v: `${c.lat.toFixed(5)},${c.lng.toFixed(5)},${leafletZoom().toFixed(2)}` } : {};
    try { history.replaceState(null, "", `${location.pathname}${location.search}#${formatHash(settings, extra)}`); } catch { /* ignore */ }
  }, 250);
}

// ---- controls ----
const presetsEl = $("dt-presets"), placesEl = $("dt-places"), slidersEl = $("dt-sliders"), versionsEl = $("dt-versions"), textEl = $("dt-text"), noteEl = $("dt-preset-note");
for (const p of PRESETS) {
  const b = document.createElement("button"); b.type = "button"; b.dataset.preset = p.id; b.textContent = p.name; b.setAttribute("aria-pressed", "false");
  presetsEl.appendChild(b);
}
presetsEl.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-preset]"); if (!b) return;
  set({ ...presetById(b.dataset.preset).values }, { base: b.dataset.preset });
});
for (const p of PLACES) {
  const b = document.createElement("button"); b.type = "button"; b.dataset.place = p.id; b.textContent = p.name; b.setAttribute("aria-pressed", "false");
  placesEl.appendChild(b);
}
placesEl.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-place]"); if (!b) return;
  place = PLACES.find((p) => p.id === b.dataset.place);
  if (map) map.jumpTo({ center: [place.lng, place.lat], zoom: Math.round(leafletZoom()) - 1 });
  paintControls();
});
const rows = {};
for (const sl of SLIDERS) {
  const row = document.createElement("div"); row.className = "dt-row";
  row.innerHTML = `<label for="dt-s-${sl.key}"></label><input type="range" id="dt-s-${sl.key}" min="${sl.min}" max="${sl.max}" step="1" data-key="${sl.key}" /><output for="dt-s-${sl.key}"></output><button type="button" class="dt-reset" data-key="${sl.key}" aria-label="Reset"></button>`;
  row.querySelector("label").textContent = sl.label;
  row.querySelector("input").setAttribute("aria-description", sl.hint);
  row.querySelector(".dt-reset").textContent = "↺";
  slidersEl.appendChild(row);
  rows[sl.key] = { input: row.querySelector("input"), out: row.querySelector("output"), reset: row.querySelector(".dt-reset"), label: sl.label };
}
slidersEl.addEventListener("input", (e) => {
  const key = e.target.dataset && e.target.dataset.key; if (!key) return;
  set({ ...settings, [key]: Number(e.target.value) });
});
slidersEl.addEventListener("click", (e) => {
  const b = e.target.closest(".dt-reset"); if (!b) return;
  set({ ...settings, [b.dataset.key]: presetById(basePreset).values[b.dataset.key] });
});

function paintControls() {
  const active = presetOf(settings);
  for (const b of presetsEl.querySelectorAll("button")) b.setAttribute("aria-pressed", String(Boolean(active) && b.dataset.preset === active.id));
  for (const b of placesEl.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.place === place.id));
  const base = presetById(basePreset);
  noteEl.textContent = active ? `${active.name}: ${active.note}` : `Your own settings (reset buttons go back to ${base.name}).`;
  for (const sl of SLIDERS) {
    const r = rows[sl.key];
    if (document.activeElement !== r.input || Number(r.input.value) !== settings[sl.key]) r.input.value = String(settings[sl.key]);
    r.out.textContent = `${settings[sl.key]}%`;
    r.reset.disabled = settings[sl.key] === base.values[sl.key];
    r.reset.setAttribute("aria-label", `Reset ${sl.label} to ${base.values[sl.key]}%`);
  }
  paintVersions();
  textEl.textContent = currentText();
}
const link = () => `${location.origin}${location.pathname}#${formatHash(settings)}`;
const currentText = () => settingsText(settings, { link: link() });

function syncZoomButtons() {
  if (!map) return;
  const z = leafletZoom();
  for (const b of document.querySelectorAll("[data-zoom]")) b.setAttribute("aria-pressed", String(Math.abs(Number(b.dataset.zoom) - z) < 0.25));
}
document.querySelector(".dt-zoom").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-zoom]"); if (!b || !map) return;
  map.easeTo({ zoom: Number(b.dataset.zoom) - 1, duration: 0 });
});

// panel open and closed: the map keeps its centre in the part of the screen the panel leaves free
const panel = $("dt-panel"), toggle = $("dt-toggle");
function applyPadding() {
  if (!map) return;
  const top = $("dt-top").offsetHeight || 0;
  const bottom = clean || panel.classList.contains("collapsed") ? 0 : panel.offsetHeight;
  map.setPadding({ top, bottom, left: 0, right: 0 });
}
toggle.addEventListener("click", () => {
  const closed = panel.classList.toggle("collapsed");
  toggle.setAttribute("aria-expanded", String(!closed));
  const c = map && map.getCenter(); applyPadding(); if (c) map.jumpTo({ center: c });
});
window.addEventListener("resize", () => { applyPadding(); });

// compare: the dark map before its settings were chosen (every slider at 100%) while the button is held
const compare = $("dt-compare");
function hold(on) {
  if (held === on) return;
  held = on; compare.classList.toggle("held", on); $("dt-flag").hidden = !on; apply();
}
compare.addEventListener("pointerdown", (e) => { e.preventDefault(); try { compare.setPointerCapture(e.pointerId); } catch { /* ignore */ } hold(true); });
for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) compare.addEventListener(t, () => hold(false));
compare.addEventListener("contextmenu", (e) => e.preventDefault());
window.addEventListener("blur", () => hold(false));

// saved versions
function paintVersions() {
  versionsEl.textContent = "";
  versions.forEach((v, i) => {
    const wrap = document.createElement("span"); wrap.className = "dt-ver";
    const a = document.createElement("button"); a.type = "button"; a.className = "dt-apply"; a.dataset.version = String(i); a.textContent = v.name;
    a.setAttribute("aria-pressed", String(JSON.stringify(normalize(v.settings)) === JSON.stringify(settings)));
    const d = document.createElement("button"); d.type = "button"; d.className = "dt-del"; d.dataset.del = String(i); d.textContent = "×"; d.setAttribute("aria-label", `Delete ${v.name}`);
    wrap.append(a, d); versionsEl.appendChild(wrap);
  });
}
versionsEl.addEventListener("click", (e) => {
  const del = e.target.closest("button[data-del]"), ap = e.target.closest("button[data-version]");
  if (del) { versions.splice(Number(del.dataset.del), 1); saveVersions(); paintVersions(); }
  else if (ap) set({ ...versions[Number(ap.dataset.version)].settings });
});
$("dt-save").addEventListener("click", () => {
  const used = versions.map((v) => Number(/^My (\d+)$/.exec(v.name)?.[1] || 0));
  const name = `My ${Math.max(0, ...used) + 1}`;
  versions.push({ name, settings: { ...settings } }); saveVersions(); paintVersions(); toast(`Saved as ${name}`);
});
function selectText() { const sel = window.getSelection(), range = document.createRange(); range.selectNodeContents(textEl); sel.removeAllRanges(); sel.addRange(range); }
textEl.addEventListener("click", selectText);
$("dt-copy").addEventListener("click", () => {
  const text = currentText();
  const refused = () => { selectText(); toast("Copy was blocked: the text is selected, copy it by hand"); };
  const legacy = () => {
    const t = document.createElement("textarea"); t.value = text; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand("copy"); } catch { ok = false; }
    t.remove(); if (ok) toast("Settings copied"); else refused();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => toast("Settings copied"), legacy); else legacy();
});

// ---- vehicles: the live map's badge markup (markerIcon in map.js; the same as /dark-options draws), as MapLibre markers ----
const BOX = 90;
function badgeHtml(v) {
  const rotation = Number.isFinite(v.bearing) ? v.bearing : 0;
  if (v.routeId === "FREE") {
    const target = v.freeRideTarget === "union" || v.freeRideTarget === "civic" ? v.freeRideTarget : "unknown";
    return `<div class="vehicle-marker-wrap"><div class="vehicle-freeride-bearing" style="transform:rotate(${rotation}deg)"><div class="vehicle-freeride-marker vehicle-freeride-${target}"></div></div></div>`;
  }
  const { color, textColor, label, inferred } = badgeStyle(v);
  const dir = (() => { const d = String(v.directionName || "").toLowerCase(); return d.includes("east") ? "east" : d.includes("west") ? "west" : d.includes("north") ? "north" : d.includes("south") ? "south" : null; })();
  return `<div class="vehicle-marker-wrap${v.positionUncertain ? " vehicle-uncertain" : ""}${!label ? " vehicle-unassigned" : ""}${inferred ? " vehicle-inferred" : ""}${dir ? ` vehicle-direction-${dir}` : ""}" style="--vehicle-color:${color}"><div class="vehicle-badge-shell">${dir ? '<span class="vehicle-direction-bulge" aria-hidden="true"></span>' : ""}<div class="vehicle-badge" style="background:${color};color:${textColor}">${label || ""}</div></div></div>`;
}
let vehicles = [], markers = [], latest = null;
function drawVehicles() {
  if (!map || clean) return;
  for (const m of markers) m.remove();
  markers = [];
  const b = map.getBounds();
  const padLat = (b.getNorth() - b.getSouth()) * 0.15, padLng = (b.getEast() - b.getWest()) * 0.15;
  for (const v of vehicles) {
    if (!Number.isFinite(v.lat) || !Number.isFinite(v.lng)) continue;
    if (v.lat < b.getSouth() - padLat || v.lat > b.getNorth() + padLat || v.lng < b.getWest() - padLng || v.lng > b.getEast() + padLng) continue;
    const el = document.createElement("div");
    // No position here: MapLibre's own class makes the marker absolute. An inline "relative" beats it, and each marker is then
    // pushed down by the height of all those before it.
    el.style.cssText = `width:${BOX}px;height:${BOX}px`;
    el.innerHTML = badgeHtml(v);
    markers.push(new window.maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([v.lng, v.lat]).addTo(map));
  }
}
function onState(state) {
  latest = state;
  const uncertain = new Set((state.vehicles.uncertain || []).map(String));
  vehicles = state.vehicles.list.map((row) => vehicleFromRow(row, { uncertain })).filter((v) => !v.atGarage);
  if (!clean) $("dt-status").textContent = map && document.body.dataset.ready ? "" : $("dt-status").textContent;
  drawVehicles();
}

// ---- start ----
paintControls();
syncZoomButtons();
startMap();
if (!clean) {
  const url = new URL("/live/stream", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  if ("DecompressionStream" in globalThis) url.searchParams.set("gz", "1");
  url.searchParams.set("all", "1");
  const relay = createRelay({ url: url.href, onState, parse: parseFrame, onTrip: () => {}, onConnection: () => {} });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") relay.reopen(); });
  window.__tuner = { relay };
}
window.__tuner = Object.defineProperties(window.__tuner || {}, Object.getOwnPropertyDescriptors({
  get map() { return map; }, get settings() { return settings; }, get errors() { return errors; }, get timings() { return timings; }, get vehicles() { return vehicles; }, get markers() { return markers.length; },
  // How far the worst-placed badge is from where its vehicle is on the map, in CSS px.
  get worstMarkerOffset() {
    const box = map.getContainer().getBoundingClientRect();
    return markers.reduce((worst, m) => {
      const at = map.project(m.getLngLat()), r = m.getElement().getBoundingClientRect();
      return Math.max(worst, Math.hypot(r.left + r.width / 2 - box.left - at.x, r.top + r.height / 2 - box.top - at.y));
    }, 0);
  },
  get latest() { return latest; }, get held() { return held; }, set, link, text: currentText, leafletZoom,
  styleNow: () => map.getStyle()
}));
