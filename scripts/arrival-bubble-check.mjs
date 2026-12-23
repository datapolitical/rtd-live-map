// The arrival-minutes bubble ("4m") on buses (WebKit, scripted feed and scripted predictions, 402 wide, dark and light).
//   - nothing starts before the first vehicles are drawn (the near-stops file and the prediction socket come after)
//   - at a known position: the page watches at most 40 stops, predictions only (alerts:false), and each bus gets the right bubble:
//     "4m", "2m" with the slow glow (soon), "3m" for a loop's second visit, "now" under a minute
//   - no bubble for: a call that has passed, a skipped (canceled) trip, no prediction, a wait over the longest shown,
//     a guessed route, an uncertain position
//   - a stale feed takes every bubble away; so does zooming out; so does no position at all
//   - the crowded cases (Civic Center, Union Station): screenshots, bubbles counted, never more than the cap (12)
// Usage: PREVIEW_URL=https://... node scripts/arrival-bubble-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row, nowS } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "arrival-bubble-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
let step = "start";
const at = (name) => { step = name; console.log("step: " + name); };
setTimeout(() => { console.log(`FAIL: the check stalled at "${step}"`); process.exit(1); }, 6 * 60_000).unref();

const SPOTS = {
  "16th & California": [39.7449, -104.9925],
  "Civic Center": [39.7402, -104.987],
  "Union Station": [39.7530, -104.9996],
  "16th & Stout": [39.7454, -104.9938]
};

const nearStops = JSON.parse(fs.readFileSync(new URL("../public/near-stops.json", import.meta.url), "utf8")).groups;
// The stop a route's bus is predicted at: the route's nearest stop within 400 m of the spot (the page's rule), its first id.
const routeNames = JSON.parse(fs.readFileSync(new URL("../public/near-stops.json", import.meta.url), "utf8")).routes;
const routeStop = (route, [lat, lng]) => {
  const ri = routeNames.indexOf(route);
  let best = null;
  for (const [la, lo, ids, codes] of nearStops) {
    if (!(codes ?? []).some((c) => c >> 1 === ri)) continue;
    const d = Math.hypot((la / 1e5 - lat) * 111_320, (lo / 1e5 - lng) * 111_320 * Math.cos(lat * Math.PI / 180));
    if (d <= 400 && (!best || d < best.d)) best = { d, id: ids[0] };
  }
  return best?.id ?? null;
};
const STATION_GATES = { "Civic Center": nearStops.find((g) => g[2].includes("35032"))?.[2] ?? [], "Union Station": nearStops.find((g) => g[2].includes("34321"))?.[2] ?? [] };

// One bus per case, each on its own route so its badge says which it is. `at` is seconds from now of the prediction.
const CASES = [
  { route: "20", expect: "4m", at: 242 },
  { route: "15", expect: "2m", at: 95, soon: true },
  { route: "8", expect: null, at: -60 }, // the call has passed
  { route: "10", expect: null, skipped: true }, // canceled / skipped
  { route: "52", expect: null }, // no prediction
  { route: "9", expect: null, at: 720 }, // twelve minutes: over the longest wait shown
  { route: "32", expect: null, at: 180, uncertain: true }, // no real position
  { route: "44", expect: "3m", at: 180, loop: true }, // visits the stop twice: first visit passed
  { route: "0", expect: "now", at: 20, soon: true },
  { route: "6", expect: null, guessed: true, at: 180 } // route is a guess
];
const spread = ([lat, lng], i, n) => [lat + 0.00075 * (Math.floor(i / 4) - 1) + 0.0001 * (i % 4), lng + 0.0011 * ((i % 4) - 1.5)];
const caseRows = (centre) => CASES.map((c, i) => {
  const [lat, lng] = spread(centre, i, CASES.length);
  const r = row({ id: `70${String(i).padStart(2, "0")}`, route: c.guessed ? "" : c.route, trip: c.guessed ? "" : `tc${i}`, lat, lng });
  r[13] = ["Eastbound", "Westbound", "Northbound", "Southbound"][i % 4];
  if (c.guessed) r[14] = c.route;
  if (c.uncertain) r[22] = 1;
  return r;
});
const crowdRows = (centre, n) => Array.from({ length: n }, (_, i) => {
  const a = i * 2.4, rad = 0.0002 + 0.0002 * (i % 7);
  const r = row({ id: `80${String(i).padStart(2, "0")}`, route: ["15", "20", "16", "10", "0", "6", "44", "9", "FF4", "A"][i % 10], trip: `tx${i}`, lat: centre[0] + rad * Math.sin(a) * 0.7, lng: centre[1] + rad * Math.cos(a) });
  r[13] = ["Eastbound", "Westbound", "Northbound", "Southbound"][i % 4];
  return r;
});

const browser = await webkit.launch();

// What the page shows on each marker: its badge text and bubble.
const readBadges = (page) => page.evaluate(() => [...document.querySelectorAll(".vehicle-marker-wrap")].map((w) => {
  const badge = w.querySelector(".vehicle-badge"), dot = w.querySelector(".arr-dot");
  const b = dot?.getBoundingClientRect(), g = badge?.getBoundingClientRect();
  return {
    label: badge ? [...badge.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() : null,
    dot: dot ? dot.textContent : null, coming: w.classList.contains("arr-coming"), soon: w.classList.contains("arr-soon"),
    hidden: getComputedStyle(w).display === "none", z: Number(w.closest(".leaflet-marker-icon")?.style.zIndex),
    dotBox: b ? { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height } : null,
    badgeBox: g ? { l: g.left, r: g.right, t: g.top, b: g.bottom } : null
  };
}));

async function scenario({ scheme, spot, rows, geolocation = true, zoom = 16, tag, shotName }) {
  const centre = SPOTS[spot];
  const context = await browser.newContext({
    viewport: { width: 402, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme,
    ...(geolocation ? { geolocation: { latitude: centre[0], longitude: centre[1] }, permissions: ["geolocation"] } : {})
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  const seen = { cardAt: null };
  await useFixedFeed(context, page, () => rows);
  const state = { watch: null, alerts: undefined, mode: "fresh", ids: [] };
  const cardAt = (stops, over = {}) => ({ v: 2, kind: "stops", at: Date.now(), feed: nowS() - 15, stops, ...over });
  const build = () => {
    const stops = {};
    const ids = state.ids;
    if (!ids.length) return cardAt(stops);
    if (state.fill) {
      state.fill(stops, ids);
    } else {
      CASES.forEach((c, i) => {
        const id = routeStop(c.route, centre);
        if (!id) { fail(`no stop within 400 m of ${spot} for route ${c.route}`); return; }
        stops[id] ??= { times: [] };
        const trip = `tc${i}`;
        if (c.skipped) (stops[id].skipped ??= []).push(trip);
        else if (c.at !== undefined && !c.guessed) {
          if (c.loop) stops[id].times.push([trip, nowS() - 600, c.route]);
          stops[id].times.push([trip, nowS() + c.at, c.route]);
        }
      });
    }
    return cardAt(stops, state.mode === "stale" ? { feed: nowS() - 400 } : {});
  };
  await page.routeWebSocket(/for=card/, (ws) => {
    if (seen.cardAt === null) seen.cardAt = Date.now();
    let timer = null;
    const send = () => { try { ws.send(JSON.stringify(build())); } catch { /* closed */ } };
    ws.onMessage((raw) => {
      let m = null;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (Array.isArray(m?.watch)) { state.watch = m.watch; state.alerts = m.alerts; state.ids = m.watch; send(); clearInterval(timer); timer = setInterval(send, 2000); }
    });
    ws.onClose(() => clearInterval(timer));
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  await page.evaluate(([la, lo, z]) => window.__leafletMap.setView([la, lo], z, { animate: false }), [...centre, zoom]);
  return { page, context, state, centre, seen, shot: (name) => page.screenshot({ path: `${out}/${name}-${scheme}.png`, animations: "disabled", timeout: 20_000 }) };
}

for (const scheme of ["dark", "light"]) {
  const tag = (m) => `${scheme}: ${m}`;

  // The cases at 16th & California.
  {
    const s = await scenario({ scheme, spot: "16th & California", rows: caseRows(SPOTS["16th & California"]) });
    const { page, state } = s;
    await page.waitForFunction(() => window.__perf?.firstVehicle != null, null, { timeout: 30_000 }).catch(() => fail(tag("no vehicles drawn")));
    await page.waitForFunction(() => document.querySelectorAll(".arr-dot").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag("no bubble appeared")));
    await page.waitForTimeout(1500);
    const timing = await page.evaluate(() => ({
      mark: performance.getEntriesByName("first-vehicles")[0]?.startTime ?? null,
      origin: performance.timeOrigin,
      file: performance.getEntriesByType("resource").find((r) => /near-stops/.test(r.name))?.startTime ?? null
    }));
    timing.card = s.seen.cardAt === null ? null : s.seen.cardAt - timing.origin;
    if (timing.mark == null) fail(tag("no first-vehicles mark"));
    else {
      if (timing.card != null && timing.card < timing.mark) fail(tag(`the prediction socket opened (${timing.card.toFixed(0)} ms) before the first vehicles were drawn (${timing.mark.toFixed(0)} ms)`));
      if (timing.file != null && timing.file < timing.mark) fail(tag(`the stops file was fetched (${timing.file.toFixed(0)} ms) before the first vehicles were drawn (${timing.mark.toFixed(0)} ms)`));
    }
    console.log(tag(`first vehicles at ${timing.mark?.toFixed(0)} ms; stops file at ${timing.file?.toFixed(0)} ms; prediction socket at ${timing.card?.toFixed(0)} ms`));
    if (!state.watch || state.watch.length < 1 || state.watch.length > 40) fail(tag(`watched stops: ${JSON.stringify(state.watch)}`));
    if (state.alerts !== false) fail(tag(`the watch request does not say alerts:false: ${state.alerts}`));
    console.log(tag(`watching ${state.watch?.length} stop ids: ${state.watch?.join(",")}`));

    const badges = await readBadges(page);
    for (const c of CASES) {
      const label = c.guessed ? c.route : c.route;
      const b = badges.find((x) => x.label === label);
      if (!b) { fail(tag(`no badge for route ${label}`)); continue; }
      if (b.dot !== c.expect) fail(tag(`route ${label}: bubble ${JSON.stringify(b.dot)}, expected ${JSON.stringify(c.expect)}`));
      if (c.expect && (!b.coming || b.soon !== Boolean(c.soon))) fail(tag(`route ${label}: classes coming=${b.coming} soon=${b.soon}, expected soon=${Boolean(c.soon)}`));
      if (!c.expect && (b.coming || b.soon)) fail(tag(`route ${label}: gold tip without a bubble`));
      if (b.dotBox && b.badgeBox) {
        const w = b.dotBox.w, h = b.dotBox.h;
        if (h < 14 || h > 18 || w > 36) fail(tag(`route ${label}: bubble ${w.toFixed(1)}x${h.toFixed(1)}px`));
        if (!(b.dotBox.r > b.badgeBox.r && b.dotBox.t < b.badgeBox.t + 4 && b.dotBox.b < b.badgeBox.b - 6)) fail(tag(`route ${label}: bubble not at the badge's top-right corner`));
        if (b.dotBox.b > b.badgeBox.t + 0.25 * (b.badgeBox.b - b.badgeBox.t)) fail(tag(`route ${label}: the bubble covers the route number`));
        if (b.dotBox.l < (b.badgeBox.l + b.badgeBox.r) / 2) fail(tag(`route ${label}: the bubble reaches across the badge`));
      }
    }
    // Every vehicle with a bubble is above every vehicle without one, whichever is further south.
    const layers = badges.filter((b) => !b.hidden && b.label), over = layers.filter((b) => b.dot), under = layers.filter((b) => !b.dot);
    const lowest = Math.min(...over.map((b) => b.z)), highest = Math.max(...under.map((b) => b.z));
    if (!over.length || !under.length || !(lowest > highest)) fail(tag(`layer order: lowest vehicle with a bubble ${lowest}, highest without ${highest}`));
    at("screenshot");
    await s.shot("1-bubbles");
    at("reduced motion");
    // The glow is off under reduced motion.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const anim = await page.evaluate(() => { const e = document.querySelector(".arr-soon .vehicle-direction-bulge"); return e ? getComputedStyle(e).animationName : "none-found"; });
    if (anim !== "none") fail(tag(`reduced motion: the soon tip still animates (${anim})`));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const anim2 = await page.evaluate(() => { const e = document.querySelector(".arr-soon .vehicle-direction-bulge"); return e ? getComputedStyle(e).animationName : "none-found"; });
    if (!/glow/.test(anim2)) fail(tag(`the soon tip does not glow (${anim2})`));

    at("zoom out");
    await page.evaluate(() => window.__leafletMap.setZoom(13, { animate: false }));
    await page.waitForTimeout(800);
    if ((await readBadges(page)).some((b) => b.dot)) fail(tag("bubbles are drawn at zoom 13"));
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 16, { animate: false }), s.centre);
    await page.waitForFunction(() => document.querySelectorAll(".arr-dot").length > 0, null, { timeout: 15_000 }).catch(() => fail(tag("bubbles did not come back at zoom 16")));

    at("stale");
    state.mode = "stale";
    await page.waitForFunction(() => document.querySelectorAll(".arr-dot").length === 0, null, { timeout: 15_000 }).catch(() => fail(tag("a stale feed still shows bubbles")));
    await s.context.close();
  }

  at("no position");
  // No position: nothing is fetched, watched or drawn.
  {
    const s = await scenario({ scheme, spot: "16th & California", rows: caseRows(SPOTS["16th & California"]), geolocation: false });
    await s.page.waitForFunction(() => window.__perf?.firstVehicle != null, null, { timeout: 30_000 }).catch(() => fail(tag("(no position) no vehicles drawn")));
    await s.page.waitForTimeout(4000);
    const d = await s.page.evaluate(() => ({ dots: document.querySelectorAll(".arr-dot").length, stops: window.__arrivalStops, file: performance.getEntriesByType("resource").some((r) => /near-stops/.test(r.name)) }));
    if (d.dots || d.stops.length || s.seen.cardAt !== null || d.file) fail(tag(`no position, yet: ${JSON.stringify(d)}`));
    await s.context.close();
  }

  // The crowded cases: every bus has a prediction; how it looks.
  for (const [spot, name] of [["Civic Center", "2-crowded-civic"], ["Union Station", "3-crowded-union"]]) {
    const centre = SPOTS[spot];
    at(`crowded ${spot}`);
    const s = await scenario({ scheme, spot, rows: crowdRows(centre, 36) });
    // The station's own gates carry no bubbles; the street stops around it do.
    const gates = new Set(STATION_GATES[spot]);

    s.state.fill = (stops) => crowdRows(centre, 36).forEach((r, i) => { const id = routeStop(r[1], centre); if (id) (stops[id] ??= { times: [] }).times.push([r[2], nowS() + 40 + 50 * (i % 11), r[1]]); });
    await s.page.waitForFunction(() => document.querySelectorAll(".arr-dot").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag(`${spot}: no bubble appeared`)));
    await s.page.waitForTimeout(1500);
    const badges = await readBadges(s.page);
    const shown = badges.filter((b) => b.dot).length;
    console.log(tag(`${spot}: ${badges.length} badges drawn, ${shown} with a bubble; watching ${s.state.watch?.length} stop ids`));
    if (!s.state.watch?.some((id) => gates.has(id))) fail(tag(`${spot}: the station's gates are not among the watched stops, so this proves nothing`));
    const most = crowdRows(centre, 36).filter((r) => { const id = routeStop(r[1], centre); return id && !gates.has(id); }).length;
    if (!(shown > 0 && shown <= Math.min(most, 12))) fail(tag(`${spot}: ${shown} bubbles, expected 1 to ${Math.min(most, 12)} (buses for the station's own gates carry none; the cap is 12)`));
    await s.shot(name);
    await s.context.close();
  }
}


// The cap at 16th & Stout (the spot the rule was made for), zoom 15: more buses than the cap are due, none beyond it is drawn.
for (const scheme of ["dark"]) {
  const tag = (m) => `${scheme}: ${m}`;
  const spot = "16th & Stout", centre = SPOTS[spot];
  at(`cap at ${spot}`);
  const routesHere = ["15", "19", "0", "48", "52", "6", "20", "1", "10", "9", "FREE", "ART", "49", "83L", "43", "38", "28", "32", "44", "8"];
  // A grid, so no two buses sit close enough to be folded into one marker.
  const mk = () => Array.from({ length: 40 }, (_, i) => {
    const r = row({ id: `90${String(i).padStart(2, "0")}`, route: routesHere[i % routesHere.length], trip: `tz${i}`, lat: centre[0] + 0.003 * (Math.floor(i / 5) - 3.5), lng: centre[1] + 0.004 * ((i % 5) - 2) });
    r[13] = ["Eastbound", "Westbound", "Northbound", "Southbound"][i % 4];
    return r;
  });
  const s = await scenario({ scheme, spot, rows: mk(), zoom: 15 });
  s.state.fill = (stops) => mk().forEach((r, i) => { const id = routeStop(r[1], centre); if (id) (stops[id] ??= { times: [] }).times.push([r[2], nowS() + 40 + 12 * i, r[1]]); });
  await s.page.waitForFunction(() => document.querySelectorAll(".arr-dot").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag(`${spot}: no bubble appeared`)));
  await s.page.waitForTimeout(2500);
  const badges = await readBadges(s.page);
  const shown = badges.filter((b) => b.dot).length;
  const due = mk().filter((r) => routeStop(r[1], centre)).length;
  console.log(tag(`${spot}: ${badges.length} badges drawn, ${due} buses due, ${shown} bubbles, watching ${s.state.watch?.length} stop ids`));
  if (shown !== 12) fail(tag(`${spot}: ${shown} bubbles, expected exactly the cap (12) with ${due} buses due`));
  if (!s.state.watch || s.state.watch.length > 40) fail(tag(`${spot}: watched ${s.state.watch?.length} stop ids`));
  await s.shot("4-stout-z15-402");
  await s.context.close();
}

await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
if (failed) { console.log("arrival bubble check FAILED"); process.exit(1); }
console.log("arrival bubble check passed");
process.exit(0);
