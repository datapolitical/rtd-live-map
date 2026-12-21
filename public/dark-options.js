// Dark map options page. A vertical scroll of panels, each the same place and zoom drawn with one variant of the dark
// map (tiles/variants.mjs; tiles under /tiles/variants/<id>/), with the live vehicles on top. One relay socket serves
// every panel. A panel's map is built when it nears the screen and dropped when it is far away. "Pick this" copies the id.
import { createRelay, parseFrame, vehicleFromRow } from "/relay.mjs";
import { badgeStyle } from "/display.mjs";

const VARIANTS = [
  ["a", "Current", "The dark map as it is now."],
  ["b", "Everything 90%", "All colours at 90% brightness. Street names untouched."],
  ["c", "Everything 80%", "All colours at 80% brightness. Street names untouched."],
  ["d", "Everything 70%", "All colours at 70% brightness. Street names untouched."],
  ["e", "Everything 60%", "All colours at 60% brightness. Street names untouched."],
  ["f", "Streets 85%", "Road fills at 85%. Land, parks and water as now."],
  ["g", "Streets 70%", "Road fills at 70%. Land, parks and water as now."],
  ["h", "Streets 55%", "Road fills at 55%. Land, parks and water as now."],
  ["i", "Saturation 70%, brightness 80%", "Colours 30% closer to gray, then 80% brightness."],
  ["j", "Saturation 40%, brightness 80%", "Colours 60% closer to gray, then 80% brightness."],
  ["k", "80% with quieter side streets", "Everything 80%; local streets 55% and service roads 40%, so the arterials stand out more."],
  ["l", "80% with calmer highways", "Everything 80%; the amber highways and trunks a further 25% down."],
  ["m", "80% with parks and water lifted", "Everything 80%, then parks and water 35% brighter than that."],
  ["n", "Recommended: buses pop, streets read", "Arterials 86-90%, collectors 78%, side streets 62%, service roads 50%; highways 74%; colours 15% less saturated; parks and water lifted a little. Badges stand out against the quiet grid, yet every street and its name stays easy to follow."]
];
const SPOTS = { downtown: [39.7450, -104.9940], colfax: [39.7400, -104.9877] };

const params = new URLSearchParams(location.search);
let zoom = [14, 15, 16].includes(Number(params.get("z"))) ? Number(params.get("z")) : 15;
let spot = SPOTS[params.get("spot")] ? params.get("spot") : "downtown";
const only = params.get("only") ? params.get("only").split(",") : null; // ?only=a,c: for checks

const panelsEl = document.getElementById("do-panels");
const statusEl = document.getElementById("do-status");
const toastEl = document.getElementById("do-toast");
const panels = []; // { id, el, mapEl, map, layer }
let latest = null; // the relay's newest state

// ---- panels ----
for (const [id, title, note] of VARIANTS) {
  if (only && !only.includes(id)) continue;
  const el = document.createElement("section");
  el.className = "do-panel";
  el.id = `panel-${id}`;
  el.innerHTML = `<div class="do-head"><div class="do-letter">${id.toUpperCase()}</div><div class="do-text"><h2 class="do-title"></h2><p class="do-note"></p></div><button type="button" class="do-pick">Pick this</button></div><div class="do-map" data-id="${id}"></div>`;
  el.querySelector(".do-title").textContent = title;
  el.querySelector(".do-note").textContent = note;
  const panel = { id, el, mapEl: el.querySelector(".do-map"), map: null, layer: null };
  el.querySelector(".do-pick").addEventListener("click", (e) => pick(id, e.currentTarget));
  panelsEl.appendChild(el);
  panels.push(panel);
}

function pick(id, button) {
  const done = () => {
    button.classList.add("done"); button.textContent = "Copied";
    toastEl.textContent = `Copied "${id}"`; toastEl.hidden = false;
    setTimeout(() => { toastEl.hidden = true; button.classList.remove("done"); button.textContent = "Pick this"; }, 1600);
  };
  const fallback = () => {
    const t = document.createElement("textarea"); t.value = id; t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    try { document.execCommand("copy"); } catch { /* the toast still names the id */ }
    t.remove(); done();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(id).then(done, fallback); else fallback();
}

function build(panel) {
  if (panel.map) return;
  const map = L.map(panel.mapEl, {
    zoomControl: false, attributionControl: false, dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false,
    boxZoom: false, keyboard: false, tap: false, zoomSnap: 1, minZoom: 14, maxZoom: 16, fadeAnimation: false, zoomAnimation: false, markerZoomAnimation: false
  }).setView(SPOTS[spot], zoom);
  L.tileLayer(`/tiles/variants/${panel.id}/{z}/{x}/{y}.webp`, { tileSize: 256, minNativeZoom: 14, maxNativeZoom: 16, minZoom: 14, maxZoom: 16, errorTileUrl: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }).addTo(map);
  panel.map = map;
  panel.layer = L.layerGroup().addTo(map);
  drawVehicles(panel);
}
function drop(panel) {
  if (!panel.map) return;
  panel.map.remove();
  panel.map = panel.layer = null;
}

const watcher = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const panel = panels.find((p) => p.mapEl === e.target);
    if (!panel) continue;
    if (e.isIntersecting) build(panel); else drop(panel);
  }
}, { rootMargin: "700px 0px" });
for (const p of panels) watcher.observe(p.mapEl);

// ---- toggles ----
const bar = document.querySelector(".do-bar");
function syncButtons() {
  for (const b of bar.querySelectorAll("[data-zoom]")) b.setAttribute("aria-pressed", String(Number(b.dataset.zoom) === zoom));
  for (const b of bar.querySelectorAll("[data-spot]")) b.setAttribute("aria-pressed", String(b.dataset.spot === spot));
  const q = new URLSearchParams(location.search); q.set("z", zoom); q.set("spot", spot);
  history.replaceState(null, "", `${location.pathname}?${q}`);
}
bar.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.zoom) zoom = Number(b.dataset.zoom);
  if (b.dataset.spot) spot = b.dataset.spot;
  for (const p of panels) if (p.map) { p.map.setView(SPOTS[spot], zoom, { animate: false }); drawVehicles(p); }
  syncButtons();
});
syncButtons();

// ---- vehicles: the live map's badge markup (markerIcon in map.js), drawn per panel from the shared state ----
const BOX = 90;
function iconFor(v) {
  const rotation = Number.isFinite(v.bearing) ? v.bearing : 0;
  if (v.routeId === "FREE") {
    const target = v.freeRideTarget === "union" || v.freeRideTarget === "civic" ? v.freeRideTarget : "unknown";
    return L.divIcon({ className: "", iconSize: [BOX, BOX], iconAnchor: [BOX / 2, BOX / 2], html: `<div class="vehicle-marker-wrap"><div class="vehicle-freeride-bearing" style="transform:rotate(${rotation}deg)"><div class="vehicle-freeride-marker vehicle-freeride-${target}"></div></div></div>` });
  }
  const { color, textColor, label, inferred } = badgeStyle(v);
  const dir = (() => { const d = String(v.directionName || "").toLowerCase(); return d.includes("east") ? "east" : d.includes("west") ? "west" : d.includes("north") ? "north" : d.includes("south") ? "south" : null; })();
  const html = `<div class="vehicle-marker-wrap${v.positionUncertain ? " vehicle-uncertain" : ""}${!label ? " vehicle-unassigned" : ""}${inferred ? " vehicle-inferred" : ""}${dir ? ` vehicle-direction-${dir}` : ""}" style="--vehicle-color:${color}"><div class="vehicle-badge-shell">${dir ? '<span class="vehicle-direction-bulge" aria-hidden="true"></span>' : ""}<div class="vehicle-badge" style="background:${color};color:${textColor}">${label || ""}</div></div></div>`;
  return L.divIcon({ className: "", html, iconSize: [BOX, BOX], iconAnchor: [BOX / 2, BOX / 2] });
}
let vehicles = [];
function drawVehicles(panel) {
  if (!panel.map) return;
  panel.layer.clearLayers();
  const bounds = panel.map.getBounds().pad(0.15);
  for (const v of vehicles) {
    if (!Number.isFinite(v.lat) || !Number.isFinite(v.lng) || !bounds.contains([v.lat, v.lng])) continue;
    L.marker([v.lat, v.lng], { icon: iconFor(v), keyboard: false, interactive: false }).addTo(panel.layer);
  }
}
function onState(state) {
  latest = state;
  const uncertain = new Set((state.vehicles.uncertain || []).map(String));
  vehicles = state.vehicles.list.map((row) => vehicleFromRow(row, { uncertain })).filter((v) => !v.atGarage);
  statusEl.textContent = `Live: ${vehicles.length} vehicles on the network`;
  for (const p of panels) drawVehicles(p);
}

const url = new URL("/live/stream", location.href);
url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
if ("DecompressionStream" in globalThis) url.searchParams.set("gz", "1");
url.searchParams.set("all", "1");
const relay = createRelay({
  url: url.href,
  onState,
  parse: parseFrame,
  onTrip: () => {},
  onConnection: (up) => { if (!up) statusEl.textContent = "Reconnecting to live vehicles..."; }
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") relay.reopen(); });
window.__darkOptions = { panels, relay, get latest() { return latest; }, get vehicles() { return vehicles; } };
