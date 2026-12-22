// The station box at the bottom: its one-row list shows only badges that fit whole, then "+N", so shown + N is always the
// count beside the station's name. WebKit, scripted feed, at 375, 402 and 430 wide, one, two and three stations showing, and
// 0, 3, 7 and 15 vehicles per station: shown + N equals the count, nothing is clipped, no "+N" when all fit, a tap on "+N"
// opens the full list (every vehicle, no "+N"), and the "+N" text reads (4.5:1) in light and dark.
// Close-ups at 402, dark and light, for 7 vehicles with two stations, closed and opened.
// Usage: PREVIEW_URL=https://... node scripts/station-more-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "station-more-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
let cases = 0;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };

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
const feed = (ids, n) => () => ids.flatMap((id, s) => pointsIn(POLY[id], n).map(([lat, lng], i) =>
  row({ id: `${30 + s}${String(i).padStart(2, "0")}`, route: ROUTES[(i + s) % ROUTES.length], trip: `t${s}${i}`, lat, lng })));
const VIEW = { 1: [[39.7545, -105.0020], 15.5], 2: [[39.7466, -104.9950], 14], 3: [[39.7450, -105.0060], 12.4] };
const STATIONS = { 1: ["union"], 2: ["union", "civic"], 3: ["union", "civic", "decatur"] };

const browser = await webkit.launch();
async function open(width, stations, n, scheme = "dark") {
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  await useFixedFeed(context, page, feed(STATIONS[stations], n));
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  const [c, z] = VIEW[stations];
  await page.evaluate(([cc, zz]) => window.__leafletMap.setView(cc, zz, { animate: false }), [c, z]);
  if (n > 0) await page.waitForFunction((want) => document.querySelectorAll(".map-hub-section").length >= want, stations, { timeout: 30_000 });
  await page.waitForTimeout(900);
  return { context, page };
}

const read = (page) => page.evaluate(() => {
  const strip = document.getElementById("map-hub-strip");
  const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }; };
  return {
    hidden: strip.hidden, picked: strip.classList.contains("map-hub-strip-picked"),
    sections: [...strip.querySelectorAll(".map-hub-section")].map((sec) => {
      const list = sec.querySelector(".map-hub-vehicles");
      const items = [...sec.querySelectorAll(".map-hub-vehicle")].filter((e) => getComputedStyle(e).display !== "none");
      const more = sec.querySelector(".map-hub-more");
      return {
        id: sec.dataset.hubId, count: parseInt(sec.querySelector(".map-hub-here").textContent, 10), listBox: list ? r(list) : null,
        shown: items.length, itemBoxes: items.map(r), moreBox: more ? r(more) : null, moreN: more ? parseInt(more.textContent.replace("+", ""), 10) : 0,
        moreLabel: more ? more.getAttribute("aria-label") : null, mask: list ? getComputedStyle(list).maskImage || getComputedStyle(list).webkitMaskImage : null,
        total: sec.querySelectorAll(".map-hub-vehicle").length
      };
    })
  };
});

function judge(tag, d, n) {
  for (const s of d.sections) {
    const where = `${tag} ${s.id}`;
    if (s.count !== n) fail(`${where}: the count reads ${s.count}, the feed has ${n}`);
    if (s.shown + s.moreN !== s.count) fail(`${where}: ${s.shown} shown + ${s.moreN} more is not ${s.count}`);
    if (s.moreBox && s.moreLabel !== `${s.moreN} more vehicle${s.moreN === 1 ? "" : "s"}`) fail(`${where}: the +N label reads "${s.moreLabel}"`);
    if (s.mask && s.mask !== "none") fail(`${where}: the list still has a fade mask (${s.mask})`);
    const boxes = [...s.itemBoxes, ...(s.moreBox ? [s.moreBox] : [])];
    for (const b of boxes) if (b.l < s.listBox.l - 0.5 || b.r > s.listBox.r + 0.5) fail(`${where}: a badge is clipped (${b.l.toFixed(1)}-${b.r.toFixed(1)} in ${s.listBox.l.toFixed(1)}-${s.listBox.r.toFixed(1)})`);
    for (let i = 1; i < boxes.length; i++) if (boxes[i].l < boxes[i - 1].r - 0.5) fail(`${where}: badges overlap`);
  }
}

// ---- the grid
for (const width of [375, 402, 430]) for (const stations of [1, 2, 3]) for (const n of [0, 3, 7, 15]) {
  const tag = `${width}px, ${stations} station(s), ${n} vehicles`;
  if (n === 0 && stations > 1) continue;
  const { context, page } = await open(width, stations, n);
  const d = await read(page);
  cases++;
  if (n === 0) { if (d.sections.length) fail(`${tag}: a station box is drawn with no vehicles`); await context.close(); continue; }
  const want = n < 3 && stations === 3 ? 0 : stations; // Decatur-Federal appears from 3 vehicles
  if (d.sections.length !== want) fail(`${tag}: ${d.sections.length} station boxes, expected ${want}`);
  judge(tag, d, n);
  console.log(`${tag}: ${d.sections.map((s) => `${s.id} ${s.shown}+${s.moreN}`).join(", ")}`);
  const withMore = d.sections.find((s) => s.moreBox);
  if (!d.sections.some((s) => s.moreN === 0 && s.count > 0 && !s.moreBox) && n <= 3 && d.sections.some((s) => s.moreBox) && width === 430 && stations === 1) fail(`${tag}: "+N" shown although everything fits`);
  if (withMore) {
    await page.locator(`.map-hub-section[data-hub-id="${withMore.id}"] .map-hub-more`).tap();
    await page.waitForFunction(() => document.getElementById("map-hub-strip").classList.contains("map-hub-strip-picked"), null, { timeout: 5000 }).catch(() => fail(`${tag}: a tap on +N did not open the list`));
    const opened = await read(page);
    const o = opened.sections[0];
    if (!o || o.id !== withMore.id) fail(`${tag}: the opened list is for ${o?.id}, not ${withMore.id}`);
    else if (o.shown !== n || o.moreBox) fail(`${tag}: the opened list shows ${o.shown} of ${n}${o.moreBox ? " and a +N" : ""}`);
  }
  await context.close();
}

// ---- 7 vehicles, two stations, 402: contrast and the pictures
for (const scheme of ["light", "dark"]) {
  const { context, page } = await open(402, 2, 7, scheme);
  const contrast = await page.evaluate(() => {
    const more = document.querySelector(".map-hub-more");
    if (!more) return null;
    const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    // The bar's own background, over a black or white page: the worse of the two.
    const strip = getComputedStyle(document.getElementById("map-hub-strip"));
    const bg = rgb(strip.backgroundColor), a = (strip.backgroundColor.match(/[\d.]+/g)[3] ?? 1) * 1;
    const over = (base) => bg.map((v, i) => v * a + base * (1 - a));
    const t = lum(rgb(getComputedStyle(more).color));
    const ratio = (base) => { const b = lum(over(base)); return (Math.max(t, b) + 0.05) / (Math.min(t, b) + 0.05); };
    return Math.min(ratio(0), ratio(255));
  });
  console.log(`${scheme}: +N contrast ${contrast?.toFixed(2)}:1`);
  if (contrast === null) fail(`${scheme}: no +N at 402 with 7 vehicles and two stations`);
  else if (contrast < 4.5) fail(`${scheme}: the +N text is ${contrast.toFixed(2)}:1, under 4.5:1`);
  await page.screenshot({ path: `${out}/two-stations-7-closed-${scheme}.png` });
  await page.screenshot({ path: `${out}/bar-closed-${scheme}.png`, clip: { x: 0, y: 680, width: 402, height: 120 } });
  await page.locator(".map-hub-more").first().tap();
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/two-stations-7-opened-${scheme}.png` });
  await context.close();
}
await browser.close();
console.log(`${cases} cases`);
process.exit(failed ? 1 : 0);
