// Finding a stop (WebKit, scripted feed and predictions, no position at all): typed by name and by number, picked, its card
// lists what comes next with its own destination, only its buses carry minutes, a line opens its bus and closing the bus
// brings the stop back; "nothing coming", no answer, and a route picked afterwards. From a bus: a stop picked in its list
// leads to everything coming there, with the gate at a station, and the map puts the picked stop in the middle of the open part above
// the card, from the list and from the route line, whether it was in view before or not. "See photo" on the card of a stop that has one.
// Saved stops: the star on the card, the list in the search's empty box after a reload, and nothing of them anywhere else.
// Usage: PREVIEW_URL=https://... node scripts/find-stop-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row, nowS } from "./test-feed.mjs";
import { decodeStops } from "../public/stops.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "find-stop-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
setTimeout(() => { console.log("FAIL: the check stalled"); process.exit(1); }, 6 * 60_000).unref();

const stops = decodeStops(await (await fetch(`${url.replace(/\/$/, "")}/stops.json`)).json());
const QUERY = "colfax broadway station";
const { base: PHOTOS } = await (await fetch(`${url.replace(/\/$/, "")}/stop-photos.json`)).json();
const place = stops.places.find((p) => p.name === "Colfax & Broadway Station");
const other = stops.places.find((p) => p.ids.length === 1 && p.id === "10007");
const station = stops.places.find((p) => p.name === "Englewood Station");
const gateStop = station?.ids.find((id) => /^Gate/.test(station.where.get(id)));
if (!place || !other || !gateStop) { console.log("FAIL: the stops this check uses are not in the file"); process.exit(1); }
// Trips of route 15 as the file has them: two destinations that can be boarded here, and one that ends here is made of neither.
const [stopId] = place.ids;
const runs = stops.runs.filter(([, , what]) => what.route === "15" && !place.ids.includes(what.last) && !what.closed.has(stopId));
const heads = [...new Set(runs.map(([, , what]) => what.head))].slice(0, 2).map((head) => ({ head, trip: runs.find(([, , what]) => what.head === head)[0] }));
const later = runs.find(([a, b, what]) => what.head === heads[0].head && b > a);
if (heads.length < 2 || !later) { console.log("FAIL: route 15 has not two destinations in the file"); process.exit(1); }
const LIVE = String(later[0]), LATER = String(later[0] + 1), PLAN = String(heads[1].trip);

const vehicles = () => [
  row({ id: "1501", route: "15", trip: LIVE, lat: place.lat, lng: place.lng - 0.004 }),
  row({ id: "1502", route: "15", trip: "elsewhere", lat: place.lat + 0.002, lng: place.lng + 0.002 }),
  row({ id: "2001", route: "20", trip: "t20", lat: place.lat - 0.002, lng: place.lng + 0.001 })
];
// The live bus's own stops: one on the street, one at a station's gate, and one nobody boards at (in no list of stops).
const eta = (minutes) => ({ status: null, predictedArrival: Date.now() + minutes * 60_000, predictedDeparture: null, scheduledArrival: Date.now() + minutes * 60_000, scheduledDeparture: null });
const tripStops = (trip) => trip !== LIVE ? null : [
  { stopId: other.id, stopName: other.name, stopSequence: 1, lat: other.lat, lng: other.lng, ...eta(3) },
  { stopId: gateStop, stopName: "Englewood Station", stopSequence: 2, lat: station.lat, lng: station.lng, ...eta(9) },
  { stopId: "0", stopName: "The end", stopSequence: 3, lat: station.lat + 0.01, lng: station.lng, ...eta(20) }
];
const predictions = (ids) => {
  const at = {};
  if (ids.includes(gateStop)) at[gateStop] = { times: [[LIVE, nowS() + 545, "15"], [PLAN, nowS() + 480, "15"]] };
  if (ids.includes(stopId)) at[stopId] = { times: [[LIVE, nowS() + 245, "15"], [PLAN, nowS() + 480, "15"], [LATER, nowS() + 1210, "15"], ["1", nowS() + 100, "15"]] };
  return { v: 2, kind: "stops", at: Date.now(), feed: nowS() - 10, stops: at };
};

// Where a stop is on the map against the middle of the open part above a card (the page's own idea of it: the top of the card, or 120px).
// Runs in the page; dx and dy are how far the stop is from that middle, in pixels.
function measure(lat, lng, cardId) {
  const map = window.__leafletMap, size = map.getSize();
  const bottom = Math.max(document.getElementById(cardId).getBoundingClientRect().top - map.getContainer().getBoundingClientRect().top, 120);
  const at = map.latLngToContainerPoint([lat, lng]);
  return { x: at.x, y: at.y, width: size.x, bottom, dx: at.x - size.x / 2, dy: at.y - bottom / 2, zoom: map.getZoom() };
}
const MIDDLE_TOLERANCE_PX = 3;

const browser = await webkit.launch();
async function open(scheme, width, { answers = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme, timezoneId: "Asia/Tokyo" });
  const page = await context.newPage();
  const photos = []; // the photos asked for: none before a tap
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => fail(`${scheme} ${width}: page error: ${String(e.message).slice(0, 200)}`));
  await useFixedFeed(context, page, vehicles, { makeStops: tripStops });
  await page.route((u) => u.href.startsWith(PHOTOS), (route) => { photos.push(route.request().url()); return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#678"/></svg>' }); });
  const watched = [];
  await page.routeWebSocket(/for=card/, (ws) => {
    let timer = null;
    ws.onMessage((raw) => {
      const ids = JSON.parse(String(raw)).watch;
      watched.push(ids);
      clearInterval(timer);
      if (!answers) return;
      const send = () => { try { ws.send(JSON.stringify(predictions(ids))); } catch { /* closed */ } };
      send();
      timer = setInterval(send, 1000);
    });
    ws.onClose((code, reason) => { clearInterval(timer); ws.close({ code, reason }); });
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__perf?.firstVehicle != null || document.querySelector(".vehicle-badge"), null, { timeout: 30_000 });
  await page.evaluate(`window.__middle = ${measure.toString()}`);
  return { context, page, watched, photos, shot: (name) => page.screenshot({ path: `${out}/${name}-${width}-${scheme}.png`, animations: "disabled" }) };
}
const type = async (page, text) => {
  if (await page.locator("#map-find-panel").isHidden()) await page.locator("#map-find-toggle").tap();
  await page.locator("#map-find-input").fill(text);
};
const read = (page) => page.evaluate(() => {
  const card = document.getElementById("stop-card");
  const box = card.getBoundingClientRect();
  const mark = document.querySelector("path.found-stop")?.getBoundingClientRect();
  return {
    shown: !card.hidden, name: card.querySelector(".stop-card-name")?.textContent, sub: card.querySelector(".stop-card-sub")?.textContent, note: card.querySelector(".stop-card-note")?.textContent ?? "",
    rows: [...card.querySelectorAll(".dep-row")].map((r) => ({ badge: r.querySelector(".dep-badge").textContent, head: r.querySelector(".dep-head").textContent, gate: r.querySelector(".dep-gate")?.textContent ?? "", times: [...r.querySelectorAll(".dep-when")].map((t) => t.textContent + (t.classList.contains("dep-live") ? "*" : "")).join(" "), tap: r.tagName === "BUTTON", h: Math.round(r.getBoundingClientRect().height) })),
    fits: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, wide: document.documentElement.scrollWidth > innerWidth,
    mark: mark ? { inView: mark.top > 0 && mark.bottom < box.top && mark.left > 0 && mark.right < innerWidth } : null,
    signs: [...document.querySelectorAll(".vehicle-badge")].filter((b) => b.querySelector(".arr-sign")).map((b) => b.querySelector(".arr-text").dataset.label),
    vehicleCard: !document.getElementById("vehicle-card").hidden, panel: !document.getElementById("map-find-panel").hidden
  };
});

async function run(scheme, width) {
  const tag = (m) => `${scheme} ${width}: ${m}`;
  const { context, page, watched, photos, shot } = await open(scheme, width);
  // by number, then by name
  await type(page, other.id);
  await page.locator(`[data-stop="${other.id}"]`).waitFor();
  const byNumber = await page.locator("[data-find=stop]").allInnerTexts();
  if (byNumber.length !== 1 || !byNumber[0].includes(other.name) || !byNumber[0].includes(`stop ${other.id}`)) fail(tag(`typing ${other.id} lists ${JSON.stringify(byNumber)}`));
  await type(page, QUERY);
  await page.locator(`[data-stop="${place.id}"]`).waitFor();
  await shot("1-search");
  await page.locator(`[data-stop="${place.id}"]`).tap();
  await page.waitForFunction(() => document.querySelectorAll("#stop-card .dep-row").length > 0);
  await page.waitForFunction(() => document.querySelectorAll(".arr-sign").length > 0).catch(() => {});
  let s = await read(page);
  await shot("2-stop");
  console.log(tag(JSON.stringify(s.rows)));
  if (await page.locator("[data-stop-photo]").count()) fail(tag("a station of two stops offers one stop's photo"));
  if (s.panel || !s.shown || s.name !== place.name) fail(tag(`the card shows "${s.name}" (panel open: ${s.panel})`));
  if (!s.fits || s.wide) fail(tag("the card runs off the screen"));
  if (!s.mark?.inView) fail(tag(`the stop's ring is not in view above the card: ${JSON.stringify(s.mark)}`));
  const found = await page.evaluate(({ lat, lng }) => window.__middle(lat, lng, "stop-card"), { lat: place.lat, lng: place.lng });
  console.log(tag(`a stop found by search is ${found.dx.toFixed(1)}px across and ${found.dy.toFixed(1)}px down from the middle of the open map (${JSON.stringify(found)})`));
  const want = [{ head: heads[0].head, times: "4m* 20m", tap: true }, { head: heads[1].head, times: "8m", tap: false }];
  if (s.rows.length !== 2 || want.some((w, i) => s.rows[i].badge !== "15" || s.rows[i].head !== w.head || s.rows[i].times !== w.times || s.rows[i].tap !== w.tap || s.rows[i].h < 44)) fail(tag(`the lines are ${JSON.stringify(s.rows)}, expected ${JSON.stringify(want)}`));
  if (s.signs.join() !== "4m") fail(tag(`minutes on the map: ${JSON.stringify(s.signs)}, expected only the stop's own bus, 4m`));
  if (!watched.length || watched.at(-1).join() !== place.ids.join()) fail(tag(`the relay was asked for ${JSON.stringify(watched)}`));
  // its bus, and back
  await page.locator("#stop-card button.dep-row").tap();
  await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden);
  s = await read(page);
  if (s.shown) fail(tag("the stop's card stays over the bus's"));
  await page.locator("#vehicle-card-close").tap();
  await page.waitForFunction(() => !document.getElementById("stop-card").hidden).catch(() => fail(tag("closing the bus did not bring the stop back")));
  // another stop, where nothing is coming
  await type(page, other.id);
  await page.locator(`[data-stop="${other.id}"]`).tap();
  await page.waitForFunction(() => /nothing coming/.test(document.querySelector(".stop-card-note")?.textContent ?? "")).catch(() => {});
  s = await read(page);
  if (s.name !== other.name || !/nothing coming/.test(s.note) || s.signs.length) fail(tag(`a stop with nothing due: ${JSON.stringify(s)}`));
  if (!s.sub.includes(`stop ${other.id}`)) fail(tag(`under the name: "${s.sub}"`));
  // its photo: fetched on the tap, closed again with the card still there
  const show = page.locator("[data-stop-photo]");
  await show.waitFor();
  await shot("3-nothing");
  const link = await page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect(), b = box("[data-stop-photo]"), sub = box(".stop-card-sub");
    return { h: b.height, oneLine: sub.height < 26, inside: b.right <= box("#stop-card").right - 44 };
  });
  if (link.h < 40 || !link.oneLine || !link.inside) fail(tag(`the photo's link is not on the line with the stop's number: ${JSON.stringify(link)}`));
  if (photos.length) fail(tag(`a photo was fetched before the tap: ${photos}`));
  await show.tap();
  await page.waitForFunction(() => document.getElementById("stop-photo-frame").dataset.state === "ready").catch(() => fail(tag("the stop's photo does not open")));
  if (photos.length !== 1 || !photos[0].endsWith(`/${other.id}.webp`)) fail(tag(`the photos asked for: ${photos}`));
  await page.locator("#stop-photo-close").tap();
  const after = await page.evaluate(() => ({ photo: document.getElementById("stop-photo").hidden, card: !document.getElementById("stop-card").hidden, focus: document.activeElement?.hasAttribute("data-stop-photo") }));
  if (!after.photo || !after.card || !after.focus) fail(tag(`after the photo is closed: ${JSON.stringify(after)}`));
  // a route takes its place; then the close button
  await type(page, "20");
  await page.locator('[data-route="20"]').tap();
  await page.waitForFunction(() => document.getElementById("stop-card").hidden).catch(() => fail(tag("a picked route leaves the stop's card up")));
  await type(page, QUERY);
  await page.locator(`[data-stop="${place.id}"]`).tap();
  await page.waitForFunction(() => document.querySelectorAll("#stop-card .dep-row").length > 0);
  if (await page.evaluate(() => document.body.classList.contains("map-filtered"))) fail(tag("the route filter stays on behind a stop"));
  await page.locator("#stop-card-close").tap();
  await page.waitForTimeout(400);
  s = await read(page);
  if (s.shown || s.mark || s.signs.length) fail(tag(`closed, yet something stays: ${JSON.stringify(s)}`));
  await context.close();
}

async function fromBus(scheme, width) {
  const tag = (m) => `${scheme} ${width}, from a bus: ${m}`;
  const { context, page, watched, shot } = await open(scheme, width);
  let asked = 0;
  page.on("request", (r) => { if (r.url().endsWith("/stops.json")) asked++; });
  // the map shows only route 15, and its bus is open
  await type(page, "15");
  await page.locator('[data-route="15"]').tap();
  await page.waitForFunction(() => document.body.classList.contains("map-filtered"));
  await type(page, "1501");
  await page.locator('[data-vehicle="1501"]').tap();
  const row = (n) => page.locator(`#vehicle-card [data-stop-seq="${n}"]`);
  await page.locator("#vehicle-card-bar").tap(); // the slim bar opens to the stops
  await row(3).waitFor();
  if (await page.locator("[data-open-stop]").count()) fail(tag("the button is there with no stop picked"));
  // The map says when it has arrived: a set time is too short on a busy machine.
  await page.evaluate(() => { window.__leafletMap.on("movestart", () => { window.__moving = true; }).on("moveend", () => { window.__moving = false; }); });
  const pick = async (n) => { await row(n).tap(); await page.waitForFunction((n) => document.querySelector(".vehicle-card-stop-selected")?.dataset.stopSeq === String(n), n); };
  const arrived = () => page.waitForFunction(() => !window.__moving).catch(() => fail(tag("the map did not finish moving to the picked stop")));
  const inView = async (what) => {
    const label = await page.evaluate((name) => {
      const tip = [...document.querySelectorAll(".leaflet-tooltip")].find((t) => t.textContent.startsWith(name))?.getBoundingClientRect();
      return tip ? { top: tip.top, bottom: tip.bottom, card: document.getElementById("vehicle-card").getBoundingClientRect().top } : null;
    }, station.name);
    if (!label || label.top < 0 || label.bottom > label.card) fail(tag(`${what}: the picked stop is not in view above the card: ${JSON.stringify(label)}`));
  };
  const theEnd = { lat: station.lat + 0.01, lng: station.lng }, here = { lat: station.lat, lng: station.lng };
  // The stop is in the middle of the open part above the card: polled, since the map may still be on its way.
  const centered = async (what, at) => {
    await page.waitForFunction(({ lat, lng, tol }) => { const m = window.__middle(lat, lng, "vehicle-card"); return Math.abs(m.dx) <= tol && Math.abs(m.dy) <= tol; }, { ...at, tol: MIDDLE_TOLERANCE_PX }, { timeout: 5000 })
      .catch(async () => fail(tag(`${what}: the picked stop is not in the middle of the open map (within ${MIDDLE_TOLERANCE_PX}px): ${JSON.stringify(await page.evaluate(({ lat, lng }) => window.__middle(lat, lng, "vehicle-card"), at))}`)));
  };
  // A stop in plain view, but not in the middle: the map is set so and the stop picked in the same moment, so that nothing moves it in between.
  const pickInView = async (n, at) => {
    const before = await page.evaluate(({ n, lat, lng }) => {
      const map = window.__leafletMap;
      map.setView(map.unproject(map.project([lat, lng], 15).add([60, 100]), 15), 15, { animate: false });
      const before = window.__middle(lat, lng, "vehicle-card");
      document.querySelector(`#vehicle-card [data-stop-seq="${n}"]`).click();
      return before;
    }, { n, ...at });
    if (!(before.x > 48 && before.x < before.width - 48 && before.y > 24 && before.y < before.bottom - 24) || Math.hypot(before.dx, before.dy) < 20) fail(tag(`the set-up for a stop in view but off the middle is not that: ${JSON.stringify(before)}`));
    await page.waitForFunction((n) => document.querySelector(".vehicle-card-stop-selected")?.dataset.stopSeq === String(n), n);
  };
  // The same from the route line: a tap on the stop's own dot.
  const tapDot = async (n, at) => {
    const spot = await page.evaluate(({ lat, lng }) => {
      const map = window.__leafletMap, box = map.getContainer().getBoundingClientRect();
      map.setView(map.unproject(map.project([lat, lng], 15).add([60, 100]), 15), 15, { animate: false });
      const p = map.latLngToContainerPoint([lat, lng]);
      return { x: box.left + p.x, y: box.top + p.y };
    }, at);
    await page.touchscreen.tap(spot.x, spot.y);
    await page.waitForFunction((n) => document.querySelector(".vehicle-card-stop-selected")?.dataset.stopSeq === String(n), n).catch(() => fail(tag(`a tap on the dot of stop ${n} does not pick it`)));
  };
  await pick(3);
  await arrived();
  await centered("far from the map", theEnd);
  if (await page.locator("[data-open-stop]").count()) fail(tag("a stop nobody boards at offers what comes there"));
  await pick(2);
  const button = page.locator("[data-open-stop]");
  await button.waitFor();
  const at = await page.evaluate(() => {
    const b = document.querySelector("[data-open-stop]"), box = b.getBoundingClientRect(), list = b.parentElement.getBoundingClientRect();
    return { text: b.textContent, h: box.height, row: document.querySelector('#vehicle-card [data-stop-seq="3"]').getBoundingClientRect().height, under: b.previousElementSibling?.dataset.stopSeq, seen: box.top >= list.top - 1 && box.bottom <= list.bottom + 1, wide: b.scrollWidth > b.clientWidth };
  });
  if (at.under !== "2" || !at.seen || at.wide || at.h < 32 || at.h < at.row - 0.5) fail(tag(`the button: ${JSON.stringify(at)}`));
  await arrived();
  await inView("picked");
  await centered("picked", here);
  // another stop, and this one again while the map is still on its way there
  await pick(3);
  await pick(2);
  await arrived();
  await inView("picked again on the way to another");
  await centered("picked again on the way to another", here);
  await shot("4-bus-stop");
  // already in plain view when picked, and the same from the route line
  await pickInView(3, theEnd);
  await arrived();
  await centered("in plain view when picked", theEnd);
  await tapDot(2, here);
  await arrived();
  await centered("picked from the route line", here);
  await inView("picked from the route line");
  await button.tap();
  await page.waitForFunction(() => document.querySelectorAll("#stop-card .dep-row").length > 0);
  const s = await read(page);
  await shot("5-station");
  console.log(tag(JSON.stringify(s.rows)));
  if (!s.shown || s.vehicleCard || s.name !== station.name) fail(tag(`the station's card: ${JSON.stringify(s)}`));
  if (s.rows.length !== 2 || s.rows.some((r) => r.gate !== station.where.get(gateStop))) fail(tag(`the gates: ${JSON.stringify(s.rows)}, expected ${station.where.get(gateStop)}`));
  if (!s.fits || s.wide || !s.mark?.inView) fail(tag(`the station's card or ring is out of view: ${JSON.stringify(s)}`));
  if (await page.evaluate(() => document.body.classList.contains("map-filtered"))) fail(tag("the route filter stays on behind the stop"));
  if (watched.at(-1)?.join() !== station.ids.join()) fail(tag(`the relay was asked for ${JSON.stringify(watched.at(-1))}`));
  if (asked > 1) fail(tag(`the stop file was fetched ${asked} times`));
  await context.close();
}

async function saved(scheme, width) {
  const tag = (m) => `${scheme} ${width}, saved stops: ${m}`;
  const { context, page, shot } = await open(scheme, width);
  let asked = 0;
  page.on("request", (r) => { if (r.url().endsWith("/stops.json")) asked++; });
  const search = async () => { await page.locator("#map-find-toggle").tap(); await page.waitForFunction(() => window.__find !== undefined && !document.getElementById("map-find-panel").hidden); await page.waitForTimeout(300); };
  const rows = () => page.evaluate(() => [...document.querySelectorAll("#map-find-results .map-find-row")].map((r) => ({ id: r.dataset.stop, kind: r.dataset.find, text: r.innerText.replace(/\s+/g, " "), star: Boolean(r.querySelector(".map-find-star")), h: Math.round(r.getBoundingClientRect().height) })));
  const height = () => page.evaluate(() => Math.round(document.getElementById("map-find-panel").getBoundingClientRect().height));
  const pressed = () => page.locator("#stop-card-star").getAttribute("aria-pressed");
  // with none saved the search is a box with one quiet line under it (the way to a connection, connection-check.mjs), and nothing fetched
  await search();
  if ((await rows()).length || asked) fail(tag(`an empty box with nothing saved: ${JSON.stringify(await rows())}, stop file fetched ${asked} times`));
  const plain = await height();
  if (plain > 118) fail(tag(`the empty panel is ${plain}px tall`));
  await type(page, other.id);
  await page.locator(`[data-stop="${other.id}"]`).tap();
  await page.waitForFunction(() => !document.getElementById("stop-card").hidden);
  if ((await pressed()) !== "false") fail(tag("the star is on before it is tapped"));
  const fits = await page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(document.querySelector(".stop-card-name"));
    const star = box("#stop-card-star"), close = box("#stop-card-close"), name = range.getBoundingClientRect();
    return { w: star.width, h: star.height, clear: star.right <= close.left + 0.5 && name.right <= star.left + 0.5 };
  });
  if (fits.w < 44 || fits.h < 44 || !fits.clear) fail(tag(`the star: ${JSON.stringify(fits)}`));
  await page.locator("#stop-card-star").tap();
  if ((await pressed()) !== "true") fail(tag("a tap does not turn the star on"));
  await shot("6-star");
  // the next visit: the map shows nothing of it and fetches nothing for it; the search's empty box lists it
  const looks = () => page.evaluate(() => [...document.body.querySelectorAll("*")].filter((e) => /star/.test(e.getAttribute("class") ?? "") && e.getBoundingClientRect().width > 0).length);
  await page.reload({ waitUntil: "commit" });
  await page.waitForFunction(() => window.__find !== undefined, null, { timeout: 30_000 });
  await page.waitForTimeout(1000);
  asked = 0;
  if (await looks()) fail(tag("something of the saved stops is on the map"));
  await search();
  const list = await rows();
  await shot("7-saved");
  if (list.length !== 1 || list[0].id !== other.id || list[0].kind !== "stop" || !list[0].star || !list[0].text.includes(other.name) || !list[0].text.includes(`stop ${other.id}`) || list[0].h < 44) fail(tag(`the search lists ${JSON.stringify(list)}`));
  if (asked !== 1) fail(tag(`the stop file was fetched ${asked} times with the list open`));
  await page.locator("#map-find-input").fill("15");
  await page.waitForFunction(() => document.querySelector('[data-route="15"]'));
  if ((await rows()).some((r) => r.star)) fail(tag("a saved stop stays among the results of what is typed"));
  await page.locator("#map-find-input").fill("");
  await page.locator(`[data-stop="${other.id}"]`).tap();
  await page.waitForFunction(() => !document.getElementById("stop-card").hidden);
  if ((await read(page)).name !== other.name || (await pressed()) !== "true") fail(tag("a saved stop does not open with its star on"));
  await page.locator("#stop-card-star").tap();
  await page.locator("#stop-card-close").tap();
  await search();
  if ((await rows()).length || (await height()) !== plain) fail(tag(`taken out, yet listed: ${JSON.stringify(await rows())}`));
  const left = await page.evaluate(() => localStorage.getItem("rtd-map-saved-stops"));
  if (left !== null) fail(tag(`something stays stored: ${left}`));
  await page.keyboard.press("Escape");
  // a stop RTD no longer has can be taken out; and with no stop file a tap says so
  await page.evaluate((id) => localStorage.setItem("rtd-map-saved-stops", JSON.stringify({ v: 1, stops: [{ id: "1", name: "Old stop", sub: "stop 1" }, { id, name: "Kept", sub: "" }] })), other.id);
  await page.route("**/stops.json", (r) => r.abort());
  await page.reload({ waitUntil: "commit" });
  await page.waitForFunction(() => window.__find !== undefined, null, { timeout: 30_000 });
  await search();
  await page.locator(`[data-stop="${other.id}"]`).tap();
  await page.waitForFunction(() => /Couldn't load that stop/.test(document.getElementById("map-find-results").textContent)).catch(() => fail(tag("no stop file: a tap on a saved stop says nothing")));
  await page.unroute("**/stops.json");
  await page.keyboard.press("Escape");
  await search();
  await page.locator('[data-find="gone"]').tap();
  await page.waitForTimeout(200);
  const kept = await rows();
  if (kept.length !== 1 || kept[0].id !== other.id) fail(tag(`after the old stop is taken out: ${JSON.stringify(kept)}`));
  await context.close();
}

async function silent() {
  const { context, page } = await open("dark", 375, { answers: false });
  await type(page, other.id);
  await page.locator(`[data-stop="${other.id}"]`).tap();
  await page.waitForFunction(() => /Loading/.test(document.querySelector(".stop-card-note")?.textContent ?? "")).catch(() => fail("no answer yet: the card does not say it is loading"));
  await page.waitForFunction(() => /aren't available/.test(document.querySelector(".stop-card-note")?.textContent ?? "")).catch(() => fail("no answer from the relay: the card never says so"));
  await context.close();
}

await Promise.all([run("dark", 402), run("light", 375), run("dark", 430), fromBus("dark", 402), fromBus("light", 375), saved("dark", 402), saved("light", 375), silent()].map((p) => p.catch((e) => fail(`${String(e.message).slice(0, 400)} ${/find-stop-check\.mjs:\d+/.exec(e.stack)?.[0] ?? ""}`))));
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
console.log(failed ? "find stop check FAILED" : "find stop check passed");
process.exit(failed ? 1 : 0);
