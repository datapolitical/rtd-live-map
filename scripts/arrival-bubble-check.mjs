// The arrival-minutes sign on buses ("4m"): the badge grows to the right with a dark inset holding the minutes (WebKit, scripted feed and
// scripted predictions, 402 wide, dark and light).
//   - nothing starts before the first vehicles are drawn (the near-stops file and the prediction socket come after)
//   - at a known position: the page watches at most 40 stops, predictions only (alerts:false), and each bus gets the right sign:
//     "4m", "2m" with the slow glow (soon), "3m" for a loop's second visit, "now" under a minute
//   - no sign for: a call that has passed, a skipped (canceled) trip, no prediction, a wait over the longest shown,
//     a guessed route, an uncertain position
//   - the sign as drawn: the route number is not covered by its own sign and stays centred on the vehicle's point whatever the minutes
//     do; digits 11px bold, the "m" 8px on the same baseline, "now" 9.5px on gold; the heading pointer in the right place for all four directions
//   - a crowd of buses carrying minutes (pairs on top of each other, a pile of three, all four directions, "now", "10m", "15L", "ART", the G
//     and A lines): buses that overlap slide apart (at most 11 px each way, never the selected one), all are readable, the one arriving
//     sooner is on top, a tap lands on the badge it is on, and everything goes back when the minutes go; screenshots at 402 wide, 3x, dark and light
//   - a stale feed takes every sign away; so does zooming out; so does no position at all
//   - the crowded cases (Civic Center, Union Station): screenshots, signs counted, never more than the cap (12)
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

// What the page shows on each marker: its badge text and sign, and where everything is drawn (all boxes in CSS px).
const readBadges = (page) => page.evaluate(async () => {
  // A badge slides over 0.2s: read once the slides have finished, so the boxes are where the badges end up.
  await Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {})));
  const box = (r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height });
  return [...document.querySelectorAll(".vehicle-marker-wrap")].map((w) => {
    const badge = w.querySelector(".vehicle-badge"), sign = badge?.querySelector(":scope > .arr-sign") ?? null;
    const textNode = badge ? [...badge.childNodes].find((n) => n.nodeType === 3) : null;
    const range = (node) => { if (!node) return null; const r = document.createRange(); r.selectNodeContents(node); return box(r.getBoundingClientRect()); };
    const dir = ["east", "west", "north", "south"].find((d) => w.classList.contains(`vehicle-direction-${d}`)) ?? null;
    const tipEl = dir === "east" && sign ? sign.querySelector(".vehicle-direction-bulge") : w.querySelector(".vehicle-badge-shell > .vehicle-direction-bulge");
    const icon = w.closest(".leaflet-marker-icon");
    const ir = icon?.getBoundingClientRect();
    const pseudo = sign ? getComputedStyle(sign, "::before") : null;
    const text = sign?.querySelector(".arr-text"), unit = sign?.querySelector(".arr-m");
    let baselines = null;
    if (text) { // zero-size probes sit on the line's baseline: the digits' and the "m"'s must be the same one
      const probe = () => { const p = document.createElement("span"); p.style.cssText = "display:inline-block;width:0;height:0"; return p; };
      const p1 = probe(), p2 = probe();
      text.prepend(p1);
      (unit ?? text).append(p2);
      baselines = { digits: p1.getBoundingClientRect().bottom, unit: p2.getBoundingClientRect().bottom };
      p1.remove(); p2.remove();
    }
    return {
      label: badge ? [...badge.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() : null,
      dot: sign ? sign.textContent : null, coming: w.classList.contains("arr-coming"), soon: w.classList.contains("arr-soon"),
      now: w.classList.contains("arr-now"), selected: w.classList.contains("vehicle-selected"), dir,
      hidden: getComputedStyle(w).display === "none", z: Number(icon?.style.zIndex),
      nudge: { x: parseFloat(w.style.getPropertyValue("--nudge-x")) || 0, y: parseFloat(w.style.getPropertyValue("--nudge-y")) || 0 },
      point: ir ? { x: ir.left + ir.width / 2, y: ir.top + ir.height / 2 } : null,
      badgeBox: badge ? box(badge.getBoundingClientRect()) : null,
      signBox: sign ? box(sign.getBoundingClientRect()) : null,
      numBox: range(textNode),
      digitsBox: text ? range([...text.childNodes].find((n) => n.nodeType === 3)) : null,
      unitBox: unit ? box(unit.getBoundingClientRect()) : null,
      tipBox: tipEl ? box(tipEl.getBoundingClientRect()) : null, tipShown: tipEl ? getComputedStyle(tipEl).display !== "none" : null,
      style: sign ? {
        digits: { size: getComputedStyle(text).fontSize, weight: getComputedStyle(text).fontWeight, color: getComputedStyle(text).color },
        unitSize: unit ? getComputedStyle(unit).fontSize : null,
        insetLeft: parseFloat(pseudo.left), insetHeight: parseFloat(pseudo.height), insetBg: pseudo.backgroundColor,
        insetRight: parseFloat(pseudo.borderTopRightRadius), insetLeftRadius: parseFloat(pseudo.borderTopLeftRadius),
        signBg: getComputedStyle(sign).backgroundColor, vehicleColor: getComputedStyle(w).getPropertyValue("--vehicle-color").trim(), badgeBg: getComputedStyle(badge).backgroundColor,
        borderColor: getComputedStyle(sign).borderTopColor, ring: getComputedStyle(sign, "::after").boxShadow,
        badgeBorderColor: getComputedStyle(badge).borderTopColor, badgeRing: getComputedStyle(badge).boxShadow
      } : null,
      badgeRadius: badge ? getComputedStyle(badge).borderTopRightRadius : null,
      baselines, badgeHasSign: Boolean(sign)
    };
  });
});

// What the sign must look like on a bus that carries one. Returns the list of what is wrong.
const checkSign = (b) => {
  const bad = [];
  if (!b.signBox || !b.badgeBox || !b.numBox || !b.style) return ["no sign drawn"];
  const near = (a, c, tol, what) => { if (!(Math.abs(a - c) <= tol)) bad.push(`${what}: ${a.toFixed(2)} vs ${c.toFixed(2)}`); };
  const st = b.style;
  // One badge, the same height; the sign carries on from the number's own right end.
  near(b.signBox.h, 22, 0.6, "sign height"); near(b.badgeBox.h, 22, 0.6, "badge height"); near(b.signBox.t, b.badgeBox.t, 0.6, "sign top against badge top");
  // The number's box is not covered by its own sign (the inset starts after it), and it is centred on the vehicle's point.
  if (b.signBox.l < b.numBox.r - 0.5) bad.push(`the sign starts inside the number (${b.signBox.l.toFixed(1)} < ${b.numBox.r.toFixed(1)})`);
  if (b.signBox.l + st.insetLeft < b.numBox.r + 3) bad.push(`the inset starts ${(b.signBox.l + st.insetLeft - b.numBox.r).toFixed(1)}px after the number, expected 3.6`);
  near((b.numBox.l + b.numBox.r) / 2 - b.nudge.x, b.point.x, 0.5, "the number's centre across, from the vehicle's point");
  near((b.numBox.t + b.numBox.b) / 2 - b.nudge.y, b.point.y, 0.5, "the number's centre up and down, from the vehicle's point");
  // The inset: 16 high, straight on the left, round (about 7px) on the right; the route colour is the rim round it.
  near(st.insetHeight, 16, 0.1, "inset height"); near(st.insetLeftRadius, 0, 0.1, "inset left radius"); near(st.insetRight, 7.2, 0.3, "inset right radius");
  if (st.signBg !== st.badgeBg) bad.push(`the rim ${st.signBg} is not the badge's colour ${st.badgeBg}`);
  // The text: digits 11px bold gold, "m" 8px on the same baseline; "now" 9.5px dark on solid gold.
  if (b.now) {
    if (st.digits.size !== "9.5px" || st.digits.color !== "rgb(11, 10, 9)" || st.insetBg !== "rgb(255, 212, 59)") bad.push(`"now" drawn ${JSON.stringify(st.digits)} on ${st.insetBg}`);
  } else {
    if (st.digits.size !== "11px" || st.digits.weight !== "700" || st.digits.color !== "rgb(255, 207, 63)") bad.push(`digits drawn ${JSON.stringify(st.digits)}`);
    if (st.unitSize !== "8px") bad.push(`the "m" is ${st.unitSize}, expected 8px`);
    if (st.insetBg !== "rgb(11, 10, 9)") bad.push(`inset ${st.insetBg}`);
    if (b.baselines && Math.abs(b.baselines.digits - b.baselines.unit) > 0.1) bad.push(`the "m" is off the digits' baseline (${b.baselines.digits} vs ${b.baselines.unit})`);
    if (b.unitBox && b.digitsBox) near(b.unitBox.l - b.digitsBox.r, 0.3, 0.6, "gap before the m");
    near(b.digitsBox.t, b.numBox.t, 0.6, "digits against the route number, top");
  }
  // 3px before the text, 5px after it to the outer edge.
  const textL = b.now ? b.digitsBox.l : b.digitsBox.l, textR = b.now ? b.digitsBox.r : b.unitBox.r;
  near(textL - (b.signBox.l + st.insetLeft), 3, 0.6, "space before the text");
  near(b.signBox.r - textR, 5, 0.8, "space after the text");
  return bad;
};

// The heading pointer: yellow, at the right end of the whole badge heading east, at the left end heading west, and centred on the route number
// (not on the wider badge) heading up or down.
const checkTip = (b) => {
  const bad = [], t = b.tipBox;
  if (!t || !b.tipShown) return ["no pointer shown"];
  const near = (a, c, tol, what) => { if (!(Math.abs(a - c) <= tol)) bad.push(`${what}: ${a.toFixed(2)} vs ${c.toFixed(2)}`); };
  const whole = { l: b.badgeBox.l, r: b.signBox ? b.signBox.r : b.badgeBox.r, t: b.badgeBox.t, b: b.badgeBox.b };
  const number = { cx: (b.badgeBox.l + b.badgeBox.r) / 2 };
  if (b.dir === "east") { near(t.r - whole.r, 9, 1, "east pointer beyond the right end"); near((t.t + t.b) / 2, (whole.t + whole.b) / 2, 0.6, "east pointer centred up and down"); }
  if (b.dir === "west") { near(whole.l - t.l, 9, 1, "west pointer beyond the left end"); near((t.t + t.b) / 2, (whole.t + whole.b) / 2, 0.6, "west pointer centred up and down"); }
  if (b.dir === "north") { near(whole.t - t.t, 9, 1, "north pointer above the top"); near((t.l + t.r) / 2, number.cx, 0.6, "north pointer centred on the number"); }
  if (b.dir === "south") { near(t.b - whole.b, 9, 1, "south pointer below the bottom"); near((t.l + t.r) / 2, number.cx, 0.6, "south pointer centred on the number"); }
  return bad;
};

async function scenario({ scheme, spot, rows, geolocation = true, zoom = 16, dsf = 2, tag, shotName }) {
  const centre = SPOTS[spot];
  const context = await browser.newContext({
    viewport: { width: 402, height: 800 }, deviceScaleFactor: dsf, hasTouch: true, isMobile: true, colorScheme: scheme,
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
    await page.waitForFunction(() => document.querySelectorAll(".arr-sign").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag("no bubble appeared")));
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
      if (c.expect) {
        for (const m of checkSign(b)) fail(tag(`route ${label}: ${m}`));
        for (const m of checkTip(b)) fail(tag(`route ${label}: ${m}`));
        const total = b.signBox.r - b.badgeBox.l;
        if (/^\d\d$/.test(label) && /^\dm$/.test(c.expect) && !(total > 42 && total < 49)) fail(tag(`route ${label}: ${c.expect} sign is ${total.toFixed(1)}px wide in all, expected about 45`));
      } else {
        // A bus without minutes looks as it always did: no sign, the round-ended badge, its own pointer.
        if (b.badgeHasSign || b.badgeRadius !== "10px" || (b.dir === "east" && b.tipShown === false)) fail(tag(`route ${label}: a bus without minutes changed its look (sign ${b.badgeHasSign}, radius ${b.badgeRadius}, pointer shown ${b.tipShown})`));
      }
    }
    // Every vehicle with minutes is above every vehicle without them, whichever is further south.
    const layers = badges.filter((b) => !b.hidden && b.label), over = layers.filter((b) => b.dot), under = layers.filter((b) => !b.dot);
    const lowest = Math.min(...over.map((b) => b.z)), highest = Math.max(...under.map((b) => b.z));
    if (!over.length || !under.length || !(lowest > highest)) fail(tag(`layer order: lowest vehicle with minutes ${lowest}, highest without ${highest}`));
    at("screenshot");
    await s.shot("1-bubbles");
    at("reduced motion");
    // The glow is off under reduced motion.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const anim = await page.evaluate(() => { const e = document.querySelector(".arr-soon .vehicle-direction-bulge"); return e ? getComputedStyle(e).animationName : "none-found"; });
    if (anim !== "none") fail(tag(`reduced motion: the soon tip still animates (${anim})`));
    const still = await page.evaluate(() => getComputedStyle(document.querySelector(".vehicle-badge-shell")).transitionDuration);
    if (still !== "0s") fail(tag(`reduced motion: the badges still ease when they slide (${still})`));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const eases = await page.evaluate(() => getComputedStyle(document.querySelector(".vehicle-badge-shell")).transitionDuration);
    if (eases !== "0.2s") fail(tag(`the badges slide with an ease of ${eases}, expected 0.2s`));
    const anim2 = await page.evaluate(() => { const e = document.querySelector(".arr-soon .vehicle-direction-bulge"); return e ? getComputedStyle(e).animationName : "none-found"; });
    if (!/glow/.test(anim2)) fail(tag(`the soon tip does not glow (${anim2})`));

    at("zoom out");
    await page.evaluate(() => window.__leafletMap.setZoom(13, { animate: false }));
    await page.waitForTimeout(800);
    if ((await readBadges(page)).some((b) => b.dot)) fail(tag("bubbles are drawn at zoom 13"));
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 16, { animate: false }), s.centre);
    await page.waitForFunction(() => document.querySelectorAll(".arr-sign").length > 0, null, { timeout: 15_000 }).catch(() => fail(tag("bubbles did not come back at zoom 16")));

    at("stale");
    const withMinutes = await readBadges(page);
    state.mode = "stale";
    await page.waitForFunction(() => document.querySelectorAll(".arr-sign").length === 0, null, { timeout: 15_000 }).catch(() => fail(tag("a stale feed still shows bubbles")));
    // The route number does not move when the minutes go (nor, so, when they come): the same place within half a pixel.
    const without = await readBadges(page);
    for (const c of CASES.filter((x) => x.expect)) {
      const a = withMinutes.find((x) => x.label === c.route), z = without.find((x) => x.label === c.route);
      if (!a?.numBox || !z?.numBox) { fail(tag(`route ${c.route}: no badge to compare when the minutes went`)); continue; }
      const dx = Math.abs((a.numBox.l + a.numBox.r) / 2 - a.nudge.x - (z.numBox.l + z.numBox.r) / 2), dy = Math.abs((a.numBox.t + a.numBox.b) / 2 - a.nudge.y - (z.numBox.t + z.numBox.b) / 2);
      if (dx > 0.5 || dy > 0.5) fail(tag(`route ${c.route}: the number moved ${dx.toFixed(2)}, ${dy.toFixed(2)}px when the minutes went`));
    }
    if (without.some((b) => b.nudge.x !== 0 || b.nudge.y !== 0 || b.badgeHasSign || (b.badgeRadius && b.badgeRadius !== "10px"))) fail(tag("a badge kept a slide, a sign or a flat end after the minutes went"));
    await s.context.close();
  }

  at("no position");
  // No position: nothing is fetched, watched or drawn.
  {
    const s = await scenario({ scheme, spot: "16th & California", rows: caseRows(SPOTS["16th & California"]), geolocation: false });
    await s.page.waitForFunction(() => window.__perf?.firstVehicle != null, null, { timeout: 30_000 }).catch(() => fail(tag("(no position) no vehicles drawn")));
    await s.page.waitForTimeout(4000);
    const d = await s.page.evaluate(() => ({ dots: document.querySelectorAll(".arr-sign").length, stops: window.__arrivalStops, file: performance.getEntriesByType("resource").some((r) => /near-stops/.test(r.name)) }));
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
    await s.page.waitForFunction(() => document.querySelectorAll(".arr-sign").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag(`${spot}: no bubble appeared`)));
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


// The crowd, like the rush-hour pictures the sign was chosen with (16th & Stout, zoom 15, 3x): twelve buses carry minutes, nine do not.
// [route, heading, px across from the screen centre, px down, minutes (a number, "now", or null for none)]. Pairs on top of each other (43 and 48,
// G and A almost on the same spot), a pile of three (15, 48, 15L going west), all four headings, "now", "10m", a "15L", an "ART", the G Line
// (yellow) and the A Line (light blue).
const CROWD = [
  ["15", "Eastbound", -35, -230, 2], ["43", "Westbound", -20, -120, 3], ["48", "Southbound", 5, -112, "now"], ["38", "Northbound", -75, 5, "now"],
  ["15L", "Eastbound", 55, -55, "now"], ["20", "Eastbound", -130, 95, 10], ["ART", "Northbound", 105, 90, 4],
  ["15", "Westbound", 55, 225, 2], ["48", "Westbound", 58, 237, 2], ["15L", "Westbound", 61, 249, 2],
  ["G", "Southbound", -105, 215, 3], ["A", "Eastbound", -103, 217, 5],
  ["10", "Northbound", -150, -40, null], ["0", "Northbound", -35, 65, null], ["43", "Eastbound", -5, -55, null], ["FMR", "Southbound", 70, -150, null],
  ["20", "Westbound", 145, -10, null], ["20", "Eastbound", 150, 140, null], ["10", "Southbound", 135, 175, null], ["38", "Northbound", 150, -190, null], ["0L", "Northbound", 80, 290, null]
];
const crowdRowsAt = (centre, zoom) => {
  const k = 360 / (256 * 2 ** zoom);
  return CROWD.map(([route, heading, x, y], i) => {
    const r = row({ id: `95${String(i).padStart(2, "0")}`, route, trip: `tw${i}`, lat: centre[0] - y * k * Math.cos(centre[0] * Math.PI / 180), lng: centre[1] + x * k });
    r[13] = heading;
    return r;
  });
};

for (const scheme of ["dark", "light"]) {
  const tag = (m) => `${scheme}: ${m}`;
  at(`sign crowd (${scheme})`);
  const spot = "16th & Stout", centre = SPOTS[spot], zoom = 15;
  const rows = crowdRowsAt(centre, zoom);
  const s = await scenario({ scheme, spot, rows, zoom, dsf: 3 });
  const { page } = s;
  let variant = 0;
  const wanted = CROWD.map((c, i) => ({ c, i })).filter(({ c }) => c[4] !== null);
  s.state.fill = (stops, ids) => {
    wanted.forEach(({ c, i }, n) => {
      const alt = [10, "now", 4, 7, "now", 2, 6, 10, 3, 9, 5, "now"][n];
      const m = variant ? alt : c[4];
      for (const id of ids) (stops[id] ??= { times: [] }).times.push([`tw${i}`, nowS() + (m === "now" ? 20 : m * 60 + 5)]);
    });
  };
  await page.waitForFunction(() => document.querySelectorAll(".arr-sign").length === 12, null, { timeout: 30_000 }).catch(() => fail(tag("the crowd: twelve signs did not appear")));
  await page.waitForTimeout(1500);
  const crowdChecks = async (what) => {
    const all = await readBadges(page);
    const signs = all.filter((b) => b.badgeHasSign);
    if (signs.length !== 12) fail(tag(`${what}: ${signs.length} signs, expected 12`));
    for (const b of signs) {
      for (const m of checkSign(b)) fail(tag(`${what}, ${b.label} ${b.dot}: ${m}`));
      for (const m of checkTip(b)) fail(tag(`${what}, ${b.label} ${b.dot}: ${m}`));
    }
    // Both readable: no two overlap by more than a pixel across and up and down; nobody is further than 11px from its place.
    const boxOf = (b) => ({ l: b.badgeBox.l, r: b.signBox.r, t: b.badgeBox.t, b: b.badgeBox.b });
    let slid = 0;
    for (let i = 0; i < signs.length; i++) {
      for (let j = 0; j < i; j++) {
        const p = boxOf(signs[i]), q = boxOf(signs[j]);
        const ox = Math.min(p.r, q.r) - Math.max(p.l, q.l), oy = Math.min(p.b, q.b) - Math.max(p.t, q.t);
        if (ox > 1.6 && oy > 1.6) fail(tag(`${what}: ${signs[i].label} ${signs[i].dot} and ${signs[j].label} ${signs[j].dot} still overlap (${ox.toFixed(1)} x ${oy.toFixed(1)}px)`));
      }
      if (Math.abs(signs[i].nudge.x) > 11.01 || Math.abs(signs[i].nudge.y) > 11.01) fail(tag(`${what}: ${signs[i].label} is ${signs[i].nudge.x}, ${signs[i].nudge.y}px from its place, over 11`));
      if (signs[i].nudge.x || signs[i].nudge.y) slid++;
    }
    if (slid < 4) fail(tag(`${what}: only ${slid} badges slid, the pairs and the pile should`));
    if (all.some((b) => !b.badgeHasSign && (b.nudge.x || b.nudge.y))) fail(tag(`${what}: a bus without minutes was slid`));
    // A pointer never covers another coming bus: where one lands on the badge of another that it does not overlap, that badge is above it
    // (unless that one points back, when the sooner is on top).
    const zOf = (b) => b.z;
    for (const p of signs) {
      for (const q of signs) {
        if (p === q || !p.tipBox || !p.tipShown) continue;
        const bp = boxOf(p), bq = boxOf(q);
        if (Math.min(bp.r, bq.r) - Math.max(bp.l, bq.l) > 1.6 && Math.min(bp.b, bq.b) - Math.max(bp.t, bq.t) > 1.6) continue; // the badges overlap: the sooner is on top
        const t = p.tipBox;
        const lands = (tip, box) => Math.min(tip.r, box.r) - Math.max(tip.l, box.l) > 1.6 && Math.min(tip.b, box.b) - Math.max(tip.t, box.t) > 1.6;
        if (!lands(t, bq)) continue;
        const back = q.tipBox && q.tipShown && lands(q.tipBox, bp);
        if (!back && !(zOf(q) > zOf(p))) fail(tag(`${what}: the pointer of ${p.label} ${p.dot} lands on ${q.label} ${q.dot} but is not under it`));
      }
    }
    console.log(tag(`${what}: ${signs.length} signs, ${slid} slid apart, farthest ${Math.max(...signs.map((b) => Math.hypot(b.nudge.x, b.nudge.y))).toFixed(1)}px`));
    return all;
  };
  let all = await crowdChecks("crowd");
  const dirs = new Set(all.filter((b) => b.badgeHasSign).map((b) => b.dir));
  for (const d of ["east", "west", "north", "south"]) if (!dirs.has(d)) fail(tag(`the crowd has no bus heading ${d} with minutes`));
  const texts = all.filter((b) => b.badgeHasSign).map((b) => `${b.label} ${b.dot}`);
  for (const want of ["15L now", "ART 4m", "20 10m", "G 3m", "A 5m"]) if (!texts.includes(want)) fail(tag(`the crowd lacks ${want} (has ${texts.join(", ")})`));
  const colourOf = (label) => all.find((b) => b.label === label && b.badgeHasSign)?.style?.badgeBg;
  if (colourOf("G") !== "rgb(246, 178, 33)") fail(tag(`the G Line is ${colourOf("G")}, expected yellow`));
  if (colourOf("A") !== "rgb(87, 193, 233)") fail(tag(`the A Line is ${colourOf("A")}, expected light blue`));
  // Of two that overlap, the one arriving sooner is on top ("48 now" over "43 3m").
  const b43 = all.find((b) => b.label === "43" && b.badgeHasSign), b48 = all.find((b) => b.label === "48" && b.dir === "south");
  if (!(b48?.z > b43?.z)) fail(tag(`48 (now) is not above 43 (3m): ${b48?.z} vs ${b43?.z}`));
  // The G Line's pointer (south) lands above the A: the top of the A's number belongs to the A's badge, not to the pointer.
  const bG = all.find((b) => b.label === "G" && b.badgeHasSign), bA = all.find((b) => b.label === "A" && b.badgeHasSign);
  if (!bG || !bA) fail(tag("no G/A pair in the crowd"));
  else {
    const covered = await page.evaluate(([x, y, index]) => {
      const hit = document.elementFromPoint(x, y)?.closest(".vehicle-marker-wrap");
      return hit ? [...document.querySelectorAll(".vehicle-marker-wrap")].indexOf(hit) !== index : true;
    }, [(bA.numBox.l + bA.numBox.r) / 2, bA.numBox.t + (bA.numBox.b - bA.numBox.t) * 0.3, all.indexOf(bA)]);
    if (covered) fail(tag("the top of the A's number is covered by another badge or pointer"));
    if (!(bA.z > bG.z)) fail(tag(`the A (${bA.z}) is not above the G (${bG.z}), whose pointer lands on it`));
  }
  at("crowd screenshot");
  await page.screenshot({ path: `${out}/crowd-${scheme}.png`, animations: "disabled", timeout: 30_000 });
  await page.screenshot({ path: `${out}/crowd-close-${scheme}.png`, animations: "disabled", timeout: 30_000, clip: { x: 0, y: 90, width: 402, height: 640 } });

  // The route number stays where it is when the minutes change (longer, shorter, "now"): checkSign holds it to the vehicle's point.
  at("crowd minutes change");
  variant = 1;
  await page.waitForFunction((texts) => [...document.querySelectorAll(".arr-sign")].map((e) => e.textContent).join() !== texts, all.filter((b) => b.badgeHasSign).map((b) => b.dot).join(), { timeout: 20_000 }).catch(() => fail(tag("the minutes did not change")));
  await page.waitForTimeout(1500);
  all = await crowdChecks("after the minutes changed");

  // A tap lands on the badge it is on, slid or not; the selected bus is not slid.
  at("crowd taps");
  const tapAt = async (b) => { await page.mouse.click((b.numBox.l + b.numBox.r) / 2, (b.numBox.t + b.numBox.b) / 2); await page.waitForTimeout(600); return readBadges(page); };
  for (const [label, dir] of [["43", "west"], ["48", "south"], ["48", "west"], ["15L", "west"]]) {
    const target = all.find((b) => b.label === label && b.dir === dir && b.badgeHasSign);
    if (!target) { fail(tag(`no ${label} heading ${dir} to tap`)); continue; }
    const after = await tapAt(target);
    const picked = after.filter((b) => b.selected);
    if (picked.length !== 1 || picked[0].label !== label || picked[0].dir !== dir) fail(tag(`tapping the ${label} heading ${dir} (slid ${target.nudge.x}, ${target.nudge.y}) selected ${picked.map((b) => `${b.label} ${b.dir}`).join(", ") || "nothing"}`));
    else {
      if (picked[0].nudge.x || picked[0].nudge.y) fail(tag(`the selected ${label} was slid (${picked[0].nudge.x}, ${picked[0].nudge.y})`));
      // the sign wears the same outline and rings as the number's own badge
      const st = picked[0].style;
      if (picked[0].badgeHasSign && (st.borderColor !== st.badgeBorderColor || st.ring !== st.badgeRing || !/0px 0px 0px 4px/.test(st.ring))) fail(tag(`the selected ${label}'s sign lacks the selection outline (${st.borderColor} vs the badge's ${st.badgeBorderColor}; ${st.ring} vs ${st.badgeRing})`));
    }
    all = after;
  }
  await s.context.close();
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
  await s.page.waitForFunction(() => document.querySelectorAll(".arr-sign").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag(`${spot}: no bubble appeared`)));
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
