// The station boxes' two modes (WebKit, scripted feed and predictions, fake page clock, 402 wide, dark and light).
//   Away (no position, or far from the station): the page opens on the slim line (no full box or fold animation before it), a tap
//     on it opens the box, a touch restarts the 15 s count, it folds 15 s after the last touch, and nothing but a tap opens it:
//     not time on screen, not the map moving, not 3 minutes off screen.
//   At Union Station: departures. Two rows of four and "+N", gold minutes only for a trip whose own bus is reporting, no timer,
//     opens to a line per route and destination, folds by hand and stays folded, no bubbles for the station's own stops while
//     the others keep theirs, picking a line folds the box to the slim line, shows an info box, and puts a bubble only on a
//     bus of that line's listed trips. Leaving (beyond 180 m) goes back to the vehicle list.
//   At Civic Center: the same, with its own gates.
// Usage: PREVIEW_URL=https://... node scripts/station-departures-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row, nowS } from "./test-feed.mjs";
import { riderRoute } from "../public/departures.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "station-departures-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
let step = "start";
const at = (name) => { step = name; console.log("step: " + name); };
setTimeout(() => { console.log(`FAIL: the check stalled at "${step}"`); process.exit(1); }, 9 * 60_000).unref();

const base = url.replace(/\/$/, "");
const DIR = await (await fetch(`${base}/station-trips.json`)).json();
const NEAR = await (await fetch(`${base}/near-stops.json`)).json();
const stationPlace = (stop) => new Set(NEAR.groups.find((g) => g[2].includes(stop))?.[2] ?? []);

const POLY = {
  union: [[39.75305, -104.99980], [39.75315, -105.00100], [39.75480, -105.00325], [39.75570, -105.00355], [39.75605, -105.00280], [39.75525, -105.00180], [39.75405, -104.99980]],
  civic: [[39.74043, -104.98725], [39.74043, -104.98622], [39.74043, -104.98590], [39.74180, -104.98590], [39.74180, -104.98693], [39.74166, -104.98738], [39.74118, -104.98748], [39.74065, -104.98736]]
};
const INSIDE = { union: [39.7545, -105.0025], civic: [39.7411, -104.9866] };
const FAR = [39.7449, -104.9925]; // 16th & California: away from both
const inside = ([la, lo], poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [yi, xi] = poly[i], [yj, xj] = poly[j]; if ((xi > lo) !== (xj > lo) && la < ((yj - yi) * (lo - xi)) / (xj - xi) + yi) c = !c; } return c; };
const pointsIn = (poly, n) => {
  const las = poly.map((p) => p[0]), los = poly.map((p) => p[1]), all = [];
  for (let la = Math.min(...las); la <= Math.max(...las); la += 0.00007) for (let lo = Math.min(...los); lo <= Math.max(...los); lo += 0.00007) if (inside([la, lo], poly)) all.push([la, lo]);
  const step = Math.max(1, Math.floor(all.length / n));
  return Array.from({ length: n }, (_, i) => all[(i * step) % all.length]);
};

// The lines at a station from the real file: [{ route, head, trips: [trip, trip], stop }], sorted so it is the same every run.
function linesAt(key) {
  const stops = new Set(DIR.stations[key]);
  const by = new Map();
  for (const [trip, stop, r, h] of DIR.trips) {
    if (!stops.has(stop)) continue;
    const k = `${DIR.routes[r]}|${DIR.heads[h]}`;
    if (!by.has(k)) by.set(k, { route: DIR.routes[r], head: DIR.heads[h], trips: [], stop });
    const g = by.get(k);
    if (g.trips.length < 2 && !g.trips.includes(trip)) g.trips.push(trip);
  }
  return [...by.values()].filter((g) => g.trips.length === 2).sort((a, b) => `${a.route}${a.head}`.localeCompare(`${b.route}${b.head}`));
}

const browser = await webkit.launch();

function scenario({ key, position, liveLines = [], lineCount = 12 }) {
  const sc0 = { skew: 0, far: null };
  const lines = linesAt(key);
  const free = lines.find((g) => g.route === "FREE" || g.route === "FMR");
  const own = lines.filter((g) => g !== free).slice(0, lineCount);
  if (own.length < lineCount) fail(`${key}: only ${own.length} lines in the file`);
  const chosen = free ? [...own, free] : own;
  const stationStops = new Set(DIR.stations[key]);
  const here = INSIDE[key];
  const metres = (la, lo) => Math.hypot((la - here[0]) * 111320, (lo - here[1]) * 85000);
  // a street stop the page really watches and a route it was chosen for (each route's nearest stop within 400 m), the farthest
  // there is and on no line of the scenario: a bus coming to it keeps its bubble
  const taken = new Set([...chosen.map((g) => riderRoute(g.route)), "10", "20"]);
  const nearest = new Map(); // route -> the place closest to the person
  for (const [la, lo, stopIds, codes] of NEAR.groups) {
    const place = { la: la / 1e5, lo: lo / 1e5, id: stopIds[0], ids: stopIds };
    const d = metres(place.la, place.lo);
    if (d > 400) continue;
    for (const c of codes ?? []) { const route = NEAR.routes[c >> 1]; if (!nearest.has(route) || d < nearest.get(route).d) nearest.set(route, { ...place, d, route }); }
  }
  const streets = [...nearest.values()].filter((p) => !p.ids.some((id) => stationStops.has(id)) && !taken.has(p.route) && /^\d+$/.test(p.route)).sort((a, b) => b.d - a.d || a.route.localeCompare(b.route));
  const pickFar = (ids) => { sc0.far ??= streets.find((p) => ids.includes(p.id)); };
  const rowsOf = () => {
    const rows = [];
    // vehicles inside the catchment (they fold into the station's count), and the live lines' buses just outside it, coming in
    pointsIn(POLY[key], 5).forEach(([la, lo], i) => rows.push(row({ id: `31${i}`, route: "20", trip: `inside${i}`, lat: la, lng: lo })));
    liveLines.forEach((li, i) => rows.push(row({ id: `32${i}`, route: riderRoute(chosen[li].route), trip: chosen[li].trips[0], lat: INSIDE[key][0] + 0.0014 + 0.00045 * i, lng: INSIDE[key][1] + 0.0016 - 0.0004 * (i % 2) })));
    if (sc0.far) {
      const nearRow = row({ id: "3390", route: sc0.far.route, trip: "tNear", lat: sc0.far.la - 0.00035, lng: sc0.far.lo });
      nearRow[13] = "Northbound";
      rows.push(nearRow);
    }
    rows.push(row({ id: "3391", route: "10", trip: "tStn", lat: INSIDE[key][0] - 0.0014, lng: INSIDE[key][1] - 0.0007 }));
    return rows;
  };
  const build = (ids) => {
    const stops = {};
    const put = (id, trip, sec, route) => { (stops[id] ??= { times: [] }).times.push([trip, nowS() + Math.round(sc0.skew / 1000) + sec, route]); };
    if (ids.length && ids.every((id) => stationStops.has(id))) {
      chosen.forEach((g, i) => { const first = g.route === "FREE" || g.route === "FMR" ? 40 : 100 + 70 * i; put(g.stop, g.trips[0], first, g.route); put(g.stop, g.trips[1], first + 900, g.route); });
      // one trip with no time in the feed (the second of the fourth line) is simply not sent
      stops[chosen[3].stop].times = stops[chosen[3].stop].times.filter((t) => t[0] !== chosen[3].trips[1]);
    } else {
      const inPlace = ids.find((id) => stationStops.has(id));
      if (inPlace) put(inPlace, "tStn", 200, "10");
      pickFar(ids);
      if (sc0.far) put(sc0.far.id, "tNear", 240, sc0.far.route);
    }
    return { v: 2, kind: "stops", at: Date.now() + sc0.skew, feed: nowS() + Math.round(sc0.skew / 1000) - 15, stops };
  };
  return Object.assign(sc0, { chosen, rowsOf, build, key, position });
}

async function open(scheme, sc, { viewZoom = 16, geolocation = true, width = 402, watchFlash = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme,
    ...(geolocation && sc.position ? { geolocation: { latitude: sc.position[0], longitude: sc.position[1] }, permissions: ["geolocation"] } : {})
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  await page.clock.install({ time: Date.now() });
  // Notes, before anything is painted, whether a full box, the fold class or an animation ever showed on the strip.
  if (watchFlash) await page.addInitScript(() => {
    window.__flash = { sections: 0, folding: false, animations: 0 };
    const note = () => {
      const strip = document.getElementById("map-hub-strip");
      if (!strip) return;
      if (strip.querySelector(".map-hub-section")) window.__flash.sections++;
      if (strip.classList.contains("map-hub-strip-folding")) window.__flash.folding = true;
      if (strip.getAnimations?.().length) window.__flash.animations++;
    };
    new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await useFixedFeed(context, page, () => sc.rowsOf());
  const watched = [];
  await page.routeWebSocket(/for=card/, (ws) => {
    let ids = [], timer = null;
    const send = () => { try { ws.send(JSON.stringify(sc.build(ids))); } catch { /* closed */ } };
    ws.onMessage((raw) => {
      let m = null; try { m = JSON.parse(String(raw)); } catch { return; }
      if (Array.isArray(m?.watch)) { ids = m.watch; watched.push({ ids, alerts: m.alerts }); send(); clearInterval(timer); timer = setInterval(send, 300); }
    });
    ws.onClose(() => clearInterval(timer));
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  await page.evaluate(([la, lo, z]) => window.__leafletMap.setView([la, lo, ].slice(0, 2), z, { animate: false }), [INSIDE[sc.key][0], INSIDE[sc.key][1], viewZoom]);
  return { context, page, watched, shot: (name) => page.screenshot({ path: `${out}/${name}-${width}-${scheme}.png`, animations: "disabled", timeout: 20_000 }) };
}

const read = (page) => page.evaluate(() => {
  const strip = document.getElementById("map-hub-strip");
  const shown = !strip.hidden;
  const c = (e) => (e ? getComputedStyle(e).color : null);
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { t: b.top, b: b.bottom, h: b.height }; };
  return {
    shown, folds: strip.querySelectorAll(".map-hub-fold").length, sections: strip.querySelectorAll(".map-hub-section").length, strip: r(strip),
    dep: strip.querySelectorAll(".map-hub-section-dep").length, items: strip.querySelectorAll(".dep-item").length, rows: strip.querySelectorAll(".dep-row").length,
    more: strip.querySelector(".dep-more")?.textContent ?? "", minimize: Boolean(strip.querySelector(".dep-minimize")),
    colours: [...strip.querySelectorAll(".dep-item .dep-when")].map(c).map((x) => (x === "rgb(255, 212, 59)" ? "gold" : "gray")),
    gates: [...strip.querySelectorAll(".dep-item .dep-gate")].map((e) => e.textContent),
    names: [...strip.querySelectorAll(".map-hub-fold-name, .map-hub-name")].map((e) => e.textContent),
    card: document.getElementById("departure-card").hidden ? null : { text: document.getElementById("departure-card").innerText.replace(/\s+/g, " "), box: r(document.getElementById("departure-card")) },
    dots: [...document.querySelectorAll(".vehicle-marker-wrap")].map((w) => ({ label: w.querySelector(".vehicle-badge")?.childNodes[0]?.textContent?.trim(), dot: w.querySelector(".arr-sign .arr-text")?.textContent ?? null })).filter((x) => x.dot),
    badges: [...strip.querySelectorAll(".dep-badge")].map((e) => e.textContent),
    touching: [...strip.querySelectorAll(".dep-item")].map((it) => {
      const b = it.querySelector(".dep-badge").getBoundingClientRect(), w = it.querySelector(".dep-when").getBoundingClientRect(), cell = it.getBoundingClientRect();
      return { label: it.querySelector(".dep-badge").textContent, gap: Math.round((w.left - b.right) * 10) / 10, over: Math.round((w.right - cell.right) * 10) / 10, wText: it.querySelector(".dep-when").textContent };
    }).filter((x) => x.gap < 3 || x.over > 0.5),
    items8: strip.querySelectorAll(".dep-item").length,
    vh: innerHeight, vw: innerWidth
  };
});
const adv = async (page, sc, ms) => { sc.skew += ms; await page.clock.runFor(ms); };
// A long wait at a station, in steps the scripted predictions can keep up with (they come on the real clock, and a jump makes the last one old).
const pass = async (page, sc, ms) => { for (let t = 0; t < ms; t += 10_000) { await adv(page, sc, 10_000); await page.waitForTimeout(700); } };
const settle = async (page, ms = 1500, sc = null) => { if (sc) sc.skew += ms; await page.clock.runFor(ms); await page.waitForTimeout(300); };
const until = (page, fn, arg, what, t = 12_000) => page.waitForFunction(fn, arg, { timeout: t }).catch(() => fail(what));

for (const scheme of ["dark", "light"]) {
  const tag = (m) => `${scheme}: ${m}`;

  // ---- Away: the page opens on the slim line; a tap opens the box, it folds 15 s after the last touch (no position).
  at("away");
  {
    const sc = scenario({ key: "union", position: null });
    const { context, page, shot } = await open(scheme, sc, { viewZoom: 15, geolocation: false, watchFlash: true });
    await until(page, () => document.querySelectorAll(".map-hub-fold").length >= 1, null, tag("away: no slim line on load"));
    await page.waitForTimeout(500);
    let d = await read(page);
    if (d.sections || !d.folds) fail(tag(`away: the page did not open on the slim line: ${JSON.stringify({ folds: d.folds, sections: d.sections })}`));
    const flash = await page.evaluate(() => window.__flash);
    if (flash.sections || flash.folding || flash.animations) fail(tag(`away: a full box, the fold class or an animation showed on the strip before or at the slim line: ${JSON.stringify(flash)}`));
    await shot("1-away-slim");
    await adv(page, sc, 60_000); await page.waitForTimeout(300);
    d = await read(page);
    if (!d.folds || d.sections) fail(tag("away: it opened by itself after one minute on screen"));
    await page.locator(".map-hub-fold").first().tap();
    await page.waitForTimeout(400);
    d = await read(page);
    if (d.folds || !d.sections) fail(tag("away: a tap on the slim line did not open the box"));
    await shot("2-away-open");
    await adv(page, sc, 10_000); await page.waitForTimeout(200);
    await page.locator("#map-hub-strip").dispatchEvent("pointerdown"); // a touch: the count starts over
    await adv(page, sc, 10_000); await page.waitForTimeout(300);
    d = await read(page);
    if (d.folds) fail(tag("away: folded 20 s after opening although it was touched at 10 s"));
    await adv(page, sc, 6_000); await page.waitForTimeout(500);
    d = await read(page);
    if (!d.folds || d.sections) fail(tag(`away: not folded 16 s after the last touch: ${JSON.stringify({ folds: d.folds, sections: d.sections })}`));
    await shot("3-away-folded-again");
    // while the map moves, and after 3 minutes off screen, it stays folded
    await page.evaluate(() => window.__leafletMap.setView([39.70, -104.90], 15, { animate: false }));
    await adv(page, sc, 60_000); await page.waitForTimeout(300);
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 15, { animate: false }), INSIDE.union);
    await page.waitForTimeout(500);
    d = await read(page);
    if (!d.folds || d.sections) fail(tag("away: it opened by itself after one minute off screen"));
    await page.evaluate(() => window.__leafletMap.setView([39.70, -104.90], 15, { animate: false }));
    await adv(page, sc, 190_000); await page.waitForTimeout(300);
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 15, { animate: false }), INSIDE.union);
    await page.waitForTimeout(800);
    d = await read(page);
    if (!d.folds || d.sections) fail(tag("away: it opened by itself after 3 minutes off screen"));
    await context.close();
  }

  // ---- At Union Station.
  at("at union");
  {
    const sc = scenario({ key: "union", position: INSIDE.union, liveLines: [0, 2, 4] });
    const { context, page, watched, shot } = await open(scheme, sc);
    await until(page, () => document.querySelectorAll(".dep-item").length > 0, null, tag("union: no departures"), 25_000);
    await settle(page, 2000, sc);
    let d = await read(page);
    if (d.items !== 8) fail(tag(`union: ${d.items} items at rest, expected 8`));
    if (d.more !== "+5") fail(tag(`union: more is "${d.more}", expected +5 (13 lines, 8 shown)`));
    if (d.badges.some((b) => /^1\d\d[A-Z]$/.test(b) && !/X$/.test(b))) fail(tag(`union: rail badges show internal ids: ${d.badges.join(",")}`));
    if (d.touching.length) fail(tag(`union: badge and minutes touch: ${JSON.stringify(d.touching)}`));
    const gold = d.colours.filter((x) => x === "gold").length;
    if (gold !== 3) fail(tag(`union: ${gold} gold minutes, expected 3 (only trips whose bus is reporting): ${d.colours.join(",")}`));
    if (!d.gates.some((g) => g)) fail(tag("union: no gate under the items"));
    if (!d.minimize) fail(tag("union: no fold button at rest"));
    console.log(tag(`union at rest: ${d.items} items, ${d.more}, gold ${gold}, gates ${d.gates.slice(0, 5).join("/")}; watched ${watched.map((w) => w.ids.length + " ids alerts=" + w.alerts).join(" | ")}`));
    if (!watched.some((w) => w.ids.length > 0 && w.ids.length <= 40 && w.alerts === false)) fail(tag("union: no watch of at most 40 ids with alerts:false"));
    // no timer at the station
    await pass(page, sc, 60_000);
    d = await read(page);
    if (!d.dep || d.folds) fail(tag("union: the departures folded by themselves"));
    // the predictions stop for 40 s and come back: whatever the box did meanwhile, the departures are there again
    await adv(page, sc, 40_000); await settle(page, 2500, sc);
    d = await read(page);
    if (!d.dep || d.folds) fail(tag("union: the departures did not come back after a gap in the predictions"));
    // bubbles: the other stops keep theirs, the station's own have none
    const bub = Object.fromEntries(d.dots.map((x) => [x.label, x.dot]));
    if (!sc.far) fail(tag("union: no street stop with a route of its own to test"));
    else if (!bub[sc.far.route]) fail(tag(`union: no bubble for the bus at another stop (${JSON.stringify(d.dots)}; far stop ${JSON.stringify(sc.far)}; watched ${JSON.stringify(watched.map((w) => w.ids.join(",")))})`));
    if (bub["10"]) fail(tag(`union: a bubble for a bus due at the station's own stop (${bub["10"]})`));
    await shot("3-union-rest");
    // opened
    await page.locator(".map-hub-section-dep .dep-grid").first().tap();
    await until(page, () => document.querySelectorAll(".dep-row").length > 0, null, tag("union: a tap did not open the list"));
    await page.waitForTimeout(400);
    d = await read(page);
    if (d.rows !== 13) fail(tag(`union: ${d.rows} lines when opened, expected 13`));
    if (d.strip && d.strip.h > d.vh * 0.5 + 1) fail(tag(`union: the opened box is ${d.strip.h}px, over half the screen`));
    await shot("4-union-open");
    // pick the third line (live)
    await page.locator(".dep-row").nth(2).tap();
    await until(page, () => !document.getElementById("departure-card").hidden, null, tag("union: picking a line showed no info box"));
    await settle(page, 2500, sc);
    d = await read(page);
    if (!d.folds || d.sections) fail(tag(`union: picking a line did not fold the box to the slim line: ${JSON.stringify({ folds: d.folds, sections: d.sections })}`));
    if (d.names.some((n) => /·|toward|Gate|Trk/.test(n))) fail(tag(`union: the slim line repeats the route or gate: ${d.names.join(" / ")}`));
    if (!d.card || !/toward/.test(d.card.text) || !/\d+m|now/.test(d.card.text)) fail(tag(`union: the info box reads "${d.card?.text}"`));
    const b2 = d.dots.map((x) => x.label).sort();
    const pickedRoute = riderRoute(sc.chosen[2].route);
    if (b2.length !== 1 || b2[0] !== pickedRoute) fail(tag(`union: bubbles with a line picked: ${JSON.stringify(d.dots)}, expected one on ${pickedRoute}`));
    await shot("5-union-picked");
    // a gray line picked: no bubble at all (no bus of its trips on the map)
    await page.locator("#departure-card-close").tap();
    await until(page, () => document.getElementById("departure-card").hidden && document.querySelectorAll(".map-hub-section-dep").length === 1, null, tag("union: closing the info box did not restore the box"));
    await page.locator(".map-hub-section-dep .dep-grid").first().tap();
    await until(page, () => document.querySelectorAll(".dep-row").length > 0, null, tag("union: could not reopen the list"));
    await page.locator(".dep-row").nth(5).tap();
    await settle(page, 2500, sc);
    d = await read(page);
    if (d.dots.length) fail(tag(`union: a gray line picked, yet bubbles: ${JSON.stringify(d.dots)}`));
    await page.locator("#departure-card-close").tap();
    await page.waitForTimeout(500);
    // fold by hand: stays folded
    await until(page, () => document.querySelector(".dep-minimize"), null, tag("union: no fold button after closing"));
    await page.locator(".dep-minimize").tap();
    await page.waitForTimeout(400);
    await adv(page, sc, 300_000); await page.waitForTimeout(2500);
    d = await read(page);
    if (!d.folds || d.dep) fail(tag("union: the box folded by hand did not stay folded"));
    await shot("6-union-folded");
    await page.locator(".map-hub-fold").first().tap();
    await page.waitForTimeout(500);
    d = await read(page);
    if (!d.dep) fail(tag("union: a tap on the slim line did not bring the departures back"));
    // leaving: 150 m beyond the catchment still counts as at; 300 m is away
    await context.setGeolocation({ latitude: 39.75605 + 150 / 111320, longitude: -105.0028 });
    await settle(page, 2500, sc);
    d = await read(page);
    if (!d.dep) fail(tag("union: 150 m out already counts as away"));
    await context.setGeolocation({ latitude: 39.75605 + 300 / 111320, longitude: -105.0028 });
    await settle(page, 2500, sc);
    d = await read(page);
    if (d.dep) fail(tag("union: 300 m out still shows departures"));
    await context.close();
  }

  // ---- The location known before the first bus is drawn: the departures come all the same.
  if (scheme === "dark") {
    at("union, location first");
    const sc = scenario({ key: "union", position: INSIDE.union, liveLines: [0, 2] });
    const rows = sc.rowsOf;
    let buses = false;
    sc.rowsOf = () => (buses ? rows() : []);
    const { context, page } = await open(scheme, sc);
    await until(page, () => document.querySelector(".current-location-marker"), null, tag("union, location first: the location is not shown"));
    await page.waitForTimeout(500);
    if (await page.evaluate(() => window.__perf.firstVehicle !== null)) fail(tag("union, location first: a bus was drawn before the location"));
    buses = true;
    await until(page, () => document.querySelectorAll(".dep-item").length > 0, null, tag("union, location first: no departures"), 25_000);
    await context.close();
  }

  // ---- At Civic Center.
  at("at civic");
  {
    const sc = scenario({ key: "civic", position: INSIDE.civic, liveLines: [0, 1], lineCount: 6 });
    const { context, page, shot } = await open(scheme, sc);
    await until(page, () => document.querySelectorAll(".dep-item").length > 0, null, tag("civic: no departures"), 25_000);
    await settle(page, 2000, sc);
    const d = await read(page);
    console.log(tag(`civic at rest: ${d.items} items, more "${d.more}", gates ${d.gates.join("/")}`));
    if (d.items !== 7 || d.more) fail(tag(`civic: ${d.items} items and "${d.more}"; expected all 7 lines in the two rows and no +N`));
    if (d.touching.length) fail(tag(`civic: badge and minutes touch: ${JSON.stringify(d.touching)}`));
    await shot("7-civic-rest");
    await page.locator(".map-hub-section-dep .dep-grid").first().tap();
    await page.waitForTimeout(600);
    await shot("8-civic-open");
    await context.close();
  }
  // ---- The same two stations at 375 and 430 wide: badge and minutes never touch, screenshots of each.
  for (const width of [375, 430]) {
    for (const key of ["union", "civic"]) {
      at(`${key} ${width}`);
      const sc = scenario({ key, position: INSIDE[key], liveLines: [0, 1], lineCount: key === "union" ? 12 : 6 });
      const { context, page, shot } = await open(scheme, sc, { width });
      await until(page, () => document.querySelectorAll(".dep-item").length > 0, null, tag(`${key} ${width}: no departures`), 25_000);
      await settle(page, 2000, sc);
      let d = await read(page);
      if (d.touching.length) fail(tag(`${key} ${width}: badge and minutes touch or run out of their place: ${JSON.stringify(d.touching)}`));
      if (d.badges.some((b) => /^1\d\d[A-Z]$/.test(b) && !/X$/.test(b))) fail(tag(`${key} ${width}: internal rail ids on badges: ${d.badges.join(",")}`));
      console.log(tag(`${key} ${width}: ${d.items} items, more "${d.more}", badges ${d.badges.join(",")}`));
      await shot(`rest-${key}`);
      await page.locator(".map-hub-section-dep .dep-grid").first().tap();
      await page.waitForTimeout(700);
      await shot(`open-${key}`);
      await context.close();
    }
  }
}

await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
if (failed) { console.log("station departures check FAILED"); process.exit(1); }
console.log("station departures check passed");
process.exit(0);
