// "Show me the stop" (WebKit, scripted feed, position and predictions; real photos from the photo host), at 375 and 402 px wide,
// dark and light:
//   - the list of stops with photos is fetched after the first vehicles, and only with a position
//   - the button: on the bus coming to a nearby stop that has a photo; none on a bus with no prediction, a guessed route, no
//     position, or a stop missing from the list
//   - no photo is fetched until the button is tapped (the card is open, the button showing, 0 photo requests)
//   - tap: the dialog opens with focus inside, the photo loads whole, as wide as the phone (a tall one: whole, centred), with
//     the stop's name and direction as alt text and caption
//   - closes by the X, a tap outside and Escape; focus goes back to the button; the card and the map stay as they were
//   - a photo that fails says "Photo didn't load" and Try again loads it
//   - how much taller the card is with the button
// Screenshots go to the output folder: the card with the button, the photo (a wide one, a tall one), the failure.
// Usage: PREVIEW_URL=https://... node scripts/stop-photo-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row, nowS, snap } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "stop-photo-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
let step = "start";
const at = (name) => { step = name; console.log("step: " + name); };
setTimeout(() => { console.log(`FAIL: the check stalled at "${step}"`); process.exit(1); }, 9 * 60_000).unref();

const WIDE_ID = "26149"; // stops whose photos are wide and tall (a real wide picture, a real portrait one)
const TALL_ID = "21181";
const WELTON_ID = "17711"; // 17th St & Welton St, route 15 toward Billings: the stop Chris tried in the preview
const photoFile = JSON.parse(fs.readFileSync(new URL("../public/stop-photos.json", import.meta.url), "utf8"));
const nearStops = JSON.parse(fs.readFileSync(new URL("../public/near-stops.json", import.meta.url), "utf8"));
const places = nearStops.groups;
// Minutes go to a bus on the stops its own route was chosen for (nearest stop within 400 m for each route and direction), so the bus
// coming to the photo's stop has to be a route that runs there: route 15 where the stop is one of its own, else the stop's first route.
const routeAt = (id) => {
  const g = places.find((p) => p[2].includes(id));
  const names = [...new Set((g?.[3] ?? []).map((c) => nearStops.routes[c >> 1]))];
  return names.includes(CASES.A.route) ? CASES.A.route : names[0] ?? CASES.A.route;
};
const centreOf = (id) => { const g = places.find((p) => p[2].includes(id)); return g ? [g[0] / 1e5, g[1] / 1e5] : null; };
const photoUrl = (id) => `${photoFile.base}${id}.webp`;
const nameOf = (id) => photoFile.names[photoFile.ids.indexOf(Number(id))];
const dirOf = (id) => photoFile.dirs[photoFile.ids.indexOf(Number(id))];

// One bus per case, around the person: A is coming to the stop, the rest have no button.
const CASES = {
  A: { route: "15", trip: "ta", dlat: 0.0012, dlng: 0 },
  C: { route: "20", trip: "tc", dlat: 0, dlng: 0.0016 }, // no prediction
  E: { route: "16", trip: "te", dlat: -0.0012, dlng: 0, guessed: true } // a guessed route
};
const caseRows = ([lat, lng], aRoute = CASES.A.route) => Object.entries(CASES).map(([k, c], i) => {
  const r = row({ id: `91${i}0`, route: c.guessed ? "" : k === "A" ? aRoute : c.route, trip: c.guessed ? "" : c.trip, lat: lat + c.dlat, lng: lng + c.dlng });
  r[13] = "Eastbound";
  if (c.guessed) r[14] = c.route;
  return r;
});

const browser = await webkit.launch();

async function scenario({ scheme, width, photoId, geolocation = true, listWithout = null, onPhoto = null, pickedStops = false }) {
  const centre = centreOf(photoId);
  const aRoute = routeAt(photoId);
  if (!centre) throw new Error(`stop ${photoId} is not in near-stops.json`);
  const context = await browser.newContext({
    viewport: { width, height: 812 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme,
    ...(geolocation ? { geolocation: { latitude: centre[0], longitude: centre[1] }, permissions: ["geolocation"] } : {})
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const log = { photo: 0, list: 0, listAt: null, errors: [] };
  page.on("pageerror", (e) => { log.errors.push(String(e.message).slice(0, 200)); console.log("pageerror: " + String(e.message).slice(0, 200)); });
  page.on("request", (r) => {
    if (/\.webp(\?|$)/.test(r.url()) && r.url().startsWith(photoFile.base)) log.photo += 1;
    if (r.url().endsWith("/stop-photos.json")) { log.list += 1; log.listAt = Date.now(); }
  });
  await context.route(`${photoFile.base}**`, (route) => (onPhoto ? onPhoto(route) : route.continue()));
  if (listWithout) {
    await context.route("**/stop-photos.json", async (route) => {
      const f = JSON.parse(JSON.stringify(photoFile)); const i = f.ids.indexOf(Number(listWithout));
      for (const k of ["ids", "names", "dirs"]) f[k].splice(i, 1);
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(f) });
    });
  }
  await useFixedFeed(context, page, () => caseRows(centre, aRoute));
  if (pickedStops) {
    // the bus's trip has three stops: one with a photo (wide), one without, one with a tall photo
    const at = (min) => Date.now() + min * 60_000;
    const stopsOf = ([la, lo]) => [
      [WIDE_ID, nameOf(WIDE_ID), 0.0005], ["1", "Stop without a photo", 0.0010], [TALL_ID, nameOf(TALL_ID), 0.0015], [WELTON_ID, nameOf(WELTON_ID), 0.0020]
    ].map(([id, name, d], i) => ({ stopId: id, stopName: name, stopSequence: i + 1, status: null, predictedArrival: at(5 + 5 * i), predictedDeparture: null, scheduledArrival: at(5 + 5 * i), scheduledDeparture: null, lat: la + d, lng: lo }));
    await page.routeWebSocket(/\/live\/stream(?!.*for=card)/, (ws) => {
      let seq = 0;
      const send = () => { try { ws.send(JSON.stringify(snap(++seq, caseRows(centre, aRoute)))); } catch { /* closed */ } };
      ws.onMessage((raw) => {
        let m = null;
        try { m = JSON.parse(String(raw)); } catch { return; }
        if (m?.type === "trip") ws.send(JSON.stringify({ type: "trip", tripId: m.tripId, at: Date.now(), stops: stopsOf(centre) }));
      });
      setTimeout(send, 50);
      const timer = setInterval(send, 5000);
      ws.onClose(() => clearInterval(timer));
    });
  }
  const state = { ids: [] };
  await page.routeWebSocket(/for=card/, (ws) => {
    let timer = null;
    const send = () => {
      const stops = {};
      if (state.ids.includes(String(photoId))) stops[photoId] = { times: [[CASES.A.trip, nowS() + 240, aRoute]] };
      try { ws.send(JSON.stringify({ v: 2, kind: "stops", at: Date.now(), feed: nowS() - 15, stops })); } catch { /* closed */ }
    };
    ws.onMessage((raw) => {
      let m = null;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (Array.isArray(m?.watch)) { state.ids = m.watch; send(); clearInterval(timer); timer = setInterval(send, 2000); }
    });
    ws.onClose(() => clearInterval(timer));
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 16, { animate: false }), centre);
  const tap = async (key) => {
    const c = CASES[key];
    const p = await page.evaluate(([la, lo]) => { const m = window.__leafletMap; const q = m.latLngToContainerPoint([la, lo]); const r = m.getContainer().getBoundingClientRect(); return { x: r.left + q.x, y: r.top + q.y }; }, [centre[0] + c.dlat, centre[1] + c.dlng]);
    await page.mouse.click(p.x, p.y);
    await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden);
    await page.waitForTimeout(400);
  };
  const cardHeight = () => page.evaluate(() => document.getElementById("vehicle-card").getBoundingClientRect().height);
  const connectHeight = () => page.evaluate(() => document.getElementById("vehicle-card-connect").getBoundingClientRect().height);
  const buttonShown = () => page.evaluate(() => { const b = document.getElementById("stop-photo-open"); return !document.getElementById("vehicle-card-photo").hidden && b.offsetParent !== null; });
  const closeCard = async () => { await page.click("#vehicle-card-close"); await page.waitForFunction(() => document.getElementById("vehicle-card").hidden); };
  const dialogOpen = () => page.evaluate(() => !document.getElementById("stop-photo").hidden);
  const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  const mapView = () => page.evaluate(() => { const m = window.__leafletMap; const c = m.getCenter(); return [m.getZoom(), +c.lat.toFixed(6), +c.lng.toFixed(6)].join(","); });
  const shot = (name) => page.screenshot({ path: `${out}/${name}-${width}-${scheme}.png`, animations: "disabled", timeout: 20_000 });
  return { page, context, centre, log, tap, cardHeight, connectHeight, buttonShown, closeCard, dialogOpen, active, mapView, shot, state };
}

async function waitVehiclesAndBubble(s, tag) {
  await s.page.waitForFunction(() => window.__perf?.firstVehicle != null, null, { timeout: 30_000 }).catch(() => fail(tag("no vehicles drawn")));
  await s.page.waitForFunction(() => document.querySelectorAll(".arr-sign").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag("no bubble appeared")));
  await s.page.waitForFunction(() => performance.getEntriesByType("resource").some((r) => /stop-photos\.json/.test(r.name)), null, { timeout: 15_000 }).catch(() => fail(tag("the stop-photos list was never fetched")));
  await s.page.waitForTimeout(800);
}

// What the open photo looks like: whole, inside the screen, as wide as the phone unless a tall one is limited by the height.
async function photoGeometry(s) {
  return s.page.evaluate(() => {
    const img = document.getElementById("stop-photo-img");
    const dlg = document.getElementById("stop-photo-dialog").getBoundingClientRect();
    const r = img.getBoundingClientRect();
    const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    return { nw: img.naturalWidth, nh: img.naturalHeight, w: r.width, h: r.height, shownW: img.naturalWidth * scale, shownH: img.naturalHeight * scale, left: r.left, top: r.top, bottom: r.bottom, dlgW: dlg.width, dlgTop: dlg.top, dlgBottom: dlg.bottom, vw: window.innerWidth, vh: window.innerHeight, alt: img.alt, caption: document.getElementById("stop-photo-caption").textContent, state: document.getElementById("stop-photo-frame").dataset.state };
  });
}

async function openPhoto(s, tag) {
  await s.page.click("#stop-photo-open");
  await s.page.waitForFunction(() => document.getElementById("stop-photo-frame").dataset.state === "ready", null, { timeout: 25_000 }).catch(() => fail(tag("the photo did not load")));
}

for (const scheme of ["dark", "light"]) for (const width of [375, 402]) {
  const tag = (m) => `${scheme} ${width}: ${m}`;
  at(`${scheme} ${width}: main`);
  const s = await scenario({ scheme, width, photoId: WIDE_ID });
  const { page, log } = s;
  await waitVehiclesAndBubble(s, tag);
  const firstVehicles = await page.evaluate(() => performance.getEntriesByName("first-vehicles")[0]?.startTime ?? null);
  const listAt = await page.evaluate(() => performance.getEntriesByType("resource").find((r) => /stop-photos\.json/.test(r.name))?.startTime ?? null);
  if (firstVehicles == null || listAt == null || listAt < firstVehicles) fail(tag(`the list was fetched at ${listAt} ms, before the first vehicles (${firstVehicles} ms)`));
  console.log(tag(`first vehicles ${firstVehicles?.toFixed(0)} ms, list fetched ${listAt?.toFixed(0)} ms`));

  // buses without a button
  await s.tap("C");
  if (await s.buttonShown()) fail(tag("a button on a bus with no prediction"));
  const heightWithout = await s.cardHeight() - (await s.connectHeight()); // the bar alone: beside the bus, "Will I make my connection?" is under it
  await s.closeCard();
  await s.tap("E");
  if (await s.buttonShown()) fail(tag("a button on a guessed route"));
  await s.closeCard();

  // the bus coming to the stop
  await s.tap("A");
  await page.waitForSelector("#vehicle-card-photo:not([hidden])", { timeout: 10_000 }).catch(() => fail(tag("no button on the bus coming to a stop with a photo")));
  const heightWith = await s.cardHeight();
  if (await s.connectHeight()) fail(tag("the folded card has two buttons"));
  console.log(tag(`card height ${heightWithout.toFixed(1)} px without the button, ${heightWith.toFixed(1)} px with it (+${(heightWith - heightWithout).toFixed(1)})`));
  if (!(heightWith > heightWithout) || heightWith - heightWithout > 40) fail(tag(`the button changes the card height by ${(heightWith - heightWithout).toFixed(1)} px`));
  const btn = await page.evaluate(() => { const b = document.getElementById("stop-photo-open"); const r = b.getBoundingClientRect(); return { tag: b.tagName, text: b.textContent.trim(), h: r.height, r: r.right, vw: window.innerWidth }; });
  if (btn.tag !== "BUTTON" || btn.text !== "Show me the stop") fail(tag(`button is ${btn.tag} "${btn.text}"`));
  if (log.photo !== 0) fail(tag(`${log.photo} photo request(s) before any tap`));
  await s.shot("1-card");
  const view = await s.mapView();

  // The first open is a failing one (nothing is in the browser's cache yet), then Try again loads it.
  at(`${scheme} ${width}: failed photo`);
  await s.context.unroute(`${photoFile.base}**`);
  await s.context.route(`${photoFile.base}**`, (route) => route.abort());
  await page.click("#stop-photo-open");
  await page.waitForFunction(() => document.getElementById("stop-photo-frame").dataset.state === "failed", null, { timeout: 25_000 }).catch(() => fail(tag("no failed state when the photo cannot load")));
  const failure = await page.evaluate(() => ({ text: document.querySelector(".stop-photo-failed span").textContent, retry: document.getElementById("stop-photo-retry").getBoundingClientRect().height, box: document.getElementById("stop-photo-frame").getBoundingClientRect() }));
  if (failure.text !== "Photo didn't load" || failure.retry < 20) fail(tag(`failure message "${failure.text}", retry button ${failure.retry}px`));
  await s.shot("3-failed");
  await s.context.unroute(`${photoFile.base}**`);
  await page.click("#stop-photo-retry");
  await page.waitForFunction(() => document.getElementById("stop-photo-frame").dataset.state === "ready", null, { timeout: 25_000 }).catch(() => fail(tag("Try again did not load the photo")));
  at(`${scheme} ${width}: open`);
  if (log.photo < 1) fail(tag("the tap fetched no photo"));
  const g = await photoGeometry(s);
  console.log(tag(`photo ${g.nw}x${g.nh}, shown ${g.shownW.toFixed(0)}x${g.shownH.toFixed(0)} in a ${g.w.toFixed(0)}x${g.h.toFixed(0)} box on a ${g.vw}x${g.vh} screen`));
  if (g.nw < 100) fail(tag("the photo has no pixels"));
  if (Math.abs(g.dlgW - g.vw) > 1 || Math.abs(g.w - g.vw) > 1) fail(tag(`the photo is not as wide as the phone: dialog ${g.dlgW}, image box ${g.w}, screen ${g.vw}`));
  if (g.left < -0.5 || g.top < 0 || g.bottom > g.vh + 0.5 || g.dlgBottom > g.vh + 0.5) fail(tag("the photo is not whole inside the screen"));
  if (g.alt !== nameOf(WIDE_ID)) fail(tag(`alt text "${g.alt}"`));
  if (!g.caption.startsWith(nameOf(WIDE_ID)) || (dirOf(WIDE_ID) && !g.caption.includes(dirOf(WIDE_ID)))) fail(tag(`caption "${g.caption}"`));
  if (!(await page.evaluate(() => { const d = document.getElementById("stop-photo-dialog"); return d.getAttribute("role") === "dialog" && d.getAttribute("aria-modal") === "true" && d.getAttribute("aria-labelledby") === "stop-photo-caption"; }))) fail(tag("dialog role or labels missing"));
  if ((await s.active()) !== "stop-photo-close") fail(tag(`focus is on ${await s.active()}, not inside the dialog`));
  // Tab moves through the close button and the two credit links, then wraps: it never leaves the dialog
  const inDialog = () => page.evaluate(() => document.getElementById("stop-photo-dialog").contains(document.activeElement));
  for (const expect of ["A", "A", "stop-photo-close"]) {
    await page.keyboard.press("Tab");
    if (!(await inDialog()) || (await s.active()) !== expect) fail(tag(`Tab left the dialog or skipped: focus on ${await s.active()}, expected ${expect}`));
  }
  const credit = await page.evaluate(() => { const c = document.getElementById("stop-photo-credit"); const r = c.getBoundingClientRect(); const d = document.getElementById("stop-photo-dialog").getBoundingClientRect(); return { text: c.textContent.trim(), links: [...c.querySelectorAll("a")].map((a) => [a.href, a.target, a.rel]), visible: c.offsetParent !== null && r.bottom <= d.bottom + 0.5 && r.right <= window.innerWidth, fs: parseFloat(getComputedStyle(c).fontSize) }; });
  if (credit.text !== "Photo: RTD stop survey, images from Mapillary, CC BY-SA" || !credit.visible) fail(tag(`credit line: ${JSON.stringify(credit)}`));
  if (credit.links.length !== 2 || credit.links[0][0] !== "https://www.mapillary.com/" || credit.links[1][0] !== "https://creativecommons.org/licenses/by-sa/4.0/" || credit.links.some((l) => l[1] !== "_blank" || !/noopener/.test(l[2]))) fail(tag(`credit links: ${JSON.stringify(credit.links)}`));
  await s.shot("2-photo-wide");

  at(`${scheme} ${width}: close three ways`);
  const afterClose = async (how) => {
    if (await s.dialogOpen()) fail(tag(`${how}: the dialog is still open`));
    if ((await s.active()) !== "stop-photo-open") fail(tag(`${how}: focus is on ${await s.active()}, not the button`));
    if (await page.evaluate(() => document.getElementById("vehicle-card").hidden)) fail(tag(`${how}: the card closed`));
    if ((await s.mapView()) !== view) fail(tag(`${how}: the map moved (${view} -> ${await s.mapView()})`));
    if (!(await s.buttonShown())) fail(tag(`${how}: the button is gone`));
  };
  await page.click("#stop-photo-close"); await afterClose("X");
  await openPhoto(s, tag); await page.mouse.click(4, 4); await afterClose("tap outside");
  await openPhoto(s, tag); await page.keyboard.press("Escape"); await afterClose("Escape");
  await openPhoto(s, tag); await page.mouse.click(Math.round(g.vw / 2), Math.round((g.top + g.bottom) / 2));
  if (!(await s.dialogOpen())) fail(tag("a tap on the photo itself closed the dialog"));
  await page.keyboard.press("Escape");

  if (log.errors.length) fail(tag(`page errors: ${log.errors.join(" | ")}`));
  await s.context.close();
}

// A tall photo, whole and centred.
for (const [scheme, width] of [["dark", 402], ["light", 375]]) {
  const tag = (m) => `${scheme} ${width} tall: ${m}`;
  at(`${scheme} ${width}: tall`);
  const s = await scenario({ scheme, width, photoId: TALL_ID });
  await waitVehiclesAndBubble(s, tag);
  await s.tap("A");
  await s.page.waitForSelector("#vehicle-card-photo:not([hidden])", { timeout: 10_000 }).catch(() => fail(tag("no button")));
  await openPhoto(s, tag);
  const g = await photoGeometry(s);
  console.log(tag(`photo ${g.nw}x${g.nh}, shown ${g.shownW.toFixed(0)}x${g.shownH.toFixed(0)} on a ${g.vw}x${g.vh} screen`));
  if (!(g.nh > g.nw)) fail(tag("this is not a tall photo"));
  if (g.left < -0.5 || g.top < 0 || g.bottom > g.vh + 0.5 || g.dlgBottom > g.vh + 0.5) fail(tag("the photo is not whole inside the screen"));
  await s.shot("4-photo-tall");
  await s.page.mouse.click(4, 4);
  if (await s.dialogOpen()) fail(tag("a tap outside did not close a tall photo's dialog"));
  await s.context.close();
}

// A stop picked in the card's list: "Show me the stop" for THAT stop, with no position, no bubble and no nearby-stop rule.
for (const scheme of ["dark", "light"]) for (const width of [375, 402]) {
  const tag = (m) => `picked ${scheme} ${width}: ${m}`;
  at(`${scheme} ${width}: picked stop`);
  const s = await scenario({ scheme, width, photoId: WIDE_ID, geolocation: false, pickedStops: true });
  const { page, log } = s;
  await page.waitForFunction(() => window.__perf?.firstVehicle != null, null, { timeout: 30_000 }).catch(() => fail(tag("no vehicles drawn")));
  await s.tap("A");
  await page.click("#vehicle-card-bar"); // open the card: its list of stops
  await page.waitForSelector(".vehicle-card-stop-row", { timeout: 15_000 }).catch(() => fail(tag("no stops list")));
  await page.waitForFunction(() => performance.getEntriesByType("resource").some((r) => /stop-photos\.json/.test(r.name)), null, { timeout: 15_000 }).catch(() => fail(tag("the list of photos was not fetched when the card opened")));
  const firstVehicles = await page.evaluate(() => performance.getEntriesByName("first-vehicles")[0]?.startTime ?? null);
  const listAt = await page.evaluate(() => performance.getEntriesByType("resource").find((r) => /stop-photos\.json/.test(r.name))?.startTime ?? null);
  if (firstVehicles == null || listAt == null || listAt < firstVehicles) fail(tag(`the list was fetched at ${listAt} ms, before the first vehicles (${firstVehicles} ms)`));
  const shown = () => page.evaluate(() => ({ list: [...document.querySelectorAll("[data-show-stop]")].filter((b) => b.offsetParent !== null).length, row: !document.getElementById("vehicle-card-photo").hidden }));
  const header = () => page.evaluate(() => { const h = document.querySelector(".vehicle-card-stops-header"); const r = h.getBoundingClientRect(); const c = document.getElementById("vehicle-card").getBoundingClientRect(); return { h: r.height, fits: h.scrollWidth <= h.clientWidth, right: r.right <= c.right, label: h.querySelector(".vehicle-card-stops-label").textContent, buttons: [...h.querySelectorAll("button")].map((b) => b.textContent.trim()) }; });
  let st = await shown();
  if (st.list || st.row) fail(tag(`a button with nothing picked and no position: ${JSON.stringify(st)}`));
  // no photo: nothing
  await page.click('[data-stop-seq="2"]');
  await page.waitForSelector("[data-back-to-bus]");
  st = await shown();
  if (st.list || st.row) fail(tag(`a button for a stop with no photo: ${JSON.stringify(st)}`));
  const plain = await header();
  // photo: the button, beside Back to bus
  await page.click('[data-stop-seq="1"]');
  await page.waitForSelector("[data-show-stop]", { timeout: 10_000 }).catch(() => fail(tag("no button for the picked stop that has a photo")));
  st = await shown();
  if (st.list !== 1 || st.row) fail(tag(`expected one button, in the list header: ${JSON.stringify(st)}`));
  const withBtn = await header();
  console.log(tag(`header ${plain.h.toFixed(1)} px without, ${withBtn.h.toFixed(1)} px with the photo button; label "${withBtn.label}"; buttons ${withBtn.buttons.join(" | ")}`));
  if (withBtn.h > plain.h + 1 || !withBtn.fits || !withBtn.right) fail(tag(`header: ${JSON.stringify(withBtn)} (without: ${JSON.stringify(plain)})`));
  await s.shot("5-picked");
  if (log.photo !== 0) fail(tag(`${log.photo} photo request(s) before the tap`));
  await page.click("[data-show-stop]");
  await page.waitForFunction(() => document.getElementById("stop-photo-frame").dataset.state === "ready", null, { timeout: 25_000 }).catch(() => fail(tag("the photo did not load")));
  const g = await photoGeometry(s);
  if (!g.caption.startsWith(nameOf(WIDE_ID)) || g.alt !== nameOf(WIDE_ID)) fail(tag(`opened the wrong photo: alt "${g.alt}", caption "${g.caption}"`));
  const src = await page.evaluate(() => document.getElementById("stop-photo-img").currentSrc);
  if (!src.includes(`/${WIDE_ID}.webp`)) fail(tag(`photo address ${src}`));
  await s.shot("6-picked-photo");
  await page.keyboard.press("Escape");
  if ((await s.dialogOpen()) || !(await page.evaluate(() => document.activeElement?.hasAttribute("data-show-stop")))) fail(tag("closing did not return focus to the list's button"));
  // another stop picked: its own photo
  await page.click('[data-stop-seq="3"]');
  await page.waitForFunction((n) => document.querySelector("[data-show-stop]") && document.querySelector(".vehicle-card-stop-selected .vehicle-card-stop-name")?.textContent === n, nameOf(TALL_ID), { timeout: 10_000 }).catch(() => fail(tag("the button did not follow the newly picked stop")));
  await page.click("[data-show-stop]");
  await page.waitForFunction(() => document.getElementById("stop-photo-frame").dataset.state === "ready", null, { timeout: 25_000 }).catch(() => fail(tag("the second photo did not load")));
  if ((await photoGeometry(s)).alt !== nameOf(TALL_ID)) fail(tag("the second stop opened the wrong photo"));
  await page.keyboard.press("Escape");
  // a real photo from the real host, for the stop Chris tried: 17th & Welton. Not stubbed; it must decode.
  await page.click('[data-stop-seq="4"]');
  await page.waitForFunction((n) => document.querySelector("[data-show-stop]") && document.querySelector(".vehicle-card-stop-selected .vehicle-card-stop-name")?.textContent === n, nameOf(WELTON_ID), { timeout: 10_000 }).catch(() => fail(tag("17th & Welton: the button did not follow the picked stop")));
  const welton = page.waitForResponse((r) => r.url() === photoUrl(WELTON_ID), { timeout: 25_000 });
  await page.click("[data-show-stop]");
  const wr = await welton.catch(() => null);
  if (!wr || wr.status() !== 200) fail(tag(`17th & Welton: ${photoUrl(WELTON_ID)} answered ${wr ? wr.status() : "nothing"}`));
  await page.waitForFunction(() => document.getElementById("stop-photo-frame").dataset.state === "ready", null, { timeout: 25_000 }).catch(() => fail(tag("17th & Welton: the photo did not load")));
  const wd = await page.evaluate(async () => { const i = document.getElementById("stop-photo-img"); try { await i.decode(); } catch { /* checked below */ } return { w: i.naturalWidth, h: i.naturalHeight, src: i.currentSrc, complete: i.complete }; });
  if (!(wd.w > 0 && wd.h > 0 && wd.complete) || wd.src !== photoUrl(WELTON_ID)) fail(tag(`17th & Welton: image did not decode: ${JSON.stringify(wd)}`));
  console.log(tag(`17th & Welton photo ${wd.w}x${wd.h} from ${new URL(wd.src).host}`));
  await page.keyboard.press("Escape");
  // Back to bus takes it away
  await page.click("[data-back-to-bus]");
  st = await shown();
  if (st.list || st.row) fail(tag(`a button after Back to bus: ${JSON.stringify(st)}`));
  if (log.errors.length) fail(tag(`page errors: ${log.errors.join(" | ")}`));
  await s.context.close();
}

// No button: no position; and a stop that is not in the list.
at("no position");
{
  const tag = (m) => `no position: ${m}`;
  const s = await scenario({ scheme: "dark", width: 402, photoId: WIDE_ID, geolocation: false });
  await s.page.waitForFunction(() => window.__perf?.firstVehicle != null, null, { timeout: 30_000 }).catch(() => fail(tag("no vehicles drawn")));
  await s.page.waitForTimeout(3000);
  await s.tap("A");
  await s.page.waitForTimeout(1500);
  if (await s.buttonShown()) fail(tag("a button with no position"));
  // the list is fetched when a card opens (so a picked stop can offer its photo); no photo is fetched, and no nearby-stop button shows
  if (s.log.photo) fail(tag(`photo requests ${s.log.photo} with no position`));
  await s.context.close();
}
at("stop not in the list");
{
  const tag = (m) => `stop without photo: ${m}`;
  const s = await scenario({ scheme: "dark", width: 402, photoId: WIDE_ID, listWithout: WIDE_ID });
  await waitVehiclesAndBubble(s, tag);
  await s.tap("A");
  await s.page.waitForTimeout(1500);
  if (await s.buttonShown()) fail(tag("a button for a stop that has no photo"));
  await s.context.close();
}

await browser.close();
console.log(failed ? "FAILED" : "PASSED");
process.exit(failed ? 1 : 0);
