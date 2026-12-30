// The station boxes along the top (WebKit, scripted feed, 402 wide, dark and light).
//   - the page opens with one slim line of names (no open box, no flash of one) while a station is on screen; a tap on a
//     name opens that station; nothing at the top with no station on screen
//   - panning and zooming do not fold them
//   - a tapped bus folds them to one slim line of names (real buttons, 44px or more, aria-expanded), the card stays at the
//     bottom; closing the card opens them again
//   - a tap on a folded name opens that station with the bus still selected; a tap on a station's marker does the same;
//     the other stays folded; closing the card restores both
//   - the search panel folds them too and sits below them; nothing overlaps; "Connecting..." sits below them
// Usage: PREVIEW_URL=https://... node scripts/station-top-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, row, openBoxes } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "station-top-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };

const POLY = {
  union: [[39.75305, -104.99980], [39.75315, -105.00100], [39.75480, -105.00325], [39.75570, -105.00355], [39.75605, -105.00280], [39.75525, -105.00180], [39.75405, -104.99980]],
  civic: [[39.74043, -104.98725], [39.74043, -104.98622], [39.74043, -104.98590], [39.74180, -104.98590], [39.74180, -104.98693], [39.74166, -104.98738], [39.74118, -104.98748], [39.74065, -104.98736]]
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
  const all = [];
  for (let la = Math.min(...las); la <= Math.max(...las) && all.length < 60; la += 0.00006)
    for (let lo = Math.min(...los); lo <= Math.max(...los) && all.length < 60; lo += 0.00006) if (inside([la, lo], poly)) all.push([la, lo]);
  const step = Math.max(1, Math.floor(all.length / n));
  return Array.from({ length: n }, (_, i) => all[(i * step) % all.length]);
};
const ROUTES = ["A", "C", "9", "15", "FMR", "100", "20"];
const feed = () => [
  ...["union", "civic"].flatMap((id, s) => pointsIn(POLY[id], 7).map(([lat, lng], i) => row({ id: `${30 + s}${String(i).padStart(2, "0")}`, route: ROUTES[(i + s) % ROUTES.length], trip: `t${s}${i}`, lat, lng }))),
  row({ id: "9001", route: "15", trip: "tfree", lat: 39.7466, lng: -104.9950 }) // a bus away from both stations, in the middle of the screen
];
const NAMES = { union: "Union Station", civic: "Civic Center" };

const browser = await webkit.launch();
const hit = (a, b) => a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5;

const read = (page) => page.evaluate(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return b.width && b.height ? { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height } : null; };
  const strip = document.getElementById("map-hub-strip");
  const shown = !strip.hidden && getComputedStyle(strip).display !== "none";
  return {
    shown, strip: shown ? r(strip) : null, folded: strip.classList.contains("map-hub-strip-folded"), picked: strip.classList.contains("map-hub-strip-picked"),
    sections: [...strip.querySelectorAll(".map-hub-section")].map((e) => ({ id: e.dataset.hubId, ...r(e) })),
    folds: [...strip.querySelectorAll(".map-hub-fold")].map((e) => ({ id: e.dataset.hubFold, tag: e.tagName, expanded: e.getAttribute("aria-expanded"), text: e.textContent.trim(), ...r(e) })),
    card: document.getElementById("vehicle-card").hidden ? null : r(document.getElementById("vehicle-card")),
    panel: document.getElementById("map-find-panel").hidden ? null : r(document.getElementById("map-find-panel")),
    status: r(document.getElementById("map-status")),
    controls: ["map-find-toggle", "map-options-toggle"].map((id) => r(document.getElementById(id))).concat([r(document.querySelector(".map-location-button"))]).filter(Boolean),
    debug: r(document.getElementById("map-debug")), credit: r(document.querySelector(".leaflet-control-attribution")),
    vh: innerHeight
  };
});
// What a step that never came about left behind: what is open, and the last taps the page was given (watchTaps).
const seen = (page) => page.evaluate(() => JSON.stringify({
  boxes: document.querySelectorAll(".map-hub-section").length, folds: document.querySelectorAll(".map-hub-fold").length,
  card: !document.getElementById("vehicle-card").hidden, search: !document.getElementById("map-find-panel").hidden,
  focus: document.activeElement?.id || document.activeElement?.tagName, now: Math.round(performance.now()), taps: window.__taps?.slice(-8)
})).catch((e) => String(e.message).slice(0, 100));
const watchTaps = () => {
  window.__taps = [];
  for (const type of ["pointerdown", "pointercancel", "click"]) addEventListener(type, (e) => window.__taps.push([type, Math.round(performance.now()), e.target?.id || String(e.target?.className?.baseVal ?? e.target?.className ?? "").slice(0, 40)]), true);
};
const waitFor = (page, fn, arg, what) => page.waitForFunction(fn, arg, { timeout: 8000 }).catch(async () => fail(`${what}: ${await seen(page)}`));

for (const scheme of ["dark", "light"]) {
  const tag = (m) => `${scheme}: ${m}`;
  const context = await browser.newContext({ viewport: { width: 402, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  // These checks read open boxes for longer than the 15 s fold; a touch every 4 s keeps them open, as a hand on the map would.
  // It must not bubble: a touch outside the search panel closes the panel.
  await page.addInitScript(() => setInterval(() => document.getElementById("map-hub-strip")?.dispatchEvent(new Event("pointerdown", { bubbles: false })), 4000));
  await page.addInitScript(watchTaps);
  await useFixedFeed(context, page, feed);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  const shot = (name) => page.screenshot({ path: `${out}/${name}-${scheme}.png` });

  // A station off screen: nothing at the top.
  await page.evaluate(() => window.__leafletMap.setView([39.70, -104.90], 14, { animate: false }));
  await page.waitForTimeout(1200);
  let d = await read(page);
  if (d.shown) fail(tag(`the top is drawn with no station on screen: ${JSON.stringify(d.strip)}`));

  // Both on screen, nothing picked, the page just opened: one slim line of names and no open box.
  await page.evaluate(() => window.__leafletMap.setView([39.7466, -104.9950], 14, { animate: false }));
  await waitFor(page, () => document.querySelectorAll(".map-hub-fold").length === 2, null, tag("the two station names did not appear"));
  await page.waitForTimeout(600);
  d = await read(page);
  if (d.sections.length || d.folds.length !== 2 || !d.folded) fail(tag(`on load the stations are not one slim line: ${JSON.stringify({ sections: d.sections.length, folds: d.folds.length, folded: d.folded })}`));
  for (const f of d.folds) {
    if (f.tag !== "BUTTON" || f.expanded !== "false" || f.h < 43.5 || !/▾/.test(f.text)) fail(tag(`a name on load is not a 44px button with aria-expanded=false and a ▾: ${JSON.stringify(f)}`));
  }
  await shot("0-slim");
  // A tap on each name opens its box.
  await openBoxes(page);
  await waitFor(page, () => document.querySelectorAll(".map-hub-section").length === 2, null, tag("two station boxes did not open after a tap on each name"));
  await page.waitForTimeout(600);
  d = await read(page);
  if (d.sections.length !== 2 || d.folds.length || d.folded) fail(tag(`at rest: ${JSON.stringify({ sections: d.sections.length, folds: d.folds.length, folded: d.folded })}`));
  if (d.strip && (d.strip.t < 7 || d.strip.t > 20)) fail(tag(`the boxes are not along the top: ${d.strip.t}px down`));
  if (d.strip) for (const c of [...d.controls, d.debug, d.credit]) if (hit(d.strip, c)) fail(tag("the boxes overlap a button or the credit"));
  await shot("1-open");
  const openHeight = d.strip?.h;

  // Panning and zooming do not fold them.
  await page.evaluate(() => { const m = window.__leafletMap; m.panBy([30, 10], { animate: false }); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { const m = window.__leafletMap; m.setView([39.7466, -104.9950], 14.4, { animate: false }); });
  await page.waitForTimeout(700);
  d = await read(page);
  if (d.sections.length !== 2 || d.folds.length) fail(tag(`panning or zooming changed the boxes: ${JSON.stringify({ sections: d.sections.length, folds: d.folds.length })}`));
  await page.evaluate(() => window.__leafletMap.setView([39.7466, -104.9950], 14, { animate: false }));
  await page.waitForTimeout(500);

  // A bus: fold to one slim line, the card at the bottom.
  const tapBus = async () => {
    await page.locator(".vehicle-marker-wrap .vehicle-badge").first().tap({ timeout: 5000 });
    await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden, null, { timeout: 8000 });
    await page.waitForTimeout(500);
  };
  await tapBus();
  d = await read(page);
  if (!d.card) fail(tag("no bus card opened"));
  if (d.sections.length || !d.folded || d.folds.length !== 2) fail(tag(`with a bus open the boxes are not one slim line: ${JSON.stringify({ sections: d.sections.length, folded: d.folded, folds: d.folds.length })}`));
  for (const f of d.folds) {
    if (f.tag !== "BUTTON" || f.expanded !== "false") fail(tag(`a folded name is not a button with aria-expanded=false: ${JSON.stringify(f)}`));
    if (f.h < 43.5) fail(tag(`a folded name is ${f.h}px tall, under 44`));
    if (!/▾/.test(f.text) || !Object.values(NAMES).some((n) => f.text.startsWith(n))) fail(tag(`a folded name reads "${f.text}"`));
  }
  if (d.strip && openHeight && d.strip.h >= openHeight) fail(tag(`the slim line (${d.strip.h}px) is not slimmer than the open boxes (${openHeight}px)`));
  if (d.strip && d.card && d.strip.b > d.card.t) fail(tag("the slim line reaches the card"));
  if (d.strip) for (const c of [...d.controls, d.debug, d.credit, d.card]) if (hit(d.strip, c)) fail(tag("the slim line overlaps something"));
  if (d.card) for (const c of [...d.controls, d.debug]) if (hit(d.card, c)) fail(tag("the card overlaps a button or the debug line"));
  await shot("2-folded-bus");

  // Closing the card restores them.
  await page.locator("#vehicle-card-close").tap();
  await waitFor(page, () => document.querySelectorAll(".map-hub-section").length === 2 && !document.querySelector(".map-hub-fold"), null, tag("closing the card did not restore both boxes"));

  // A folded name opens that station with the bus still selected; the other stays folded.
  await tapBus();
  await page.locator('.map-hub-fold[data-hub-fold="civic"]').tap();
  await waitFor(page, () => document.querySelectorAll(".map-hub-section").length === 1, null, tag("a tap on a folded name did not open its box"));
  await page.waitForTimeout(500);
  d = await read(page);
  if (d.sections.length !== 1 || d.sections[0].id !== "civic" || d.folds.length !== 1 || d.folds[0].id !== "union" || d.folds[0].expanded !== "false") fail(tag(`open-while-selected: ${JSON.stringify({ sections: d.sections.map((s) => s.id), folds: d.folds.map((f) => f.id) })}`));
  if (!d.card) fail(tag("the bus card went away when a station was opened"));
  if (d.strip && d.card && d.strip.b > d.card.t) fail(tag("the opened box reaches the card"));
  if (d.strip) for (const c of [...d.controls, d.debug, d.credit]) if (hit(d.strip, c)) fail(tag("the opened box overlaps a button or the credit"));
  await shot("3-opened-while-selected");
  await page.locator("#vehicle-card-close").tap();
  await waitFor(page, () => document.querySelectorAll(".map-hub-section").length === 2 && !document.querySelector(".map-hub-fold"), null, tag("closing the card did not restore both boxes after opening one"));

  // A tap on a station's marker opens its box and leaves the other folded.
  await tapBus();
  await page.locator(".map-hub-map-marker-union").first().tap({ timeout: 5000 });
  await waitFor(page, () => document.querySelectorAll(".map-hub-section").length === 1, null, tag("a tap on the station marker did not open its box"));
  d = await read(page);
  if (d.sections[0]?.id !== "union" || d.folds.map((f) => f.id).join() !== "civic" || !d.card) fail(tag(`marker tap: ${JSON.stringify({ sections: d.sections.map((s) => s.id), folds: d.folds.map((f) => f.id), card: !!d.card })}`));
  await page.locator("#vehicle-card-close").tap();
  await waitFor(page, () => document.querySelectorAll(".map-hub-section").length === 2 && !document.querySelector(".map-hub-fold"), null, tag("closing the card did not restore both boxes after a marker tap"));
  await page.waitForTimeout(400);

  // Search: folds them and sits below them; Escape restores them.
  await page.locator("#map-find-toggle").tap();
  await waitFor(page, () => document.querySelectorAll(".map-hub-fold").length === 2 && !document.getElementById("map-find-panel").hidden, null, tag("opening the search did not fold the boxes"));
  await page.waitForTimeout(500);
  d = await read(page);
  if (d.panel && d.strip && d.panel.t < d.strip.b - 0.5) fail(tag(`the search panel (${d.panel.t}) starts above the end of the boxes (${d.strip.b})`));
  await shot("4-search");
  await page.keyboard.press("Escape");
  await waitFor(page, () => document.querySelectorAll(".map-hub-section").length === 2 && !document.querySelector(".map-hub-fold"), null, tag("closing the search did not restore both boxes"));

  // The "Connecting..." line sits below the boxes.
  await page.evaluate(() => { const st = document.getElementById("map-status"); document.getElementById("map-status-text").textContent = "Connecting…"; st.dataset.state = "loading"; });
  await page.waitForTimeout(300);
  d = await read(page);
  if (d.status && d.strip && d.status.t < d.strip.b + 4) fail(tag(`the status line (${d.status.t}) is not below the boxes (${d.strip.b})`));
  await shot("5-connecting");
  await context.close();
}
await browser.close();
console.log(failed ? "FAILED" : "all passed");
process.exit(failed ? 1 : 0);
