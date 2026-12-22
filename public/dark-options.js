// Dark map options page. A vertical scroll of panels, each the same place and zoom drawn with one variant of the dark
// map (tiles/variants.mjs; tiles under /tiles/variants/<id>/), with the live vehicles on top. One relay socket serves
// every panel. A panel's map is built when it nears the screen and dropped when it is far away. Each panel has a 1 to 10
// rating row (saved on the phone, dark-ratings.mjs) and a results section ranks the ratings; a rating never touches a map.
import { createRelay, parseFrame, vehicleFromRow } from "/relay.mjs";
import { badgeStyle } from "/display.mjs";
import { loadRatings, saveRatings, tap, ranking, rankLabel, ratingsText, MIN, MAX } from "/dark-ratings.mjs";

const VARIANTS = [
  ["a", "Previous dark map", "The dark map before the ratings: the starting point for every option here."],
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
  ["n", "Recommended: buses pop, streets read", "Arterials about 88%, collectors 78%, side streets 62%, service 50%, highways 74%, slightly less saturated. The quiet grid lets badges pop; every street and name still reads."],
  ["o", "Your ratings combined", "Streets at about half of A's brightness (side streets and service roads a step quieter) and 40% of its colour, parks and water a little lifted, rail quieter. Names and bus stops as in A."]
];
const SPOTS = { downtown: [39.7449, -104.9925], colfax: [39.7400, -104.9877] };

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
  el.innerHTML = `<div class="do-head"><div class="do-letter">${id.toUpperCase()}</div><div class="do-text"><h2 class="do-title"></h2><p class="do-note"></p></div></div><div class="do-map" data-id="${id}"></div><div class="do-rate"><div class="do-rate-head"><span>Rate ${id.toUpperCase()}, 1 to 10</span><span class="do-rate-value">Not rated</span></div><div class="do-scale" role="group" aria-label="Rating for ${id.toUpperCase()}">${Array.from({ length: MAX }, (_, i) => `<button type="button" data-score="${i + MIN}" aria-pressed="false" aria-label="${i + MIN} out of ${MAX}">${i + MIN}</button>`).join("")}</div></div>`;
  el.querySelector(".do-title").textContent = title;
  el.querySelector(".do-note").textContent = note;
  const panel = { id, el, mapEl: el.querySelector(".do-map"), map: null, layer: null };
  el.querySelector(".do-scale").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-score]");
    if (b) rate(id, Number(b.dataset.score));
  });
  panelsEl.appendChild(el);
  panels.push(panel);
}

// ---- ratings ----
const ids = VARIANTS.map(([id]) => id);
const names = Object.fromEntries(VARIANTS.map(([id, title]) => [id, title]));
let storage = null;
try { storage = window.localStorage; } catch { /* blocked: ratings last until the page is closed */ }
let ratings = loadRatings(storage, ids);
const summaryEl = document.getElementById("do-summary");
const rankingEl = document.getElementById("do-ranking");
const unratedEl = document.getElementById("do-unrated");
const copyTextEl = document.getElementById("do-copytext");
const countEl = document.getElementById("do-results-count");
const barEl = document.querySelector(".do-bar");
let toastTimer = 0;
function toast(text) {
  toastEl.textContent = text; toastEl.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2200);
}
/** Scrolls so the element sits just under the sticky header. Jumps, so panels in between never build. */
function jumpTo(el) {
  window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - barEl.offsetHeight - 6));
}
const panelOf = (id) => panels.find((p) => p.id === id);
function paintRating(panel) {
  const score = ratings[panel.id];
  for (const b of panel.el.querySelectorAll(".do-scale button")) b.setAttribute("aria-pressed", String(Number(b.dataset.score) === score));
  const v = panel.el.querySelector(".do-rate-value");
  v.textContent = score ? `${score} of ${MAX}` : "Not rated";
  v.classList.toggle("set", Boolean(score));
}
function paintResults() {
  const ranked = ranking(ratings, ids);
  const text = `${ranked.length} of ${ids.length} rated`;
  summaryEl.textContent = text;
  countEl.textContent = `${ranked.length} of ${ids.length}`;
  rankingEl.textContent = "";
  for (const r of ranked) {
    const li = document.createElement("li");
    const a = document.createElement(panelOf(r.id) ? "a" : "div");
    if (a.tagName === "A") { a.href = `#panel-${r.id}`; a.dataset.panel = r.id; }
    a.className = "do-rrow";
    for (const [cls, content] of [["do-rank", rankLabel(r)], ["do-rletter", r.id.toUpperCase()], ["do-rname", names[r.id]]]) {
      const span = document.createElement("span"); span.className = cls; span.textContent = content; a.appendChild(span);
    }
    const score = document.createElement("span"); score.className = "do-rscore"; score.textContent = String(r.score);
    const of = document.createElement("small"); of.textContent = `/${MAX}`; score.appendChild(of); a.appendChild(score);
    li.appendChild(a); rankingEl.appendChild(li);
  }
  unratedEl.textContent = "";
  const open = ids.filter((id) => !ratings[id]);
  if (open.length) {
    unratedEl.append("Not rated yet: ");
    open.forEach((id, i) => {
      if (i) unratedEl.append(" ");
      const a = document.createElement(panelOf(id) ? "a" : "span");
      if (a.tagName === "A") { a.href = `#panel-${id}`; a.dataset.panel = id; }
      a.textContent = id.toUpperCase(); unratedEl.appendChild(a);
    });
  }
  copyTextEl.textContent = ratingsText(ratings, ids, names);
}
function rate(id, score) {
  ratings = tap(ratings, id, score);
  saveRatings(storage, ratings);
  paintRating(panelOf(id));
  paintResults();
}
for (const p of panels) paintRating(p);
paintResults();
document.getElementById("results").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-panel]");
  if (!a) return;
  e.preventDefault();
  jumpTo(panelOf(a.dataset.panel).el);
});
document.getElementById("do-results-btn").addEventListener("click", () => jumpTo(document.getElementById("results")));
function selectCopyText() {
  const sel = window.getSelection(), range = document.createRange();
  range.selectNodeContents(copyTextEl); sel.removeAllRanges(); sel.addRange(range);
}
copyTextEl.addEventListener("click", selectCopyText);
document.getElementById("do-copy").addEventListener("click", () => {
  const text = ratingsText(ratings, ids, names);
  const refused = () => { selectCopyText(); toast("Copy was blocked: the text is selected, copy it by hand"); };
  const legacy = () => {
    const t = document.createElement("textarea"); t.value = text; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    t.remove();
    if (ok) toast("Ratings copied"); else refused();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => toast("Ratings copied"), legacy); else legacy();
});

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
}, { rootMargin: "450px 0px" });
for (const p of panels) watcher.observe(p.mapEl);

// ---- toggles ----
const bar = barEl;
function syncButtons() {
  for (const b of bar.querySelectorAll("[data-zoom]")) b.setAttribute("aria-pressed", String(Number(b.dataset.zoom) === zoom));
  for (const b of bar.querySelectorAll("[data-spot]")) b.setAttribute("aria-pressed", String(b.dataset.spot === spot));
  const q = new URLSearchParams(location.search); q.set("z", zoom); q.set("spot", spot);
  history.replaceState(null, "", `${location.pathname}?${q}`);
}
bar.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-zoom], button[data-spot]");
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
