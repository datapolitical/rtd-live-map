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
import { useFixedFeed, row, nowS } from "./test-feed.mjs";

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
const photoFile = JSON.parse(fs.readFileSync(new URL("../public/stop-photos.json", import.meta.url), "utf8"));
const places = JSON.parse(fs.readFileSync(new URL("../public/near-stops.json", import.meta.url), "utf8")).groups;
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
const caseRows = ([lat, lng]) => Object.entries(CASES).map(([k, c], i) => {
  const r = row({ id: `91${i}0`, route: c.guessed ? "" : c.route, trip: c.guessed ? "" : c.trip, lat: lat + c.dlat, lng: lng + c.dlng });
  r[13] = "Eastbound";
  if (c.guessed) r[14] = c.route;
  return r;
});

const browser = await webkit.launch();

async function scenario({ scheme, width, photoId, geolocation = true, listWithout = null, onPhoto = null }) {
  const centre = centreOf(photoId);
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
  await useFixedFeed(context, page, () => caseRows(centre));
  const state = { ids: [] };
  await page.routeWebSocket(/for=card/, (ws) => {
    let timer = null;
    const send = () => {
      const stops = {};
      if (state.ids.includes(String(photoId))) stops[photoId] = { times: [[CASES.A.trip, nowS() + 240, CASES.A.route]] };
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
  const buttonShown = () => page.evaluate(() => { const b = document.getElementById("stop-photo-open"); return !document.getElementById("vehicle-card-photo").hidden && b.offsetParent !== null; });
  const closeCard = async () => { await page.click("#vehicle-card-close"); await page.waitForFunction(() => document.getElementById("vehicle-card").hidden); };
  const dialogOpen = () => page.evaluate(() => !document.getElementById("stop-photo").hidden);
  const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  const mapView = () => page.evaluate(() => { const m = window.__leafletMap; const c = m.getCenter(); return [m.getZoom(), +c.lat.toFixed(6), +c.lng.toFixed(6)].join(","); });
  const shot = (name) => page.screenshot({ path: `${out}/${name}-${width}-${scheme}.png`, animations: "disabled", timeout: 20_000 });
  return { page, context, centre, log, tap, cardHeight, buttonShown, closeCard, dialogOpen, active, mapView, shot, state };
}

async function waitVehiclesAndBubble(s, tag) {
  await s.page.waitForFunction(() => window.__perf?.firstVehicle != null, null, { timeout: 30_000 }).catch(() => fail(tag("no vehicles drawn")));
  await s.page.waitForFunction(() => document.querySelectorAll(".arr-dot").length > 0, null, { timeout: 25_000 }).catch(() => fail(tag("no bubble appeared")));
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
  const heightWithout = await s.cardHeight();
  await s.closeCard();
  await s.tap("E");
  if (await s.buttonShown()) fail(tag("a button on a guessed route"));
  await s.closeCard();

  // the bus coming to the stop
  await s.tap("A");
  await page.waitForSelector("#vehicle-card-photo:not([hidden])", { timeout: 10_000 }).catch(() => fail(tag("no button on the bus coming to a stop with a photo")));
  const heightWith = await s.cardHeight();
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
  await page.keyboard.press("Tab");
  if ((await s.active()) !== "stop-photo-close") fail(tag(`Tab left the dialog: focus on ${await s.active()}`));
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
  if (s.log.list || s.log.photo) fail(tag(`list requests ${s.log.list}, photo requests ${s.log.photo} with no position`));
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
