// Bus icons grow when zoomed in close (--bus-scale, set on the map container by map.js). WebKit at 402 wide, fixed feed:
// the rendered badge, its text, the tap area (Leaflet's icon box) and the direction arrow at zoom 15, 16, 17, 18 and between:
// equal at 15 and 16, about 1.25x at 17, about 1.5x at 18; the icon stays centred on the vehicle's point; the tap area grows
// with it. Close-ups at 16, 17 and 18, light and dark, for a human to look at.
// Usage: PREVIEW_URL=https://... node scripts/bus-size-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "bus-size-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };

// Away from the stations' catchments. One lone vehicle and a busy stop: five vehicles within about 20 m of each other.
const LONE = [39.6200, -104.9800];
const BUSY = [39.6210, -104.9800];
const dir = (r, d) => { r[13] = d; return r; };
const rows = () => [
  dir(row({ id: "9001", route: "15", trip: "t1", lat: LONE[0], lng: LONE[1] }), "Eastbound"),
  dir(row({ id: "9002", route: "20", trip: "t2", lat: BUSY[0], lng: BUSY[1] }), "Westbound"),
  dir(row({ id: "9003", route: "15", trip: "t3", lat: BUSY[0] + 0.00008, lng: BUSY[1] + 0.00006 }), "Northbound"),
  dir(row({ id: "9004", route: "A", trip: "t4", lat: BUSY[0] - 0.00008, lng: BUSY[1] + 0.00012 }), "Southbound"),
  dir(row({ id: "9005", route: "40", trip: "t5", lat: BUSY[0] + 0.00004, lng: BUSY[1] - 0.00012 }), "Eastbound"),
  dir(row({ id: "9006", route: "100", trip: "t6", lat: BUSY[0] - 0.00005, lng: BUSY[1] - 0.00005 }), "Westbound")
];

async function open(scheme) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  await useFixedFeed(context, page, rows);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  // Fractional zooms as a finger leaves them (the page switches to this on the first touch).
  await page.evaluate(([c]) => { window.__leafletMap.options.zoomSnap = 0; window.__leafletMap.setView(c, 16, { animate: false }); }, [LONE]);
  await page.waitForFunction(() => document.querySelectorAll(".vehicle-marker-wrap .vehicle-badge").length >= 5, null, { timeout: 30_000 });
  return { context, page };
}

// What the lone vehicle (route 15 east) looks like right now.
const measure = (page) => page.evaluate(([lone]) => {
  const map = window.__leafletMap;
  const icons = [...document.querySelectorAll(".leaflet-marker-icon")].filter((e) => e.querySelector(".vehicle-marker-wrap"));
  const point = map.latLngToContainerPoint(lone);
  const mapBox = map.getContainer().getBoundingClientRect();
  const px = mapBox.left + point.x, py = mapBox.top + point.y;
  // The icon nearest the lone vehicle's point.
  let best = null;
  for (const icon of icons) {
    const r = icon.getBoundingClientRect();
    const d = Math.hypot(r.left + r.width / 2 - px, r.top + r.height / 2 - py);
    if (!best || d < best.d) best = { icon, r, d };
  }
  const icon = best.icon;
  const wrap = icon.querySelector(".vehicle-marker-wrap").getBoundingClientRect();
  const badgeEl = icon.querySelector(".vehicle-badge");
  const badge = badgeEl.getBoundingClientRect();
  const bulgeEl = icon.querySelector(".vehicle-direction-bulge");
  const bulge = bulgeEl ? bulgeEl.getBoundingClientRect() : null;
  const cs = getComputedStyle(badgeEl);
  // A tap 40% of the icon box away from the centre (to the right, and below) must land in this icon's box.
  const reach = best.r.width * 0.4;
  const probe = (dx, dy) => { const e = document.elementFromPoint(px + dx, py + dy); return !!(e && e.closest(".leaflet-marker-icon") === icon); };
  return {
    zoom: map.getZoom(), scaleVar: map.getContainer().style.getPropertyValue("--bus-scale"),
    badgeH: badge.height, badgeW: badge.width, font: parseFloat(cs.fontSize), border: parseFloat(cs.borderTopWidth),
    box: best.r.width, wrapW: wrap.width,
    bulgeLong: bulge ? Math.max(bulge.width, bulge.height) : null,
    offCentre: Math.hypot(best.r.left + best.r.width / 2 - px, best.r.top + best.r.height / 2 - py),
    badgeOff: Math.hypot(badge.left + badge.width / 2 - px, badge.top + badge.height / 2 - py),
    tapRight: probe(reach, 0), tapDown: probe(0, reach)
  };
}, [LONE]);

const browser = await webkit.launch();
{
  const { context, page } = await open("light");
  const base = {};
  const results = {};
  for (const z of [15, 16, 16.5, 17, 17.5, 18, 19]) {
    await page.evaluate(([c, zz]) => window.__leafletMap.setView(c, zz, { animate: false }), [LONE, z]);
    await page.waitForTimeout(500);
    results[z] = await measure(page);
  }
  console.log(JSON.stringify(results, null, 1));
  const r15 = results[15];
  const want = { 15: 1, 16: 1, 16.5: 1.125, 17: 1.25, 17.5: 1.375, 18: 1.5, 19: 1.5 };
  for (const [z, k] of Object.entries(want)) {
    const r = results[z];
    for (const [name, key] of [["badge height", "badgeH"], ["text size", "font"], ["tap area", "box"], ["icon", "wrapW"], ["arrow", "bulgeLong"]]) {
      if (r15[key] == null || r[key] == null) { fail(`zoom ${z}: no ${name} to measure`); continue; }
      const ratio = r[key] / r15[key];
      if (Math.abs(ratio - k) > 0.03) fail(`zoom ${z}: ${name} is ${ratio.toFixed(3)}x the zoom 15 size, expected ${k}x`);
    }
    if (r.offCentre > 1 || r.badgeOff > 1.5) fail(`zoom ${z}: the icon is off its point (box ${r.offCentre.toFixed(2)}px, badge ${r.badgeOff.toFixed(2)}px)`);
    if (!r.tapRight || !r.tapDown) fail(`zoom ${z}: a tap 40% of the icon box from the centre misses the icon (${JSON.stringify([r.tapRight, r.tapDown])})`);
  }
  await context.close();
}

for (const scheme of ["light", "dark"]) {
  const { context, page } = await open(scheme);
  for (const z of [16, 17, 18]) {
    await page.evaluate(([c, zz]) => window.__leafletMap.setView(c, zz, { animate: false }), [[(LONE[0] + BUSY[0]) / 2, LONE[1]], z]);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${out}/z${z}-${scheme}.png` });
    // Close-up of the busy stop.
    await page.evaluate(([c, zz]) => window.__leafletMap.setView(c, zz, { animate: false }), [BUSY, z]);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${out}/busy-z${z}-${scheme}.png`, clip: { x: 51, y: 237, width: 300, height: 400 } });
  }
  await context.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
