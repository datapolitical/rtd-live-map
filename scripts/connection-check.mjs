// "Will I make my connection?" (scripted feed and predictions): the button in a bus's card lists what can be caught ahead with the time to spare; a picked
// one is followed on the card and on the map; the answer changes with the relay's; "you're there" and "has left"; the same from the search, both buses
// tapped on the map; and while it is followed the map shows those two buses and nothing else, moved by hand, back from another app, or opened again.
// Usage: PREVIEW_URL=https://... node scripts/connection-check.mjs [outDir]   (BROWSER=chromium where there is no WebKit)
import fs from "node:fs";
import * as playwright from "playwright";
import { useFixedFeed, row, nowS, stationRows } from "./test-feed.mjs";
import { decodePlaces, metres } from "../public/arrival.mjs";
import { decodeStops } from "../public/stops.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "connection-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
setTimeout(() => { console.log("FAIL: the check stalled"); process.exit(1); }, 5 * 60_000).unref();

const file = async (name) => (await fetch(`${url.replace(/\/$/, "")}/${name}`)).json();
const stops = decodeStops(await file("stops.json"));
const near = decodePlaces(await file("near-stops.json"));
// Colfax and Colorado, from RTD's own files: a stop of the 15 to get off at, and the stop of the 40 the page should choose from there.
const CORNER = { lat: 39.74, lng: -104.9409 };
const closest = (list) => [...list].sort((a, b) => metres(a, CORNER) - metres(b, CORNER))[0];
const off = closest(stops.places.filter((p) => p.routes.includes("15")));
const forty = near.routes.indexOf("40");
const on = [...near.places].filter((p) => p.codes.some((c) => c >> 1 === forty)).sort((a, b) => metres(a, off) - metres(b, off))[0];
const run = (route, skip) => stops.runs.find(([a, b, what]) => what.route === route && b > a && what.last !== skip && !what.closed.has(skip));
const mineRun = run("15", ""), theirRun = run("40", on?.ids[0]);
if (!off || !on || on.ids.length !== 1 || metres(on, off) > 200 || !mineRun || !theirRun) { console.log("FAIL: the stops this check uses are not in the files"); process.exit(1); }
const MINE = String(mineRun[0]), THEIRS = String(theirRun[0]), LATER = String(theirRun[0] + 1), HEAD = theirRun[2].head, STOP = on.ids[0];

const START = { lat: off.lat, lng: off.lng - 0.012 };
const vehicles = () => [
  row({ id: "1501", route: "15", trip: MINE, ...START }),
  row({ id: "4001", route: "40", trip: THEIRS, lat: on.lat + 0.008, lng: on.lng }),
  row({ id: "9901", route: "99", trip: "t99", lat: START.lat - 0.2, lng: START.lng }),
  row({ id: "1001", route: "10", trip: "t10", lat: START.lat - 0.004, lng: START.lng - 0.002 })
];
const browser = await playwright[process.env.BROWSER || "webkit"].launch();

async function open(scheme, width, { located = true, more = () => [] } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme, timezoneId: "Asia/Tokyo", ...(located ? { geolocation: { latitude: START.lat, longitude: START.lng, accuracy: 15 }, permissions: ["geolocation"] } : {}) });
  await context.addInitScript(([lat, lng]) => { if (location.protocol !== "about:" && !localStorage.getItem("rtd-map-last-place")) localStorage.setItem("rtd-map-last-place", JSON.stringify([lat, lng])); }, [off.lat, off.lng - 0.006]);
  const page = await context.newPage();
  page.setDefaultTimeout(process.env.BROWSER ? 6000 : 12_000);
  page.on("pageerror", (e) => fail(`${scheme} ${width}: page error: ${String(e.message).slice(0, 200)}`));
  const zero = nowS(); // the script's clock: the times below are fixed moments, moved only by what `when` says
  const when = { arrive: zero + 300, leave: zero + 530, later: zero + 1700 }; // null: gone from the feed
  const stop = (id, name, seq, at, seconds) => ({ stopId: id, stopName: name, stopSequence: seq, status: null, lat: at.lat, lng: at.lng, predictedArrival: seconds * 1000, predictedDeparture: seconds * 1000, scheduledArrival: seconds * 1000, scheduledDeparture: seconds * 1000 });
  const tripStops = (trip) => trip === MINE
    ? [stop("m1", "Start", 1, START, zero - 60), stop(off.id, off.name, 2, off, when.arrive ?? zero - 5), stop("m3", "The end", 3, { lat: 39.8, lng: -104.7 }, zero + 3000)]
    : trip === THEIRS ? [stop("t1", "Start", 1, { lat: on.lat + 0.02, lng: on.lng }, zero - 60), stop(STOP, "Colorado Blvd", 2, on, when.leave ?? zero - 5), stop("t3", "The end", 3, { lat: 39.6, lng: on.lng }, zero + 3000)] : null;
  await useFixedFeed(context, page, () => [...vehicles(), ...more()], { makeStops: tripStops });
  const watched = [];
  await page.routeWebSocket(/for=card/, (ws) => {
    let timer = null;
    ws.onMessage((raw) => {
      const ids = JSON.parse(String(raw)).watch;
      watched.push(ids);
      clearInterval(timer);
      const send = () => {
        const at = {};
        if (ids.includes(off.id)) at[off.id] = { times: when.arrive ? [[MINE, when.arrive, "15"]] : [] };
        if (ids.includes(STOP)) at[STOP] = { times: [...(when.leave ? [[THEIRS, when.leave, "40"]] : []), [LATER, when.later, "40"]] };
        try { ws.send(JSON.stringify({ v: 2, kind: "stops", at: Date.now(), feed: nowS() - 10, stops: at })); } catch { /* closed */ }
      };
      send();
      timer = setInterval(send, 500);
    });
    ws.onClose((code, reason) => { clearInterval(timer); ws.close({ code, reason }); });
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__perf?.firstVehicle != null && document.querySelector(".vehicle-badge") && window.__find !== undefined, null, { timeout: 30_000 });
  return { context, page, when, watched, shot: (name) => page.screenshot({ path: `${out}/${name}-${width}-${scheme}.png`, animations: "disabled" }) };
}

const read = (page) => page.evaluate(() => {
  const card = document.getElementById("connect-card");
  const box = card.getBoundingClientRect();
  const ring = document.querySelector("path.found-stop")?.getBoundingClientRect();
  const button = document.getElementById("connect-quick").getBoundingClientRect();
  return {
    shown: !card.hidden, text: card.innerText.replace(/\s+/g, " "), word: card.querySelector(".connect-word")?.textContent ?? "", sub: card.querySelector(".connect-sub")?.textContent ?? "",
    rows: [...card.querySelectorAll(".dep-row")].map((r) => r.innerText.replace(/\s+/g, " ")), low: Math.min(...[...card.querySelectorAll(".dep-row, .connect-route")].map((r) => Math.round(r.getBoundingClientRect().height))),
    fits: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && box.height <= innerHeight * 0.45, wide: document.documentElement.scrollWidth > innerWidth,
    ring: Boolean(ring && ring.top > 0 && ring.bottom < box.top && ring.left > 0 && ring.right < innerWidth),
    signs: [...document.querySelectorAll(".vehicle-badge")].filter((b) => b.querySelector(".arr-sign")).map((b) => `${b.childNodes[0].textContent}:${b.querySelector(".arr-text").dataset.label}`).sort(),
    lit: document.querySelectorAll(".vehicle-selected").length, lines: document.querySelectorAll("path.connect-line").length, button: button.width > 0, vehicleCard: !document.getElementById("vehicle-card").hidden, kept: localStorage.getItem("rtd-map-connection") !== null
  };
});
// A second tap on one bus within a third of a second is a double tap to the page: wait it out.
const tapBus = async (page, label) => { await page.waitForTimeout(400); await page.locator(".vehicle-badge", { hasText: new RegExp(`^${label}`) }).first().tap({ force: true }); };
const until = (page, word) => page.waitForFunction((w) => (document.querySelector("#connect-card .connect-word")?.textContent ?? "").includes(w), word).catch(() => {});

async function follow(scheme, width) {
  const tag = (m) => `${scheme} ${width}: ${m}`;
  const { context, page, when, watched, shot } = await open(scheme, width);
  // the button is in a bus's folded card
  let s;
  await tapBus(page, "15");
  await page.waitForFunction(() => document.getElementById("connect-quick").getBoundingClientRect().width > 0).catch(() => fail(tag("the card of a bus does not offer the connection")));
  const words = () => page.evaluate(() => ({ tall: document.getElementById("vehicle-card").getBoundingClientRect().height, words: document.getElementById("connect-open").getBoundingClientRect().width > 0, quick: document.getElementById("connect-quick").getBoundingClientRect().width }));
  let bar = await words();
  if (bar.tall > 54.5 || bar.words || bar.quick < 44) fail(tag(`the folded bar: ${JSON.stringify(bar)}`));
  await page.locator("#vehicle-card-bar").tap();
  bar = await words();
  if (!bar.words || bar.quick) fail(tag(`the opened card: ${JSON.stringify(bar)}`));
  await page.locator("#vehicle-card-bar").tap();
  await shot("1-button");
  await page.locator("#connect-quick").tap();
  await page.waitForFunction(() => document.querySelector("[data-connect-trip]"));
  s = await read(page);
  await shot("2-list");
  if (s.rows.length !== 1 || !s.rows[0].startsWith(`40 ${HEAD}`) || !/ [23] min to spare$/.test(s.rows[0]) || !s.rows[0].includes(` at ${off.name}`)) fail(tag(`the list: ${JSON.stringify(s.rows)}`));
  if (!s.fits || s.wide || s.low < 44 || s.vehicleCard) fail(tag(`the list's card: ${JSON.stringify(s)}`));
  if (!watched.some((ids) => ids.includes(STOP)) || watched.some((ids) => ids.length > 40)) fail(tag(`the relay was asked for ${JSON.stringify(watched)}`));
  // followed
  await page.locator("[data-connect-trip]").tap();
  await until(page, "make it");
  await page.waitForFunction(() => document.querySelectorAll(".arr-sign").length === 2 && document.querySelectorAll("path.connect-line").length === 2).catch(() => {});
  s = await read(page);
  await shot("3-follow");
  if (s.word !== "You'll probably make it" && s.word !== "You should make it") fail(tag(`the answer: ${s.word}, ${s.sub}`));
  if (s.signs.length !== 2 || !s.signs[0].startsWith("15:") || !s.signs[1].startsWith("40:") || s.lit !== 2 || s.lines !== 2 || !s.ring || !s.fits || s.wide || !s.kept) fail(tag(`both buses on the map: ${JSON.stringify(s)}`));
  if (watched.at(-1).join() !== [off.id, STOP].join()) fail(tag(`while followed the relay is asked for ${watched.at(-1)}`));
  // their own bus runs late, then the other one does too
  when.arrive += 240;
  await until(page, "miss it");
  s = await read(page);
  await shot("4-late");
  if (s.word !== "You'll probably miss it" || !/short$/.test(s.sub)) fail(tag(`four minutes late: ${s.word}, ${s.sub}`));
  when.leave += 400;
  await until(page, "should make it");
  if ((await read(page)).word !== "You should make it") fail(tag("the other one is late too, and the answer stays"));
  // the card of one of the two goes over it, brings no other bus back, and gives the place back
  await tapBus(page, "40");
  await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden).catch(() => fail(tag("a bus cannot be opened while it is followed")));
  s = await read(page);
  if (s.shown || s.button || (await only(page)).badges !== "15,40") fail(tag(`the 40's card over it: ${JSON.stringify(s)}, on the map ${(await only(page)).badges}`));
  await page.locator("#vehicle-card-close").tap();
  await page.waitForFunction(() => !document.getElementById("connect-card").hidden).catch(() => fail(tag("closing the bus does not bring the connection back")));
  // the next visit goes on with it
  await page.reload({ waitUntil: "commit" });
  await until(page, "should make it");
  s = await read(page);
  if (!s.shown || s.word !== "You should make it") fail(tag(`after a reload: ${JSON.stringify(s)}`));
  // they get there, the other one leaves
  when.arrive = nowS() + 20;
  await page.waitForTimeout(900);
  when.arrive = null;
  await until(page, "You're there");
  s = await read(page);
  await shot("5-there");
  if (s.word !== "You're there" || !/^The 40 leaves in \d+ min$/.test(s.sub)) fail(tag(`at the stop: ${s.word}, ${s.sub}`));
  when.leave = nowS() + 20;
  await page.waitForTimeout(900);
  when.leave = null;
  await until(page, "has left");
  if ((await read(page)).word !== "The 40 has left") fail(tag(`the other one gone: ${(await read(page)).word}`));
  await page.locator("#connect-card-close").tap();
  await page.waitForTimeout(300);
  s = await read(page);
  if (s.shown || s.ring || s.lines || s.lit || s.kept) fail(tag(`closed, yet something stays: ${JSON.stringify(s)}`));
  await context.close();
}

async function byHand(scheme, width) {
  const tag = (m) => `${scheme} ${width}, no position: ${m}`;
  const { context, page, shot } = await open(scheme, width, { located: false });
  await page.locator("#map-find-toggle").tap();
  await page.locator('[data-find="connect"]').tap();
  await page.waitForFunction(() => !document.getElementById("connect-card").hidden);
  let s = await read(page);
  await shot("6-which");
  if (s.rows.length || !/Which bus are you on\? Tap it on the map/.test(s.text) || !s.fits) fail(tag(`asked which bus: ${s.text}`));
  await tapBus(page, "15");
  await page.waitForFunction(() => /What do you want to catch/.test(document.getElementById("connect-card").textContent)).catch(() => fail(tag("a bus tapped on the map is not taken")));
  await page.waitForFunction(() => document.querySelector("[data-connect-trip]"));
  await tapBus(page, "15");
  await page.waitForFunction(() => /That's the one you're on/.test(document.getElementById("connect-card").textContent)).catch(() => fail(tag("their own bus as the one to catch says nothing")));
  await tapBus(page, "40");
  await until(page, "make it");
  s = await read(page);
  if (!/make it/.test(s.word) || s.vehicleCard) fail(tag(`the other bus tapped on the map: ${JSON.stringify(s)}`));
  // back to the list; a route typed in the search narrows it, and one that is nowhere near says so; a stop opened then takes its place
  await page.locator("[data-connect-other]").tap();
  await page.waitForFunction(() => document.querySelector("[data-connect-trip]") && !document.querySelector(".connect-word"));
  const typed = async (route) => { await page.locator("#map-find-toggle").tap(); await page.locator("#map-find-input").fill(route); await page.locator(`[data-route="${route}"]`).tap(); await page.waitForTimeout(300); return read(page); };
  s = await typed("40");
  if (!s.shown || s.rows.length !== 2 || !s.rows.every((r) => r.startsWith("40 ")) || await page.evaluate(() => document.body.classList.contains("map-filtered"))) fail(tag(`the 40 typed in the search: ${JSON.stringify(s.rows)}, card up: ${s.shown}`));
  s = await typed("99");
  if (!/The 99 doesn't come near your stops/.test(s.text)) fail(tag(`the 99 typed in the search: ${s.text}`));
  await page.locator("#map-find-toggle").tap();
  await page.locator("#map-find-input").fill(off.id);
  await page.locator(`[data-stop="${off.id}"]`).tap();
  await page.waitForFunction(() => !document.getElementById("stop-card").hidden);
  if ((await read(page)).shown) fail(tag("a stop's card and the question are both up"));
  await context.close();
}

// The page opened again, and what is there at once: only the two buses, both in view though the person is somewhere else, and their minutes.
const only = (page) => page.evaluate(() => {
  const card = document.getElementById("connect-card").getBoundingClientRect();
  const badges = [...document.querySelectorAll(".vehicle-badge")];
  const seen = (e) => e && e.getBoundingClientRect().width > 0;
  return {
    badges: badges.map((b) => b.childNodes[0].textContent).sort().join(), inView: badges.every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= card.top; }),
    stations: seen(document.getElementById("map-hub-strip")) || document.querySelectorAll('.map-hub-map-marker, path[stroke="#f5a623"]').length > 0, buttons: seen(document.getElementById("map-find-toggle")) || seen(document.getElementById("map-options-toggle")),
    show: Boolean(document.querySelector("[data-connect-show]"))
  };
});
const clean = (o, badges) => o.badges === badges && o.inView && !o.stations && !o.buttons;

async function again(scheme, width) {
  const tag = (m) => `${scheme} ${width}, opened again: ${m}`;
  const { context, page, when, shot } = await open(scheme, width, { more: () => stationRows() });
  // a flick leaves the map gliding, far from the two buses; held still before it is let go, it stays where the finger left it
  const flick = async () => { const x = width / 2; await page.mouse.move(x, 150); await page.mouse.down(); for (let i = 1; i <= 6; i += 1) { await page.mouse.move(x + 10 * i, 150 + 55 * i); await page.waitForTimeout(8); } await page.mouse.up(); };
  const swipe = async () => { const x = width / 2; await page.mouse.move(x, 250); await page.mouse.down(); await page.mouse.move(x + 60, 330, { steps: 4 }); await page.mouse.move(x + 140, 420, { steps: 4 }); await page.waitForTimeout(200); await page.mouse.up(); await page.waitForTimeout(500); };
  // from the search: the one bus beside them is taken for theirs, and can be refused
  await page.locator("#map-find-toggle").tap();
  await page.locator('[data-find="connect"]').tap();
  await page.waitForFunction(() => document.querySelector("[data-connect-trip]"));
  await page.locator("[data-connect-not]").tap();
  await page.waitForFunction(() => /Which bus are you on/.test(document.getElementById("connect-card").textContent) && document.querySelector("[data-connect-mine]")).catch(() => fail(tag("the guessed bus cannot be refused")));
  await page.locator("[data-connect-mine]").first().tap();
  await page.waitForFunction(() => document.querySelector("[data-connect-trip]"));
  await page.locator("[data-connect-trip]").first().tap();
  await until(page, "make it");
  await page.waitForTimeout(900);
  let o = await only(page);
  await shot("7-only");
  if (!clean(o, "15,40") || o.show) fail(tag(`followed, the map shows ${JSON.stringify(o)}`));
  // moved by hand it stays where it was put, also when new positions come; "Show both" goes back
  await swipe();
  const put = await page.evaluate(() => window.__leafletMap.getCenter().toString());
  await page.waitForTimeout(5600);
  o = await only(page);
  if (!o.show || put !== await page.evaluate(() => window.__leafletMap.getCenter().toString())) fail(tag(`moved by hand: ${JSON.stringify(o)}`));
  await page.locator("[data-connect-show]").tap();
  await page.waitForTimeout(500);
  o = await only(page);
  if (!clean(o, "15,40") || o.show) fail(tag(`"Show both": ${JSON.stringify(o)}`));
  // another app for a while, the map left somewhere else, and their bus late meanwhile
  await flick();
  const visible = (state) => page.evaluate((state) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" }); document.dispatchEvent(new Event("visibilitychange")); }, state);
  await visible("hidden");
  when.arrive += 240;
  await page.waitForTimeout(1500);
  if (/miss it/.test((await read(page)).word)) fail(tag("a page in the background still asks the relay"));
  await visible("visible");
  await page.waitForFunction(() => /miss it/.test(document.querySelector(".connect-word")?.textContent ?? ""), null, { timeout: 3000 }).catch(() => fail(tag("back from another app the answer is not a new one")));
  await page.waitForTimeout(500);
  o = await only(page);
  if (!clean(o, "15,40") || o.show) fail(tag(`back from another app: ${JSON.stringify(o)}`));
  // closed and opened again somewhere else in town
  await context.setGeolocation({ latitude: 39.68, longitude: -104.99, accuracy: 15 });
  when.arrive -= 240;
  await page.goto("about:blank");
  await page.goto(url, { waitUntil: "commit" });
  await until(page, "make it");
  await page.waitForTimeout(1200);
  o = await only(page);
  await shot("8-again");
  if (!clean(o, "15,40") || o.show) fail(tag(`a new visit: ${JSON.stringify(o)}`));
  // off their own bus only the other one matters; when that one has left, the whole map is back
  when.arrive = nowS() + 20;
  await page.waitForTimeout(900);
  when.arrive = null;
  await until(page, "You're there");
  await page.waitForTimeout(600);
  o = await only(page);
  if (!clean(o, "40")) fail(tag(`at the stop: ${JSON.stringify(o)}`));
  when.leave = nowS() + 20;
  await page.waitForTimeout(900);
  when.leave = null;
  await until(page, "has left");
  await page.evaluate(() => { const m = window.__leafletMap; m.setZoom(13, { animate: false }); });
  await page.waitForTimeout(900);
  o = await only(page);
  if (o.badges.split(",").length < 4 || !o.buttons) fail(tag(`the other one has left, and the map is still ${JSON.stringify(o)}`));
  await context.close();
}

await Promise.all([follow("light", 375), follow("dark", 430), byHand("dark", 375), again("light", 402)].map((p) => p.catch((e) => fail(String(e.stack ?? e).slice(0, 700)))));
await browser.close();
console.log(failed ? "Failed." : "All good.");
process.exit(failed ? 1 : 0);
