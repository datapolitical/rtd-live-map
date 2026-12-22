// Opens the deployed page in WebKit at phone widths and measures two things:
//   first vehicle  ms from navigation start until a vehicle badge was drawn (target 1500)
//   tap to stops   ms from tapping a vehicle until its upcoming stops were drawn (target 1000)
// At 402 wide it also takes close-ups for a human to look at: vehicle markers (markers-*),
// a hub expanded after tapping its map marker (dus-expanded) and the card opened from a
// badge in a station box (station-badge-card).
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
