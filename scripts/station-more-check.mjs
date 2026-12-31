// The station box along the top wraps each station's badges onto as many rows as they need, so every vehicle in the count
// is visible; one row is as tall as ever (54px) and several stations side by side are as tall as the tallest needs.
// WebKit, scripted feed, at 375, 402 and 430 wide, one, two and three stations showing, and 0, 3, 7, 11 and 15 vehicles per
// station: badges visible equal the count, none is clipped or overlaps another, the box clears the buttons, the credit and
// the debug line, and a tap on a station still opens its list. Then 7 -> 5 -> 7 vehicles, and a refresh that changes
// nothing, which must not touch the box. Reports the box's height and where the 44% limit is reached.
// Close-ups at 402, dark and light: 7 with two stations, 11 with one, 15 with two.
// Usage: PREVIEW_URL=https://... node scripts/station-more-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row, openBoxes } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "station-more-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
let cases = 0;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
const ONE_ROW_PX = 54; // the box's height with one row of badges, as it has always been

// Catchment polygons of the three stations (HUBS in public/map.js), [lat, lng].
const POLY = {
  union: [[39.75305, -104.99980], [39.75315, -105.00100], [39.75480, -105.00325], [39.75570, -105.00355], [39.75605, -105.00280], [39.75525, -105.00180], [39.75405, -104.99980]],
  civic: [[39.74043, -104.98725], [39.74043, -104.98622], [39.74043, -104.98590], [39.74180, -104.98590], [39.74180, -104.98693], [39.74166, -104.98738], [39.74118, -104.98748], [39.74065, -104.98736]],
  decatur: [[39.73680, -105.02615], [39.73822, -105.02620], [39.73835, -105.02245], [39.73798, -105.02220], [39.73710, -105.02305], [39.73670, -105.02450]]
};
const inside = ([la, lo], poly) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((xi > lo) !== (xj > lo) && la < ((yj - yi) * (lo - xi)) / (xj - xi) + yi) c = !c;
  }
  return c;
};
const pointsIn = (poly, n) => {
  const las = poly.map((p) => p[0]), los = poly.map((p) => p[1]);
  const out = [];
  for (let la = Math.min(...las); la <= Math.max(...las) && out.length < 60; la += 0.00006)
    for (let lo = Math.min(...los); lo <= Math.max(...los) && out.length < 60; lo += 0.00006) if (inside([la, lo], poly)) out.push([la, lo]);
  const step = Math.max(1, Math.floor(out.length / n));
  return Array.from({ length: n }, (_, i) => out[(i * step) % out.length]);
};
const ROUTES = ["A", "C", "9", "15", "FMR", "100", "20", "120X", "40", "AB1", "16", "0", "N", "L", "R"];
const feed = (ids, count) => () => ids.flatMap((id, s) => pointsIn(POLY[id], count()).map(([lat, lng], i) =>
  row({ id: `${30 + s}${String(i).padStart(2, "0")}`, route: ROUTES[(i + s) % ROUTES.length], trip: `t${s}${i}`, lat, lng })));
const VIEW = { 1: [[39.7545, -105.0020], 15.5], 2: [[39.7466, -104.9950], 14], 3: [[39.7450, -105.0060], 12.4] };
const STATIONS = { 1: ["union"], 2: ["union", "civic"], 3: ["union", "civic", "decatur"] };

const browser = await webkit.launch();
async function open(width, stations, n, scheme = "dark", height = 800) {
  const state = { n };
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  // These checks read open boxes for longer than the 15 s fold; a touch every 4 s keeps them open, as a hand on the map would.
  // It must not bubble: a touch outside the search panel closes the panel.
  await page.addInitScript(() => setInterval(() => document.getElementById("map-hub-strip")?.dispatchEvent(new Event("pointerdown", { bubbles: false })), 4000));
  await useFixedFeed(context, page, feed(STATIONS[stations], () => state.n));
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  const [c, z] = VIEW[stations];
  await page.evaluate(([cc, zz]) => window.__leafletMap.setView(cc, zz, { animate: false }), [c, z]);
  await openBoxes(page);
  if (n > 0) await page.waitForFunction((want) => document.querySelectorAll(".map-hub-section").length >= want, stations, { timeout: 30_000 });
  await page.waitForTimeout(900);
  return { context, page, state };
}

const read = (page) => page.evaluate(() => {
  const strip = document.getElementById("map-hub-strip");
  const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
  const visible = (e) => { const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return b.width > 0 && b.height > 0 && cs.display !== "none" && cs.visibility !== "hidden"; };
  const controls = [...document.querySelectorAll(".leaflet-control-container button, .leaflet-control-container a, #map-find-toggle, #map-options-toggle, #map-debug")]
    .filter(visible).map((e) => ({ name: e.id || e.className || e.tagName, ...r(e) }));
  return {
    hidden: strip.hidden, picked: strip.classList.contains("map-hub-strip-picked"), strip: r(strip), height: strip.getBoundingClientRect().height,
    scroll: strip.scrollHeight, client: strip.clientHeight, mapHeight: document.getElementById("map").getBoundingClientRect().height,
    extra: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--top-extra")) || 0, controls,
    sections: [...strip.querySelectorAll(".map-hub-section")].map((sec) => {
      const items = [...sec.querySelectorAll(".map-hub-vehicle")];
      return {
        id: sec.dataset.hubId, count: parseInt(sec.querySelector(".map-hub-here").textContent, 10), sec: r(sec), items: items.length,
        boxes: items.filter(visible).map(r), more: sec.querySelectorAll(".map-hub-more").length
      };
    })
  };
});
const hit = (a, b) => a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5;

function judge(tag, d, n, { capped = false } = {}) {
  for (const s of d.sections) {
    const where = `${tag} ${s.id}`;
    if (s.count !== n) fail(`${where}: the count reads ${s.count}, the feed has ${n}`);
    if (s.boxes.length !== s.count) fail(`${where}: ${s.boxes.length} badges visible, the count is ${s.count}`);
    if (s.more) fail(`${where}: a +N badge is still drawn`);
    for (const b of s.boxes) if (b.l < s.sec.l - 0.5 || b.r > s.sec.r + 0.5) fail(`${where}: a badge is clipped (${b.l.toFixed(1)}-${b.r.toFixed(1)} in ${s.sec.l.toFixed(1)}-${s.sec.r.toFixed(1)})`);
    if (!capped) for (const b of s.boxes) if (b.t < d.strip.t - 0.5 || b.b > d.strip.b + 0.5) fail(`${where}: a badge is outside the box vertically`);
    for (let i = 0; i < s.boxes.length; i++) for (let j = i + 1; j < s.boxes.length; j++) if (hit(s.boxes[i], s.boxes[j])) fail(`${where}: badges ${i} and ${j} overlap`);
  }
  const rows = Math.max(...d.sections.map((s) => new Set(s.boxes.map((b) => Math.round(b.t))).size));
  if (rows === 1 && Math.abs(d.height - ONE_ROW_PX) > 0.5) fail(`${tag}: one row, but the box is ${d.height}px, not ${ONE_ROW_PX}`);
  if (rows > 1 && d.height <= ONE_ROW_PX) fail(`${tag}: ${rows} rows but the box is only ${d.height}px`);
  if (Math.abs(d.extra - (d.height + 8)) > 1) fail(`${tag}: --top-extra is ${d.extra}px, the box is ${d.height}px`);
  if (d.strip.t > 20) fail(`${tag}: the box is not along the top (it starts ${d.strip.t}px down)`);
  if (d.height > d.mapHeight * 0.44 + 1) fail(`${tag}: the box (${d.height}px) is over 44% of the map (${d.mapHeight}px)`);
  for (const c of d.controls) if (hit(c, d.strip)) fail(`${tag}: ${c.name} overlaps the box`);
  return rows;
}

// ---- the grid
for (const width of [375, 402, 430]) for (const stations of [1, 2, 3]) for (const n of [0, 3, 7, 11, 15]) {
  const tag = `${width}px, ${stations} station(s), ${n} vehicles`;
  if (n === 0 && stations > 1) continue;
  const { context, page } = await open(width, stations, n);
  const d = await read(page);
  cases++;
  if (n === 0) { if (d.sections.length) fail(`${tag}: a station box is drawn with no vehicles`); await context.close(); continue; }
  const want = n < 3 && stations === 3 ? 0 : stations; // Decatur-Federal appears from 3 vehicles
  if (d.sections.length !== want) fail(`${tag}: ${d.sections.length} station boxes, expected ${want}`);
  const rows = judge(tag, d, n);
  console.log(`${tag}: ${rows} row(s), box ${d.height}px, what hangs below starts ${d.extra}px down`);
  // A tap on the station (its heading) still opens its larger list, with every vehicle.
  await page.locator(".map-hub-section .map-hub-heading").first().tap();
  await page.waitForFunction(() => document.getElementById("map-hub-strip").classList.contains("map-hub-strip-picked"), null, { timeout: 5000 }).catch(() => fail(`${tag}: a tap on the station did not open its list`));
  const o = (await read(page)).sections[0];
  if (!o || o.boxes.length !== n) fail(`${tag}: the opened list shows ${o?.boxes.length} of ${n}`);
  await context.close();
}

// ---- 7 -> 5 -> 7 vehicles: the layout follows, and a refresh that changes nothing touches nothing
{
  const { context, page, state } = await open(402, 2, 7);
  const heights = {};
  for (const n of [7, 5, 7]) {
    if (n !== state.n) { state.n = n; await page.waitForFunction((k) => [...document.querySelectorAll(".map-hub-here")].every((e) => parseInt(e.textContent, 10) === k), n, { timeout: 15_000 }).catch(() => fail(`7-5-7: the count did not become ${n}`)); await page.waitForTimeout(400); }
    const d = await read(page);
    judge(`7-5-7 at ${n}`, d, n);
    heights[`${n}#${Object.keys(heights).length}`] = d.height;
    console.log(`7-5-7: ${n} vehicles -> box ${d.height}px, what hangs below starts ${d.extra}px down`);
  }
  const [a, b, c] = Object.values(heights);
  if (a !== c) fail(`7-5-7: back at 7 the box is ${c}px, it was ${a}px`);
  if (a <= b && a > ONE_ROW_PX) fail(`7-5-7: 7 vehicles (${a}px) is not taller than 5 (${b}px)`);
  // Nothing changes between two refreshes: the box must not be redrawn or resized.
  await page.evaluate(() => { window.__stripChanges = 0; new MutationObserver((m) => { window.__stripChanges += m.length; }).observe(document.getElementById("map-hub-strip"), { childList: true, subtree: true, attributes: true, characterData: true }); });
  const before = (await read(page)).height;
  await page.waitForTimeout(11_000);
  const quiet = await page.evaluate(() => window.__stripChanges);
  const after = (await read(page)).height;
  console.log(`two refreshes with nothing new: ${quiet} change(s) to the box, ${before}px -> ${after}px`);
  if (before !== after) fail(`a refresh with nothing new changed the box height (${before} -> ${after})`);
  await context.close();
}

// ---- heights at 402 wide, and where the 44% limit is reached
for (const stations of [1, 2]) for (const n of [5, 7, 11, 15]) {
  const { context, page } = await open(402, stations, n);
  const d = await read(page);
  console.log(`HEIGHT 402px, ${stations} station(s), ${n} vehicles: box ${d.height}px`);
  await context.close();
}
for (const height of [800, 874]) {
  let reached = null;
  for (let n = 15; n <= 60 && reached === null; n += 3) {
    const { context, page } = await open(402, 2, n, "dark", height);
    const d = await read(page);
    if (d.scroll > d.client + 1) reached = { n, box: d.height };
    await context.close();
  }
  console.log(`LIMIT 402x${height}, two stations: ${reached ? `scrolling starts at ${reached.n} vehicles each (box ${reached.box}px)` : "not reached by 60 vehicles each"}`);
}

// ---- the pictures
const SHOTS = [["two-stations-7", 2, 7], ["one-station-11", 1, 11], ["two-stations-15", 2, 15]];
for (const scheme of ["light", "dark"]) for (const [name, stations, n] of SHOTS) {
  const { context, page } = await open(402, stations, n, scheme);
  await page.screenshot({ path: `${out}/${name}-${scheme}.png` });
  await context.close();
}
await browser.close();
console.log(`${cases} cases`);
process.exit(failed ? 1 : 0);
