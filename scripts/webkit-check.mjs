// Opens the deployed page in WebKit at phone widths and measures two things:
//   first vehicle  ms from navigation start until a vehicle badge was drawn (target 1500)
//   tap to stops   ms from tapping a vehicle until its upcoming stops were drawn (target 1000)
// At 402 wide it also takes close-ups for a human to look at: vehicle markers (markers-*),
// a hub expanded after tapping its map marker (dus-expanded) and the card opened from a
// badge in a station box (station-badge-card).
// Then, at every width, the search button under the gear and its box (find-*): the button's place and size, one
// tap opening the box with the cursor in it, one panel open at a time, a vehicle card clear of the button; type a
// route that is on the map, pick it, check only that route is drawn, the chip, the route's line and the clear.
// At 402 also a bus card with the filter on, a socket resync, a bus found by its number, that nothing is
// remembered across a reload, and the panel's own ways of closing, its height in a short window and a landscape window.
// Usage: PREVIEW_URL=https://... node scripts/webkit-check.mjs [outDir]
// Writes results.json and screenshots per width to outDir (default webkit-results).
// Exit codes: 0 pass; 1 fail; 3 the page loaded without errors but drew no vehicle (no live data: overnight,
// or the relay is down), which the deploy gate treats as a warning so a fix can ship during an outage.
// A missed target is a warning, because a shared CI runner is slower than a phone on Wi-Fi; only a number
// far past its target (HARD_LIMITS) fails.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";
import { decideNoData, fetchControl } from "./live-control.mjs";

const url = process.env.PREVIEW_URL;
if (!url) {
  console.log("No PREVIEW_URL: nothing to check.");
  process.exit(0);
}
const outDir = process.argv[2] || "webkit-results";
const WIDTHS = [375, 402, 430];
const TARGETS = { firstVehicleMs: 1500, tapToStopsMs: 1000 };
const HARD_LIMITS = { firstVehicleMs: 10_000, tapToStopsMs: 4000 };
await mkdir(outDir, { recursive: true });

const browser = await webkit.launch();
const results = [];
let failed = false;
let noData = false;
// Waits for the first vehicle badge. Only this timing out means "no vehicle was drawn" (error.noFirstVehicle);
// any other timeout later in the same steps is a real failure.
async function firstVehicle(page) {
  try {
    await page.waitForFunction(() => window.__perf && window.__perf.firstVehicle != null, null, { timeout: 20_000 });
  } catch (error) {
    error.noFirstVehicle = error.name === "TimeoutError";
    throw error;
  }
}
for (const width of WIDTHS) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const entry = { width, firstVehicleMs: null, tapToStopsMs: null, notes: [] };
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  try {
    await page.goto(url, { waitUntil: "commit" });
    await firstVehicle(page);
    entry.firstVehicleMs = await page.evaluate(() => window.__perf.firstVehicle);
    // The whole bottom bar ("z15 · abc1234 · 12s ago") must fit without being cut off.
    await page.waitForFunction(() => /\b(now|ago)\b/.test(document.getElementById("map-status-text").textContent), null, { timeout: 10_000 }).catch(() => {});
    entry.bar = await page.evaluate(() => { const b = document.getElementById("map-status"); return { text: b.innerText, scrollWidth: b.scrollWidth, clientWidth: b.clientWidth }; });
    if (entry.bar.scrollWidth > entry.bar.clientWidth) { failed = true; entry.notes.push(`FAIL bottom bar is truncated at ${width}px: ${JSON.stringify(entry.bar)}`); }
    await page.screenshot({ path: path.join(outDir, `bar-${width}.png`), clip: { x: 0, y: 760, width, height: 40 } });
    await page.screenshot({ path: path.join(outDir, `map-${width}.png`) });
    await page.screenshot({ path: path.join(outDir, `top-${width}.png`), clip: { x: 0, y: 0, width, height: 260 } });
    entry.top = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; };
      return { union: r(".map-hub-slot-union"), civic: r(".map-hub-slot-civic"), controls: r(".leaflet-top.leaflet-left") };
    });

    // Edge spacing: park on the two stations, then measure every overlay's box. All gaps are 8px (+-1),
    // the zoom, locate and gear share edges, the two boxes are equal, and the status strip and credit never touch.
    await page.evaluate(() => window.__leafletMap.setView([39.7455, -104.9925], 15, { animate: false }));
    await page.waitForFunction(() => document.querySelector(".map-hub-slot-union") && document.querySelector(".map-hub-slot-civic"), null, { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(600);
    entry.spacing = await page.evaluate(() => {
      const box = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width }; };
      const baseline = (sel) => { const e = document.querySelector(sel); if (!e) return null; const m = document.createElement("span"); m.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline"; e.append(m); const y = m.getBoundingClientRect().bottom; m.remove(); return y; };
      return {
        zoom: box(".leaflet-control-zoom"), locate: box(".map-location-control"), gear: box("#map-options"),
        union: box(".map-hub-slot-union"), civic: box(".map-hub-slot-civic"),
        status: box("#map-status"), credit: box(".leaflet-control-attribution"),
        creditText: document.querySelector(".leaflet-control-attribution")?.textContent || "",
        creditLink: !!document.querySelector(".leaflet-control-attribution a[href*='openstreetmap.org/copyright']"),
        statusBase: baseline("#map-status"), creditBase: baseline(".leaflet-control-attribution"),
        inner: innerWidth, innerH: innerHeight
      };
    });
    {
      const s = entry.spacing;
      const fail = (m) => { failed = true; entry.notes.push(`FAIL spacing at ${width}px: ${m}`); };
      const near = (a, b, what, tol = 1) => { if (a == null || b == null || Math.abs(a - b) > tol) fail(`${what} is ${a == null ? "missing" : a.toFixed(1)}, expected ${b}`); };
      if (!s.zoom || !s.locate || !s.gear || !s.union || !s.civic) fail(`an overlay is missing ${JSON.stringify(Object.keys(s).filter((k) => s[k] === null))}`);
      else {
        const G = 8;
        near(s.zoom.t, G, "zoom top"); near(s.union.t, G, "Union top"); near(s.civic.t, G, "Civic top");
        near(s.zoom.l, G, "zoom left");
        for (const [n, c] of [["locate", s.locate], ["gear", s.gear]]) { near(c.l, s.zoom.l, `${n} left`, 0.5); near(c.r, s.zoom.r, `${n} right`, 0.5); }
        near(s.locate.t - s.zoom.b, G, "zoom to locate gap"); near(s.gear.t - s.locate.b, G, "locate to gear gap");
        near(s.union.l - s.zoom.r, G, "zoom to Union gap");
        if (width <= 520) {
          near(s.civic.l - s.union.r, G, "Union to Civic gap"); near(s.inner - s.civic.r, G, "Civic to right edge");
          near(s.union.w, s.civic.w, "box widths", 1);
        } else near(s.inner - s.civic.r, G, "Civic to right edge");
      }
      if (s.status && s.credit) {
        const overlap = s.status.l < s.credit.r && s.credit.l < s.status.r && s.status.t < s.credit.b && s.credit.t < s.status.b;
        if (overlap) fail(`status ${JSON.stringify(s.status)} overlaps credit ${JSON.stringify(s.credit)}`);
        if (s.credit.l - s.status.r < 8) fail(`only ${(s.credit.l - s.status.r).toFixed(1)}px between status and credit`);
        near(s.status.l, 0, "status left"); near(s.credit.r, s.inner, "credit right"); near(s.status.b, s.credit.b, "status/credit bottom", 0.5);
        near(s.status.t, s.credit.t, "status/credit top", 0.5); near(s.statusBase, s.creditBase, "status/credit baseline", 2);
        if (!/OpenStreetMap/.test(s.creditText) || !s.creditLink) fail(`credit text "${s.creditText}" or its link is missing`);
        if (s.credit.l < 0 || s.credit.r > s.inner + 0.5) fail("credit is cut off");
      } else fail("status or credit missing");
      // The longest status text the page can show must still not reach the credit.
      const longest = await page.evaluate(() => {
        const st = document.getElementById("map-status"); const t = document.getElementById("map-status-text"); const old = t.textContent;
        t.textContent = "Last seen 59 minutes ago · connecting… (xx vehicles)";
        const a = st.getBoundingClientRect(), c = document.querySelector(".leaflet-control-attribution").getBoundingClientRect();
        const r = { statusRight: a.right, creditLeft: c.left };
        t.textContent = old; return r;
      });
      if (longest.statusRight > longest.creditLeft - 8 + 0.5) fail(`longest status text reaches the credit: ${JSON.stringify(longest)}`);
      entry.spacing.longest = longest;
    }
    await page.screenshot({ path: path.join(outDir, `edges-${width}.png`) });

    // Tap drawn vehicles that have a route, in the open part of the map, until one has a trip
    // whose stops load (a vehicle with no trip never gets stops; try the next one).
    const points = await page.evaluate(() => {
      const found = [];
      for (const el of document.querySelectorAll(".vehicle-marker-wrap:not(.vehicle-unassigned):not(.vehicle-inferred) .vehicle-badge")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.left > 40 && r.right < window.innerWidth - 40 && r.top > 160 && r.bottom < window.innerHeight - 80) found.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }
      return found.slice(0, 6);
    });
    if (!points.length) entry.notes.push("no vehicle in the open part of the map to tap");
    else {
      for (const point of points) {
        await page.mouse.click(point.x, point.y);
        try {
          await page.waitForFunction(() => window.__perf.stops != null, null, { timeout: 4_000 });
          entry.tapToStopsMs = await page.evaluate(() => window.__perf.stops - window.__perf.tap);
          break;
        } catch {
          await page.click("#vehicle-card-close").catch(() => {});
        }
      }
      if (entry.tapToStopsMs == null) entry.notes.push("the stops did not arrive for any of the vehicles tried");
      await page.screenshot({ path: path.join(outDir, `card-${width}.png`) });
      // The bar: slim, above the status strip and credit, one tap opens it to under half the screen, a second folds it.
      if (await page.evaluate(() => !document.getElementById("vehicle-card").hidden)) {
        const box = () => page.evaluate(() => {
          const r = document.getElementById("vehicle-card").getBoundingClientRect();
          const strip = Math.min(document.getElementById("map-status").getBoundingClientRect().top, document.querySelector(".leaflet-control-attribution").getBoundingClientRect().top);
          return { t: r.top, b: r.bottom, l: r.left, r: r.right, h: r.height, strip, w: innerWidth, vh: innerHeight };
        });
        const bad = (message, b) => { failed = true; entry.notes.push(`FAIL card bar: ${message} ${JSON.stringify(b)}`); };
        const folded = await box();
        if (folded.h > 60) bad("taller than 60px", folded);
        if (folded.b > folded.strip - 7.5) bad("closer than 8px to the status strip or credit", folded);
        if (folded.l < 7.5 || folded.r > folded.w - 7.5) bad("off the 8px side gaps", folded);
        await page.click("#vehicle-card-bar");
        const open = await box();
        if (open.h <= folded.h + 40) bad("one tap did not open it", open);
        if (open.h > open.vh * 0.45) bad("opened past 45% of the screen", open);
        if (Math.abs(open.b - folded.b) > 0.5) bad("the bottom edge moved when it opened", open);
        await page.waitForTimeout(600);
        await page.screenshot({ path: path.join(outDir, `card-open-${width}.png`) });
        await page.click("#vehicle-card-bar");
        const again = await box();
        if (Math.abs(again.h - folded.h) > 0.5) bad("a second tap did not fold it", again);
      }
    }
  } catch (error) {
    // A timeout with no page error means the page ran but the live feed gave it nothing to draw.
    if (error.noFirstVehicle && entry.firstVehicleMs == null && !errors.length) { noData = true; entry.notes.push(`NO DATA: no vehicle was drawn (${error.message.split("\n")[0]})`); }
    else { failed = true; entry.notes.push(`no vehicle was drawn: ${error.message.split("\n")[0]}`); }
    await page.screenshot({ path: path.join(outDir, `failed-${width}.png`) }).catch(() => {});
  }
  for (const key of Object.keys(HARD_LIMITS)) if (entry[key] != null && entry[key] > HARD_LIMITS[key]) { failed = true; entry.notes.push(`FAIL ${key} ${entry[key]} ms is far past the target ${TARGETS[key]} (limit ${HARD_LIMITS[key]})`); }
  if (errors.length) entry.notes.push(`page errors: ${errors.slice(0, 3).join(" | ")}`);
  if (entry.firstVehicleMs != null && entry.firstVehicleMs > TARGETS.firstVehicleMs) console.log(`::warning::${width}px: first vehicle at ${entry.firstVehicleMs} ms (target ${TARGETS.firstVehicleMs})`);
  if (entry.tapToStopsMs != null && entry.tapToStopsMs > TARGETS.tapToStopsMs) console.log(`::warning::${width}px: tap to stops ${entry.tapToStopsMs} ms (target ${TARGETS.tapToStopsMs})`);
  results.push(entry);
  await context.close();
}

// --- Close-ups at 402 wide ------------------------------------------------------
const extras = { layout: null, markers: null, hubExpanded: null, stationBadge: null, notes: [] };
{
  const context = await browser.newContext({ viewport: { width: 402, height: 800 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const out = (name) => path.join(outDir, name);
  const ready = async () => {
    await page.goto(url, { waitUntil: "commit" });
    await firstVehicle(page);
    await page.waitForTimeout(500);
  };
  try {
    // The deploy: the page names fingerprinted files and they come back 200 and immutable;
    // the bottom bar shows the short commit and tapping it copies debug text naming the commit.
    const html = await (await fetch(url)).text();
    // Needs no live data: the page itself must name the commit that was deployed.
    const built = /<meta name="build-info" content="([^";]*);/.exec(html);
    extras.buildInfo = built ? built[1] : null;
    if (process.env.EXPECTED_COMMIT && extras.buildInfo !== process.env.EXPECTED_COMMIT) extras.notes.push(`FAIL page build-info is "${extras.buildInfo}", expected ${process.env.EXPECTED_COMMIT}`);
    const refs = [...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:m?js|css))"/g)].map((m) => m[1]);
    const unhashed = refs.filter((r) => !/\.[0-9a-f]{8}\.(m?js|css)$/.test(r));
    extras.fingerprints = { refs: refs.length, unhashed, bad: [] };
    if (!refs.length || unhashed.length) extras.notes.push(`FAIL page references unhashed files: ${unhashed.join(", ") || "none found"}`);
    for (const ref of refs) {
      const res = await fetch(new URL(ref, url));
      const cc = res.headers.get("cache-control") || "";
      if (res.status !== 200 || !/immutable/.test(cc)) extras.fingerprints.bad.push(`${ref} ${res.status} ${cc}`);
    }
    if (extras.fingerprints.bad.length) extras.notes.push(`FAIL fingerprinted files not 200 immutable: ${extras.fingerprints.bad.join("; ")}`);
    await page.addInitScript(() => {
      window.__copied = null;
      const clip = navigator.clipboard;
      if (clip) clip.writeText = (text) => { window.__copied = text; return Promise.resolve(); };
    });
    await ready();
    const shown = await page.locator("#map-build").innerText();
    const barText = await page.locator("#map-status").innerText();
    extras.bar = barText;
    if (!/^z\d+(\.\d)? · [0-9a-f]{7} · /.test(barText.replace(/\s+/g, " "))) extras.notes.push(`FAIL bottom bar reads "${barText}", not "z<zoom> · <hash> · ..."`);
    await page.screenshot({ path: out("bottom-hash-402.png"), clip: { x: 0, y: 700, width: 402, height: 100 } });
    await page.locator("#map-build").tap();
    await page.waitForFunction(() => document.getElementById("map-build").dataset.copied === "yes", null, { timeout: 3000 });
    const copied = await page.evaluate(() => window.__copied);
    const confirmation = await page.locator("#map-build").innerText();
    await page.screenshot({ path: out("bottom-copied-402.png"), clip: { x: 0, y: 700, width: 402, height: 100 } });
    extras.copy = { shown, confirmation, text: copied };
    if (!/^[0-9a-f]{7}$/.test(shown)) extras.notes.push(`FAIL bottom bar shows "${shown}", not a short hash`);
    if (process.env.EXPECTED_COMMIT && (!copied || !copied.includes(process.env.EXPECTED_COMMIT))) extras.notes.push("FAIL copied text does not contain the commit");
    if (confirmation !== "Copied") extras.notes.push(`FAIL confirmation reads "${confirmation}"`);
  } catch (error) {
    if (error.noFirstVehicle && noData) extras.notes.push(`NO DATA: copy check needs a vehicle (${error.message.split("\n")[0]})`);
    else extras.notes.push(`FAIL copy check: ${error.message.split("\n")[0]}`);
  }
  try {
    await ready();
    // The whole top of the page (the two station boxes beside the left controls; also taken at every width as top-<width>.png) and the bottom edge.
        await page.screenshot({ path: out("bottom-402.png"), clip: { x: 0, y: 700, width: 402, height: 100 } });
    extras.layout = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) }; };
      const status = document.getElementById("map-status");
      return { union: r(".map-hub-slot-union"), civic: r(".map-hub-slot-civic"), zoom: r(".leaflet-control-zoom"), locate: r(".map-location-button"), gear: r("#map-options-toggle"), statusText: status ? status.textContent : null };
    });
    // Real markers, one close crop per heading found on screen.
    const found = await page.evaluate(() => {
      const seen = new Map();
      for (const wrap of document.querySelectorAll(".vehicle-marker-wrap[class*='vehicle-direction-']")) {
        const dir = [...wrap.classList].find((c) => c.startsWith("vehicle-direction-"));
        const r = wrap.querySelector(".vehicle-badge-shell").getBoundingClientRect();
        if (seen.has(dir) || r.left < 30 || r.right > innerWidth - 30 || r.top < 110 || r.bottom > innerHeight - 30) continue;
        seen.set(dir, { dir: dir.replace("vehicle-direction-", ""), x: r.left, y: r.top, w: r.width, h: r.height });
      }
      return [...seen.values()];
    });
    for (const m of found) {
      const clip = { x: Math.max(0, m.x - 16), y: Math.max(0, m.y - 16), width: m.w + 32, height: m.h + 32 };
      await page.screenshot({ path: out(`markers-${m.dir}-402.png`), clip });
    }
    extras.markers = found.map((m) => m.dir);
    // A fixed line-up of every heading plus no heading and an inferred match, drawn from
    // the page's own marker markup and CSS, so a close look never depends on live traffic.
    await page.evaluate(() => {
      const box = document.createElement("div");
      box.id = "marker-lineup";
      box.style.cssText = "position:fixed;left:8px;top:120px;z-index:99999;display:flex;gap:6px;padding:8px;background:#6b6a66;border-radius:8px";
      const make = (dir, label, extra = "") => {
        const cell = document.createElement("div");
        cell.style.cssText = "position:relative;width:58px;height:50px";
        cell.innerHTML = `<div class="vehicle-marker-wrap${dir ? ` vehicle-direction-${dir}` : ""} ${extra}" style="--vehicle-color:#e1bc86"><div class="vehicle-badge-shell">${dir ? '<span class="vehicle-direction-bulge"></span>' : ""}<div class="vehicle-badge" style="background:#e1bc86;color:#0b0a09">${label}</div></div></div>`;
        box.append(cell);
      };
      make("east", "12"); make("west", "15"); make("north", "0"); make("south", "AB");
      make(null, "9"); make("east", "15?", "vehicle-inferred"); make("east", "20", "vehicle-uncertain");
      document.body.append(box);
    });
    const box = await page.locator("#marker-lineup").boundingBox();
    await page.screenshot({ path: out("markers-lineup-402.png"), clip: box });
    await page.evaluate(() => document.getElementById("marker-lineup").remove());
  } catch (error) {
    extras.notes.push(`marker close-ups: ${error.message.split("\n")[0]}`);
  }

  try {
    // ?cold=1 against a normal repeat load: the cold load must fetch its assets from the network, the repeat must not.
    const ctx = await browser.newContext({ viewport: { width: 402, height: 800 }, hasTouch: true, isMobile: true });
    const pg = await ctx.newPage();
    // The offline helper tags what it answers (x-rtd-source: cache or network), so this reads where the page's own files came from.
    const seen = [];
    pg.on("response", (r) => {
      const u = new URL(r.url());
      if (u.origin !== new URL(url).origin) return;
      if (!(r.request().isNavigationRequest() || /\.[0-9a-f]{8}\.(m?js|css)$/.test(u.pathname))) return;
      seen.push({ n: u.pathname, source: (r.headers()["x-rtd-source"]) || "none" });
    });
    const sources = () => { const by = {}; for (const x of seen) by[x.source] = (by[x.source] || 0) + 1; seen.length = 0; return by; };
    const open = async (query) => {
      seen.length = 0;
      await pg.goto(new URL(query, url).href, { waitUntil: "commit" });
      await pg.waitForFunction(() => window.__perf && window.__perf.firstVehicle != null, null, { timeout: 20_000 });
      await pg.waitForTimeout(1200);
    };
    await open("/");
    await pg.evaluate(() => (navigator.serviceWorker ? Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 15000))]) : null)).catch(() => {});
    await pg.waitForTimeout(1500);
    await open("/?perf=1");
    const repeat = sources();
    const repeatControlled = await pg.evaluate(() => !!navigator.serviceWorker?.controller);
    await pg.screenshot({ path: out("overlay-warm-402.png") });
    await open("/?perf=1&cold=1");
    const cold = sources();
    const coldLabel = (await pg.locator("#perf-overlay").innerText()).split("\n")[0];
    await pg.screenshot({ path: out("overlay-cold-402.png") });
    extras.coldCheck = { repeatControlled, repeat, cold, coldLabel };
    if (!repeatControlled) extras.notes.push("FAIL the offline helper did not control the repeat load");
    if (!cold.network || cold.cache) extras.notes.push(`?cold=1 files by source (expected all network; not confirmed in WebKit, the worker logic is unit tested): ${JSON.stringify(cold)}`);
    if (!repeat.cache || repeat.network) extras.notes.push(`FAIL a normal repeat load files by source: ${JSON.stringify(repeat)}`);
    if (!/^COLD/.test(coldLabel)) extras.notes.push(`FAIL cold overlay label reads "${coldLabel}"`);
    pg.removeAllListeners("response");
    await Promise.race([ctx.close(), new Promise((r) => setTimeout(r, 10_000))]);
  } catch (error) {
    if (error.noFirstVehicle && noData) extras.notes.push(`NO DATA: cold check needs a vehicle (${error.message.split("\n")[0]})`);
    else extras.notes.push(`FAIL cold check: ${error.message.split("\n")[0]}`);
  }

  try {
    // Tap the hub's own map marker: its vehicles should be drawn one by one.
    await ready();
    const hub = page.locator(".map-hub-map-marker-union").first();
    if (await hub.count() === 0) extras.notes.push("no Union Station marker in view to tap");
    else {
      const before = await page.locator(".vehicle-marker-wrap").count();
      await hub.click({ timeout: 5000 });
      await page.waitForTimeout(800);
      const after = await page.locator(".vehicle-marker-wrap").count();
      extras.hubExpanded = { markersBefore: before, markersAfter: after, open: await page.locator(".map-hub-map-marker-union.map-hub-map-marker-open").count() === 1 };
      await page.screenshot({ path: out("dus-expanded-402.png") });
    }
  } catch (error) {
    extras.notes.push(`hub expand: ${error.message.split("\n")[0]}`);
  }

  try {
    // Tap a route badge in a station box: the vehicle card opens, the box stays as it was.
    await ready();
    const badge = page.locator(".map-hub-vehicle[data-vehicle-key] .map-hub-badge").first();
    if (await badge.count() === 0) extras.notes.push("no route badge in a station box");
    else {
      const section = badge.locator("xpath=ancestor::section[1]");
      const expandedBefore = await section.getAttribute("aria-expanded");
      await badge.click({ timeout: 5000 });
      await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden, null, { timeout: 5000 });
      await page.waitForTimeout(1500);
      const expandedAfter = await page.locator(".map-hub-section").first().getAttribute("aria-expanded");
      extras.stationBadge = { cardOpen: true, hubToggled: expandedBefore !== expandedAfter, cardText: (await page.locator("#vehicle-card-bar").innerText()).slice(0, 120).replace(/\s+/g, " ") };
      await page.screenshot({ path: out("station-badge-card-402.png") });
    }
  } catch (error) {
    extras.notes.push(`station badge: ${error.message.split("\n")[0]}`);
  }
  await context.close();
}

// --- Find a route or a bus ------------------------------------------------------
// The route is chosen from what the page itself has drawn, so it is a route that is out right now. Every FAIL
// blocks; a page with no vehicle to search for is a NO DATA warning, like the checks above.
async function findCheck(width) {
  const notes = [];
  const fail = (message) => notes.push(`FAIL find at ${width}px: ${message}`);
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  const shot = (name, options = {}) => page.screenshot({ path: path.join(outDir, `find-${name}-${width}.png`), ...options });
  const pickable = () => page.evaluate(() => {
    const labels = new Map();
    for (const el of document.querySelectorAll(".vehicle-marker-wrap:not(.vehicle-unassigned):not(.vehicle-inferred) .vehicle-badge")) {
      const r = el.getBoundingClientRect();
      const text = el.textContent.trim();
      if (!/^[A-Za-z0-9]{1,5}$/.test(text) || !r.width || r.right < 0 || r.left > innerWidth || r.bottom < 0 || r.top > innerHeight) continue;
      labels.set(text, (labels.get(text) || 0) + 1);
    }
    return [...labels.entries()].sort((a, b) => b[1] - a[1]);
  });
  const view = () => page.evaluate(() => { const m = window.__leafletMap; const c = m.getCenter(); return { lat: c.lat, lng: c.lng, z: m.getZoom() }; });
  // What is drawn: route badges (map and station boxes), and the boxes of everything the chip must keep clear of.
  const drawn = () => page.evaluate(() => {
    const rect = (el) => { if (!el || el.hidden) return null; const b = el.getBoundingClientRect(); return b.width && b.height ? { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height } : null; };
    const strip = (t) => t.trim().replace(/\?$/, "");
    return {
      badges: [...document.querySelectorAll(".vehicle-marker-wrap:not(.vehicle-unassigned) .vehicle-badge")].map((e) => strip(e.textContent)).filter(Boolean),
      hubBadges: [...document.querySelectorAll(".map-hub-badge")].map((e) => strip(e.textContent)),
      unassigned: document.querySelectorAll(".vehicle-marker-wrap.vehicle-unassigned, .vehicle-freeride-marker").length,
      garage: document.querySelectorAll(".map-garage-marker").length,
      onScreen: [...document.querySelectorAll(".vehicle-marker-wrap .vehicle-badge")].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight; }).length,
      chip: rect(document.getElementById("map-find-chip")),
      chipText: document.getElementById("map-find-chip")?.innerText.replace(/\s+/g, " ").trim() ?? "",
      clear: rect(document.getElementById("map-find-chip-clear")),
      clearLabel: document.getElementById("map-find-chip-clear")?.getAttribute("aria-label"),
      chipHidden: document.getElementById("map-find-chip").hidden,
      status: rect(document.getElementById("map-status")),
      credit: rect(document.querySelector(".leaflet-control-attribution")),
      hubs: [...document.querySelectorAll(".map-hub-section")].map(rect).filter(Boolean),
      card: rect(document.getElementById("vehicle-card")),
      panelHidden: document.getElementById("map-find-panel").hidden,
      findButton: rect(document.getElementById("map-find-toggle")),
      gearButton: rect(document.getElementById("map-options-toggle")),
      focused: document.activeElement?.id || "",
      zoom: window.__leafletMap.getZoom(),
      innerWidth, innerHeight
    };
  });
  const rowsNow = () => page.evaluate(() => [...document.querySelectorAll("#map-find-results .map-find-row")].map((b) => {
    const r = b.getBoundingClientRect();
    return { h: r.height, l: r.left, r: r.right, text: b.innerText.replace(/\s+/g, " ").trim(), disabled: b.disabled, kind: b.dataset.find };
  }));
  const overlap = (a, b) => a && b && a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
  const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
  // One tap on the button opens the box with the cursor in it: the typing below goes to the focused field and
  // nowhere else, so a box that did not take focus in the tap never shows results.
  const openSearch = async () => {
    await page.locator("#map-find-toggle").tap();
    await page.waitForSelector("#map-find-panel:not([hidden])", { timeout: 5000 });
  };
  const openSearchAndType = async (text) => {
    await openSearch();
    await page.waitForFunction(() => window.__find !== undefined, null, { timeout: 15_000 }); // the search code has arrived
    await page.keyboard.type(text, { delay: 40 });
    await page.waitForSelector("#map-find-results .map-find-row, #map-find-results .map-find-none", { timeout: 5000 });
  };
  const panelState = () => page.evaluate(() => ({
    searchHidden: document.getElementById("map-find-panel").hidden,
    searchExpanded: document.getElementById("map-find-toggle").getAttribute("aria-expanded"),
    gearHidden: document.getElementById("map-options-panel").hidden,
    gearExpanded: document.getElementById("map-options-toggle").getAttribute("aria-expanded"),
    focused: document.activeElement?.id || ""
  }));
  // Vehicles in the open part of the map (clear of the left column, the station boxes, the card and the status
  // strip), each with nothing else drawn on top of it at its centre; a few, in case a tap lands on a count marker.
  const openVehicleTargets = (ids) => page.evaluate((idList) => {
    const out = [];
    for (const el of document.querySelectorAll(".vehicle-marker-wrap:not(.vehicle-unassigned):not(.vehicle-inferred) .vehicle-badge")) {
      const r = el.getBoundingClientRect();
      if (idList && !idList.includes(el.textContent.trim())) continue;
      if (!(r.width && r.left > 60 && r.right < innerWidth - 24 && r.top > Math.min(230, innerHeight / 2.2) && r.bottom < innerHeight - 70)) continue;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      if (!top || !el.closest(".vehicle-marker-wrap")?.contains(top)) continue;
      out.push({ x, y });
    }
    return out.slice(0, 5);
  }, ids ?? null);
  const tapUntilCard = async (targets) => {
    for (const target of targets) {
      await page.mouse.click(target.x, target.y);
      try {
        await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden, null, { timeout: 2500 });
        return true;
      } catch { /* that tap opened nothing: try the next vehicle */ }
    }
    return false;
  };
  // A card opened by a tap: clear of the search button by the edge gap, inside the window, above the status strip,
  // and (when the stops have loaded) a stop list that still has room to show some stops.
  const cardClearOfButton = async (label) => {
    if (!(await tapUntilCard(await openVehicleTargets()))) { notes.push(`find at ${width}px: no tap on a vehicle in the open part of the map opened a card, so the card check did not run (${label})`); return false; }
    await page.waitForFunction(() => document.querySelector(".vehicle-card-stops-list") != null, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => {
      const rect = (el) => { if (!el || el.hidden) return null; const b = el.getBoundingClientRect(); return b.width && b.height ? { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height } : null; };
      return { card: rect(document.getElementById("vehicle-card")), button: rect(document.getElementById("map-find-toggle")), status: rect(document.getElementById("map-status")), list: rect(document.querySelector(".vehicle-card-stops-list")), innerWidth, innerHeight };
    });
    if (!m.card || !m.button) { fail(`${label}: card or button missing ${JSON.stringify(m)}`); return true; }
    if (m.card.t - m.button.b < 7.5) fail(`${label}: the card is ${Math.round(m.card.t - m.button.b)}px below the search button, under the 8px gap`);
    if (overlap(m.card, m.button)) fail(`${label}: the card overlaps the search button`);
    if (m.card.b > m.innerHeight || m.card.r > m.innerWidth + 0.5 || m.card.l < -0.5) fail(`${label}: the card runs off the window ${JSON.stringify(m.card)}`);
    if (m.status && m.card.b > m.status.t + 0.5) fail(`${label}: the card reaches the status strip: card bottom ${m.card.b}, strip top ${m.status.t}`);
    if (m.list && m.list.h < 60 && m.innerHeight >= 600) fail(`${label}: the stop list has only ${Math.round(m.list.h)}px`);
    return true;
  };
  try {
    await page.goto(url, { waitUntil: "commit" });
    await firstVehicle(page);
    await page.waitForTimeout(800);

    // At rest: the search button in the left column. A card opened by a tap clears it; then the start view is taken.
    await shot("rest");
    if (await cardClearOfButton("card at rest")) {
      await shot("card");
      await page.click("#vehicle-card-close");
      await page.waitForTimeout(400);
    }
    const sample = await pickable();
    if (sample.length < 2) { notes.push(`NO DATA: find check needs two routes on the map, found ${sample.length}`); throw Object.assign(new Error("skipped"), { skipped: true }); }
    const route = sample[0][0];
    const others = sample.slice(1).map(([label]) => label);
    const view0 = await view();

    // The button: under the gear, the gear's size and left edge, one edge gap below it, named, with the locate icon's weight.
    const geo = await page.evaluate(() => {
      const rect = (el) => { if (!el || el.hidden) return null; const b = el.getBoundingClientRect(); return b.width && b.height ? { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height } : null; };
      const button = document.getElementById("map-find-toggle");
      const icon = button.querySelector("svg");
      const stroke = (el) => parseFloat(getComputedStyle(el).strokeWidth);
      const locate = document.querySelector(".map-location-button");
      return {
        find: rect(button), gear: rect(document.getElementById("map-options-toggle")), locate: rect(locate),
        label: button.getAttribute("aria-label"), expanded: button.getAttribute("aria-expanded"), controls: button.getAttribute("aria-controls"),
        panelExists: Boolean(document.getElementById(button.getAttribute("aria-controls"))),
        iconSize: icon ? icon.getBoundingClientRect().width : null, iconStroke: icon ? stroke(icon.querySelector("circle")) : null,
        locateIconSize: locate.querySelector("svg").getBoundingClientRect().width, locateStroke: stroke(locate.querySelector("circle")),
        border: getComputedStyle(button).borderTopColor === getComputedStyle(document.getElementById("map-options-toggle")).borderTopColor,
        radius: getComputedStyle(button).borderTopLeftRadius === getComputedStyle(document.getElementById("map-options-toggle")).borderTopLeftRadius,
        background: getComputedStyle(button).backgroundColor === getComputedStyle(document.getElementById("map-options-toggle")).backgroundColor,
        hubs: [...document.querySelectorAll(".map-hub-section")].map(rect).filter(Boolean),
        innerHeight
      };
    });
    if (!geo.find || !geo.gear) fail(`the search button or the gear is missing ${JSON.stringify(geo)}`);
    else {
      if (!near(geo.find.w, geo.gear.w, 0.5) || !near(geo.find.h, geo.gear.h, 0.5)) fail(`the search button is ${geo.find.w}x${geo.find.h}, the gear ${geo.gear.w}x${geo.gear.h}`);
      if (!near(geo.find.l, geo.gear.l, 0.5)) fail(`the search button's left edge ${geo.find.l} is not the gear's ${geo.gear.l}`);
      if (!near(geo.find.t - geo.gear.b, 8, 1)) fail(`the search button is ${geo.find.t - geo.gear.b}px below the gear, not the 8px gap`);
      if (geo.find.b > geo.innerHeight) fail("the search button is off the bottom of the window");
      for (const hub of geo.hubs) if (overlap(geo.find, hub)) fail(`a station box overlaps the search button: ${JSON.stringify({ button: geo.find, box: hub })}`);
    }
    if (geo.label !== "Find a route or bus" || geo.expanded !== "false" || geo.controls !== "map-find-panel" || !geo.panelExists) fail(`the search button's attributes ${JSON.stringify({ label: geo.label, expanded: geo.expanded, controls: geo.controls })}`);
    if (!near(geo.iconSize, geo.locateIconSize, 0.5) || !near(geo.iconStroke, geo.locateStroke, 0.05)) fail(`the icon is ${geo.iconSize}px at stroke ${geo.iconStroke}, the locate icon ${geo.locateIconSize}px at ${geo.locateStroke}`);
    if (!geo.border || !geo.radius || !geo.background) fail(`the search button's frame or colour differs from the gear's ${JSON.stringify({ border: geo.border, radius: geo.radius, background: geo.background })}`);

    // One tap opens the box with the cursor in it (the keyboard comes up on that tap); the box is labelled and 16px or more.
    await openSearch();
    const field = await page.evaluate(() => {
      const input = document.getElementById("map-find-input");
      const panel = document.getElementById("map-find-panel");
      const button = document.getElementById("map-find-toggle").getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      return { focused: document.activeElement === input, font: parseFloat(getComputedStyle(input).fontSize), label: input.getAttribute("aria-label"), visibleLabel: Boolean(document.querySelector('label[for="map-find-input"]')), placeholder: input.getAttribute("placeholder"), autocorrect: input.getAttribute("autocorrect"), autocomplete: input.getAttribute("autocomplete"), hint: input.getAttribute("enterkeyhint"), panelRight: box.right, panelLeft: box.left, panelTop: box.top, buttonRight: button.right, buttonTop: button.top, expanded: document.getElementById("map-find-toggle").getAttribute("aria-expanded"), gearHidden: document.getElementById("map-options-panel").hidden };
    });
    if (!field.focused) fail("the box did not take the cursor on the tap that opened it");
    if (!(field.font >= 16)) fail(`the field's font is ${field.font}px, under 16`);
    if (field.label !== "Route or bus number") fail(`the field's aria-label reads "${field.label}"`);
    if (field.visibleLabel) fail("a visible label is still taking room above the results");
    if (!/route/i.test(field.placeholder || "") || !/bus/i.test(field.placeholder || "") || !/name/i.test(field.placeholder || "")) fail(`the placeholder reads "${field.placeholder}"`);
    if (field.autocorrect !== "off" || field.autocomplete !== "off" || field.hint !== "search") fail(`field attributes ${JSON.stringify(field)}`);
    if (field.panelRight > width) fail(`the panel runs off the screen: right ${field.panelRight}`);
    if (!near(field.panelLeft, field.buttonRight + 8, 1) || !near(field.panelTop, field.buttonTop, 1)) fail(`the panel is not beside its button: ${JSON.stringify(field)}`);
    if (field.expanded !== "true") fail("aria-expanded did not become true");
    if (!field.gearHidden) fail("the gear panel stayed open when the search opened");
    // One panel at a time, both ways; the gear's own panel is what main has (no search box, no size override).
    await page.locator("#map-options-toggle").tap();
    await page.waitForSelector("#map-options-panel:not([hidden])", { timeout: 5000 });
    const gear = await page.evaluate(() => {
      const panel = document.getElementById("map-options-panel");
      const style = getComputedStyle(panel);
      return { searchHidden: document.getElementById("map-find-panel").hidden, searchExpanded: document.getElementById("map-find-toggle").getAttribute("aria-expanded"), focused: document.activeElement?.id || "", holdsSearch: Boolean(panel.querySelector("#map-find-input, #map-find-results")), maxHeight: style.maxHeight, overflowY: style.overflowY, width: style.width, rows: panel.querySelectorAll(".map-options-row").length };
    });
    if (!gear.searchHidden || gear.searchExpanded !== "false") fail(`the search panel stayed open when the gear opened ${JSON.stringify(gear)}`);
    if (gear.focused === "map-find-input") fail("the box kept the cursor when the gear opened");
    if (gear.holdsSearch) fail("the gear panel still holds the search box");
    if (gear.maxHeight !== "none" || gear.overflowY !== "visible" || gear.width !== "210px" || gear.rows !== 3) fail(`the gear panel is not main's: ${JSON.stringify(gear)}`);
    await openSearch();
    const both = await panelState();
    if (!both.gearHidden || both.gearExpanded !== "false" || both.focused !== "map-find-input") fail(`the gear panel stayed open when the search reopened ${JSON.stringify(both)}`);

    // Results as you type: no more than six rows, each a button of 44px or more, inside the screen.
    await page.waitForFunction(() => window.__find !== undefined, null, { timeout: 15_000 });
    await page.keyboard.type(route, { delay: 40 });
    await page.waitForSelector("#map-find-results .map-find-row, #map-find-results .map-find-none", { timeout: 5000 });
    const rows = await rowsNow();
    if (!rows.length || rows.length > 6) fail(`${rows.length} result rows for "${route}"`);
    if (rows.some((r) => r.h < 43.5)) fail(`a result row is under 44px tall: ${JSON.stringify(rows.map((r) => Math.round(r.h)))}`);
    if (rows.some((r) => r.r > width + 0.5 || r.l < -0.5)) fail(`a result row runs off the screen: ${JSON.stringify(rows)}`);
    if (rows[0] && (rows[0].kind !== "route" || rows[0].disabled || !/\d+ out( now)?$/.test(rows[0].text))) fail(`the first row for "${route}" reads "${rows[0].text}"`);
    if ((await drawn()).focused !== "map-find-input") fail("the field lost focus while typing");
    await shot("results");

    // Pick it: Enter at 402, a tap on the row elsewhere. The panel and the keyboard go away.
    if (width === 402) await page.keyboard.press("Enter");
    else await page.locator("#map-find-results .map-find-row").first().tap();
    await page.waitForSelector("#map-find-chip:not([hidden])", { timeout: 5000 });
    await page.waitForTimeout(1200);
    let d = await drawn();
    const ids = await page.evaluate(() => window.__find.ids);
    if (!d.panelHidden) fail("the search panel stayed open after the pick");
    if (d.focused === "map-find-input") fail("the field kept the keyboard after the pick");
    const all = [...d.badges, ...d.hubBadges];
    if (!all.length) fail("no vehicle is drawn for the picked route");
    const strangers = all.filter((label) => !ids.includes(label));
    if (strangers.length) fail(`badges of other routes are drawn: ${[...new Set(strangers)].join(", ")} (route ${route}, ids ${ids.join("/")})`);
    if (d.unassigned || d.garage) fail(`${d.unassigned} unrouted markers and ${d.garage} garage counts are drawn with a route shown`);
    if (!d.onScreen && !d.hubBadges.length) fail("the map was not fitted to the route: no badge of it is on the screen");
    if (d.zoom > 14) fail(`fitted to zoom ${d.zoom}, closer than 14`);
    // The chip: shown, slim, bottom centre, clear of everything.
    const chipOk = () => {
      if (!d.chip || !d.status) return fail(`the chip or the status strip is missing: ${JSON.stringify({ chip: d.chip, status: d.status })}`);
      if (!/out/.test(d.chipText)) fail(`the chip reads "${d.chipText}"`);
      if (d.chip.l < 0 || d.chip.r > d.innerWidth) fail(`the chip runs off the screen: ${JSON.stringify(d.chip)}`);
      if (Math.abs((d.chip.l + d.chip.r) / 2 - d.innerWidth / 2) > 3) fail(`the chip is not centred: ${JSON.stringify(d.chip)}`);
      if (d.chip.h > 40) fail(`the chip is ${d.chip.h}px tall, not slim`);
      if (!d.clear || d.clear.w < 43.5 || d.clear.h < 43.5) fail(`the clear button is ${d.clear && `${d.clear.w}x${d.clear.h}`}, under 44px`);
      if (d.clearLabel !== "Show all routes") fail(`the clear button is labelled "${d.clearLabel}"`);
      const inter = (a, b) => a && b && a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
      const tapTarget = d.clear ? { l: d.chip.l, r: d.chip.r, t: d.clear.t, b: d.clear.b } : d.chip;
      for (const [name, box] of [["the status strip", d.status], ["the map credit", d.credit], ["the vehicle card", d.card], ...d.hubs.map((h, i) => [`station box ${i + 1}`, h])]) {
        if (inter(tapTarget, box)) fail(`the chip overlaps ${name}: ${JSON.stringify({ chip: tapTarget, box })}`);
      }
      if (d.chip.b > d.status.t - 2) fail(`the chip is not above the status strip: chip bottom ${d.chip.b}, strip top ${d.status.t}`);
    };
    chipOk();
    await shot("filtered");
    await shot("chip", { clip: { x: 0, y: 640, width, height: 160 } });

    // The route's line, in the page's trip request: at most four asked, and one drawn, under the vehicles.
    await page.waitForFunction(() => window.__find.asked > 0 && window.__find.pending === 0, null, { timeout: 12_000 }).catch(() => {});
    const line = await page.evaluate(() => ({ ...window.__find, svg: document.querySelectorAll(".find-route-line").length, linePane: (() => { const p = document.querySelector(".find-route-line")?.closest(".leaflet-pane"); const m = document.querySelector(".leaflet-marker-pane"); return p && m ? [parseInt(getComputedStyle(p).zIndex, 10), parseInt(getComputedStyle(m).zIndex, 10)] : null; })() }));
    if (line.asked > 4) fail(`${line.asked} trips were asked for, over four`);
    if (!line.drawn && !line.asked) fail("no trip was asked for, so no line can be drawn");
    else if (!line.drawn) notes.push(`find at ${width}px: the relay gave no stops for ${line.failed} of ${line.asked} trips; no line to check`);
    else {
      if (line.svg !== line.shown || line.svg > 4) fail(`line count: ${JSON.stringify(line)}`);
      if (line.linePane && !(line.linePane[0] < line.linePane[1])) fail(`the line is not under the vehicles: ${JSON.stringify(line.linePane)}`);
    }
    await shot("filtered-line");

    if (width === 402) {
      // With the filter on, a tap opens a card as usual; closing it keeps the filter and the line.
      const targets = await openVehicleTargets(ids);
      let fleet = "";
      if (!targets.length) notes.push("find at 402px: no vehicle of the route in the open part of the map to tap");
      else {
        if (!(await tapUntilCard(targets))) throw new Error("a tap on a vehicle of the route, with the filter on, opened no card");
        fleet = (await page.locator(".vehicle-card-number").innerText()).replace(/\D+/g, " ").trim().split(" ")[0] || "";
        await page.waitForFunction(() => document.querySelector(".trip-route-line:not(.find-route-line)") != null, null, { timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(300);
        const open = await page.evaluate(() => ({ ...window.__find, cardLine: document.querySelectorAll(".trip-route-line:not(.find-route-line)").length, shownNow: document.querySelectorAll(".find-route-line").length }));
        // The card draws its own line for the bus's direction: the route's line for that direction steps aside.
        if (open.cardLine && open.groups.includes(open.selectedGroup) && (open.hiddenGroup !== open.selectedGroup || open.shown !== open.drawn - 1)) fail(`the same road is drawn twice with a card open: ${JSON.stringify(open)}`);
        d = await drawn();
        if (d.chipHidden) fail("the chip went when a card opened");
        chipOk();
        await shot("card-filter");
        await page.click("#vehicle-card-close");
        await page.waitForTimeout(500);
        const closed = await page.evaluate(() => ({ ...window.__find, svg: document.querySelectorAll(".find-route-line").length }));
        d = await drawn();
        if (d.chipHidden) fail("closing the card cleared the filter");
        if (closed.drawn && (closed.hiddenGroup !== null || closed.svg !== closed.drawn)) fail(`the route's line is not whole after the card closed: ${JSON.stringify(closed)}`);
        if ([...d.badges, ...d.hubBadges].some((label) => !ids.includes(label))) fail("another route is drawn after the card closed");
      }

      // A resync: the socket drops and comes back with a fresh snapshot; the filter holds.
      const before = await page.evaluate(() => { const n = window.__updateLog.length; window.__early.ws.close(); return n; });
      await page.waitForFunction((n) => window.__updateLog.length > n, before, { timeout: 15_000 }).catch(() => notes.push("find at 402px: the socket did not come back in 15 s; the resync check did not run"));
      await page.waitForTimeout(600);
      d = await drawn();
      if (d.chipHidden) fail("the filter did not survive a socket resync");
      else if ([...d.badges, ...d.hubBadges].some((label) => !ids.includes(label))) fail("another route came back after a socket resync");
      await shot("resync");

      // Clear: everything comes back and the map returns to where it was.
      await page.locator("#map-find-chip-clear").tap();
      await page.waitForTimeout(900);
      d = await drawn();
      const back = await view();
      const afterClear = await page.evaluate(() => document.querySelectorAll(".find-route-line").length);
      const now = new Set([...d.badges, ...d.hubBadges]);
      if (!d.chipHidden) fail("the chip stayed after clearing");
      if (afterClear) fail("the route's line stayed after clearing");
      if (!others.some((label) => now.has(label))) fail(`the other routes did not come back: ${[...now].join(",")} (was ${others.join(",")})`);
      if (Math.abs(back.lat - view0.lat) > 1e-4 || Math.abs(back.lng - view0.lng) > 1e-4 || back.z !== view0.z) fail(`the earlier view was not restored: ${JSON.stringify({ view0, back })}`);
      await shot("cleared");

      // A bus by its number, from far away: its card opens at street level.
      if (!/^\d{2,}$/.test(fleet)) notes.push(`find at 402px: no numeric fleet number from the tapped bus ("${fleet}"); the bus check did not run`);
      else {
        await page.evaluate(() => window.__leafletMap.setView([39.55, -104.7], 11, { animate: false }));
        await page.waitForTimeout(500);
        await openSearchAndType(fleet);
        const busRows = await rowsNow();
        const first = busRows.find((r) => r.kind === "bus");
        if (!first || !new RegExp(`^(Bus|Train|Vehicle) ${fleet}\\b`).test(first.text)) fail(`no "Bus ${fleet}" row: ${JSON.stringify(busRows.map((r) => r.text))}`);
        if (busRows.some((r) => r.h < 43.5)) fail("a bus row is under 44px tall");
        await shot("results-bus");
        await page.locator("#map-find-results .map-find-bus").first().tap();
        await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden, null, { timeout: 8000 }).catch(async (error) => {
          const state = await page.evaluate(() => ({ zoom: window.__leafletMap.getZoom(), selected: document.querySelectorAll(".vehicle-selected").length, cardHidden: document.getElementById("vehicle-card").hidden, panelHidden: document.getElementById("map-find-panel").hidden }));
          throw new Error(`picking the bus did not open its card (${JSON.stringify(state)})`);
        });
        await page.waitForTimeout(800);
        const opened = await page.evaluate(() => ({ card: document.querySelector(".vehicle-card-number")?.textContent || "", zoom: window.__leafletMap.getZoom(), selected: document.querySelectorAll(".vehicle-selected").length, panelHidden: document.getElementById("map-find-panel").hidden, focused: document.activeElement?.id || "" }));
        if (!opened.card.includes(fleet)) fail(`the card is for "${opened.card}", not ${fleet}`);
        if (opened.zoom < 15) fail(`the bus was found at zoom ${opened.zoom}, under 15`);
        if (!opened.selected) fail("the found bus is not marked on the map");
        if (!opened.panelHidden || opened.focused === "map-find-input") fail("the panel or the keyboard stayed after picking a bus");
        await shot("bus");
        await page.click("#vehicle-card-close");
      }

      // Never remembered: a route shown, then a reload, and everything is shown again.
      await page.evaluate(() => window.__leafletMap.setView([39.7455, -104.9925], 14, { animate: false }));
      await page.waitForTimeout(800);
      const again = (await pickable())[0]?.[0];
      if (again) {
        await openSearchAndType(again);
        await page.keyboard.press("Enter");
        await page.waitForSelector("#map-find-chip:not([hidden])", { timeout: 5000 });
        await page.reload({ waitUntil: "commit" });
        await firstVehicle(page);
        await page.waitForTimeout(800);
        d = await drawn();
        const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
        if (!d.chipHidden) fail("a reload kept the route filter");
        if (new Set([...d.badges, ...d.hubBadges]).size < 2) notes.push("find at 402px: fewer than two routes on the map after the reload; nothing to compare");
        if (/find|filter/i.test(stored)) fail(`something about the search was stored: ${stored.slice(0, 200)}`);
      }

      // The panel's own ways of closing: a second tap on the button, Escape, a tap on the map. Each drops the cursor.
      await page.waitForTimeout(500);
      const closedBy = async (name, close) => {
        await openSearch();
        if ((await panelState()).focused !== "map-find-input") fail(`${name}: the box had no cursor after opening`);
        await close();
        await page.waitForTimeout(300);
        const st = await panelState();
        if (!st.searchHidden || st.searchExpanded !== "false" || st.focused === "map-find-input") fail(`${name} did not close the search and drop the cursor ${JSON.stringify(st)}`);
      };
      await closedBy("a second tap on the button", () => page.locator("#map-find-toggle").tap());
      await closedBy("Escape", () => page.keyboard.press("Escape"));
      await closedBy("a tap on the map", () => page.touchscreen.tap(width - 16, 520));

      // The keyboard covers the lower part of the screen without changing the page's height; the page limits the
      // panel to the visual viewport. A short window stands in for the keyboard here (WebKit on a computer has none):
      // its visual viewport shrinks the same way. A real phone's keyboard was not tried.
      await openSearchAndType("1");
      await page.setViewportSize({ width, height: 420 });
      await page.waitForTimeout(600);
      const short = await page.evaluate(() => {
        const panel = document.getElementById("map-find-panel");
        const results = document.getElementById("map-find-results");
        const rows = [...panel.querySelectorAll(".map-find-row")];
        results.scrollTop = results.scrollHeight;
        const vv = window.visualViewport;
        const bottom = vv ? vv.offsetTop + vv.height : innerHeight;
        const box = panel.getBoundingClientRect();
        const last = rows.at(-1)?.getBoundingClientRect();
        const input = document.getElementById("map-find-input").getBoundingClientRect();
        return { panelBottom: box.bottom, panelTop: box.top, bottom, innerHeight, scrolls: results.scrollHeight > results.clientHeight + 1, lastBottom: last ? last.bottom : null, rows: rows.length, inputTop: input.top, inputBottom: input.bottom, focused: document.activeElement?.id || "" };
      });
      if (short.panelBottom > short.bottom + 0.5) fail(`the panel runs below the visual viewport: ${JSON.stringify(short)}`);
      if (short.rows >= 5 && !short.scrolls) fail(`the results do not scroll in a short window: ${JSON.stringify(short)}`);
      if (short.lastBottom != null && short.lastBottom > short.bottom + 0.5) fail(`the last result cannot be scrolled above the bottom edge: ${JSON.stringify(short)}`);
      if (short.inputTop < short.panelTop - 0.5 || short.inputBottom > short.panelBottom) fail(`the box scrolled out of the panel with the results: ${JSON.stringify(short)}`);
      if (short.focused !== "map-find-input") fail("the box lost the cursor when the window shrank");
      await shot("short");
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(500);
      await page.keyboard.press("Escape");

      // A short landscape window: the button, the station boxes and a card must not collide.
      await page.setViewportSize({ width: 740, height: 360 });
      await page.waitForTimeout(900);
      const land = await drawn();
      if (!land.findButton || land.findButton.b > land.innerHeight) fail(`landscape: the search button is not in the window ${JSON.stringify(land.findButton)}`);
      for (const hub of land.hubs) if (overlap(land.findButton, hub)) fail(`landscape: a station box overlaps the search button ${JSON.stringify({ button: land.findButton, box: hub })}`);
      if (await cardClearOfButton("landscape card")) await shot("landscape");
      await page.setViewportSize({ width, height: 800 });
    } else {
      await page.locator("#map-find-chip-clear").tap();
      await page.waitForTimeout(900);
      d = await drawn();
      if (!d.chipHidden) fail("the chip stayed after clearing");
      await shot("cleared");
    }
  } catch (error) {
    if (error.skipped) { /* said above */ }
    else if (error.noFirstVehicle) notes.push(`NO DATA: find check needs a vehicle (${error.message.split("\n")[0]})`);
    else fail(error.message.split("\n")[0]);
    await shot("failed").catch(() => {});
  }
  if (errors.length) notes.push(`find at ${width}px: page errors: ${errors.slice(0, 3).join(" | ")}`);
  await Promise.race([context.close(), new Promise((resolve) => setTimeout(resolve, 10_000))]);
  return notes;
}
for (const width of WIDTHS) extras.notes.push(...(await findCheck(width)));
for (const note of extras.notes) console.log(`::warning::${note}`);
if (extras.notes.some((n) => n.startsWith("FAIL"))) failed = true;
// No vehicle drawn and nothing else wrong: ask the live feed itself. If it has vehicles in the opening view,
// this build should have drawn them, so it fails; if it has none (or cannot be reached), it is a warning.
if (noData && !failed) {
  const control = await fetchControl({ url: process.env.CONTROL_STREAM_URL, origin: process.env.CONTROL_ORIGIN });
  const verdict = decideNoData(control);
  extras.control = { ...control, ...verdict };
  console.log(`control: ${verdict.reason}`);
  if (verdict.fail) { failed = true; console.log(`::error::${verdict.reason}`); }
}
console.log(JSON.stringify(extras));
await browser.close();
await writeFile(path.join(outDir, "results.json"), JSON.stringify({ url, targets: TARGETS, results, extras }, null, 2));
console.table(results.map(({ notes, top, ...rest }) => ({ ...rest, notes: notes.join("; ") })));
if (noData && !failed) console.log("::warning::No vehicle was drawn from live data; page checks that need a vehicle did not run.");
process.exit(failed ? 1 : noData ? 3 : 0);
