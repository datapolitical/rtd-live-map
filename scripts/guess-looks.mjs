// Feeds the deployed page scripted relay messages in WebKit at 402 px and checks how vehicles the relay is
// GUESSING about look: every vehicle RTD sent no route for, and only those, wears an orange ring outside its
// normal marker; a guessed FreeRide is the FreeRide circle once the relay names its end and the plain unassigned
// marker until then. Draws the cases side by side on a light and on a dark map (the tiles are replaced by flat
// drawings, so the same road colours sit behind every run), on the map and in the hub's listing, and saves
// screenshots for a human to look at. Each scenario asserts and the script exits non-zero when one fails.
// Usage: PREVIEW_URL=https://... node scripts/guess-looks.mjs [outDir]
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";
import { openBoxes } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) {
  console.log("No PREVIEW_URL: nothing to check.");
  process.exit(0);
}
const outDir = process.argv[2] || "webkit-results";
await mkdir(outDir, { recursive: true });

const WIDTH = 402;
const RING = "rgb(255, 138, 31)"; // --guess-ring in app.css
const P = { lat: 39.62, lng: -104.98 }; // away from every station hub
const nowS = () => Math.floor(Date.now() / 1000);

// A relay row (the 23 columns of an `?all=1` socket). `guess` is the route the relay guesses for a bus RTD gave
// no route; `known` is a trip another feed names (the route is then RTD's own, so it is not a guess).
const row = ({ id, route = "", trip = "", lat, lng, uncertain = false, guess = null, headsign = "", target = null, directionName = "Unknown", known = false }) => [
  id, route || null, trip || null, null, lng, lat, 90, nowS() - 5, 1, "stop", null, 4, headsign, directionName,
  guess ? guess.route : null, guess ? guess.headsign : null, guess ? { source: "gtfs-block", confidence: "medium", tripId: `g${id}`, startsInMin: -5, previousRouteId: "15" } : null,
  trip ? 1 : 0, false, null, target, null, uncertain ? 1 : 0
];
const snap = (seq, rows) => ({ v: 2, kind: "snapshot", seq, at: Date.now(), vehicles: { at: nowS() - 2, list: rows, uncertain: [] } });
const tripReply = (tripId) => ({ type: "trip", tripId, at: Date.now(), stops: [{ stopId: "s1", stopName: `Stop for ${tripId}`, stopSequence: 1, status: null, predictedArrival: Date.now() + 300_000, predictedDeparture: null, scheduledArrival: Date.now() + 300_000, scheduledDeparture: null, lat: P.lat + 0.001, lng: P.lng + 0.001 }] });

// The cases, in the order they are drawn (four to a line). `guessed` says which of them the relay is guessing about.
const FREE_UNION = "Free MallRide Union Station";
const FREE_CIVIC = "Free MallRide Civic Center";
const CASES = [
  { id: "1101", name: "FREE to Union", route: "FREE", trip: "t1101", headsign: FREE_UNION, target: "union", directionName: "Westbound" },
  { id: "1102", name: "FREE to Civic", route: "FREE", trip: "t1102", headsign: FREE_CIVIC, target: "civic", directionName: "Eastbound" },
  { id: "1103", name: "guess to Union", guess: { route: "FREE", headsign: FREE_UNION }, target: "union" },
  { id: "1104", name: "guess to Civic", guess: { route: "FREE", headsign: FREE_CIVIC }, target: "civic" },
  { id: "1105", name: "guess, no end", guess: { route: "FREE", headsign: FREE_UNION } },
  { id: "1106", name: "bus 15", route: "15", trip: "t1106", headsign: "Union Station", directionName: "Westbound" },
  { id: "1107", name: "guess 15", guess: { route: "15", headsign: "Union Station" } },
  { id: "1108", name: "guess C (orange)", guess: { route: "C", headsign: "Union Station" } },
  { id: "1109", name: "line C", route: "C", trip: "t1109", headsign: "Union Station", directionName: "Westbound" },
  { id: "1110", name: "guess E (rail)", guess: { route: "E", headsign: "Union Station" } },
  { id: "1111", name: "line E", route: "E", trip: "t1111", headsign: "Union Station", directionName: "Westbound" },
  { id: "1112", name: "known trip E", route: "E", trip: "t1112", headsign: "Union Station", known: true }
].map((c) => ({ ...c, guessed: Boolean(c.guess) }));
const keyOf = (c) => (c.trip ? `trip:${c.trip}` : `veh:${c.id}`);

// Flat stand-ins for OpenStreetMap's tiles: a land colour, a white minor grid, a yellow main road and a pink-orange
// trunk road, which is what the ring has to stay readable against on the light map. The dark map is the same roads dimmed.
const TILE = {
  light: { land: "#f2efe9", minor: "#ffffff", minorEdge: "#cfcac0", main: "#f7e08a", mainEdge: "#d6b84a", trunk: "#f9b29c", trunkEdge: "#d9876c" },
  dark: { land: "#1c1f26", minor: "#3b4049", minorEdge: "#2a2e36", main: "#6a5a2a", mainEdge: "#4a3f1d", trunk: "#7a4a3c", trunkEdge: "#55342a" }
};
const tileSvg = (mode) => {
  const c = TILE[mode];
  const line = (x1, y1, x2, y2, edge, fill, w) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${edge}" stroke-width="${w + 2}"/><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${fill}" stroke-width="${w}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="${c.land}"/>${
    line(0, 64, 256, 64, c.minorEdge, c.minor, 6)}${line(0, 192, 256, 192, c.minorEdge, c.minor, 6)}${line(96, 0, 96, 256, c.minorEdge, c.minor, 6)}${line(224, 0, 224, 256, c.minorEdge, c.minor, 6)}${
    line(0, 128, 256, 128, c.mainEdge, c.main, 10)}${line(0, 0, 256, 256, c.trunkEdge, c.trunk, 12)}</svg>`;
};

const browser = await webkit.launch();
let failed = false;

// Every marker the page draws, with the vehicle it stands for and whether the orange ring is there.
const readMarkers = () => {
  const ORANGE = "rgb(255, 138, 31)";
  const out = [];
  window.__leafletMap.eachLayer((layer) => {
    const vehicle = layer._vehicle;
    const el = layer.getElement?.();
    const wrap = el?.querySelector(".vehicle-marker-wrap");
    if (!vehicle || !wrap) return;
    const shell = wrap.querySelector(".vehicle-badge-shell");
    const circle = wrap.querySelector(".vehicle-freeride-bearing");
    const holder = shell || circle;
    const pseudo = holder ? getComputedStyle(holder, shell ? "::before" : "::after") : null;
    const ringed = Boolean(pseudo && pseudo.content !== "none" && pseudo.borderTopColor === ORANGE && parseFloat(pseudo.borderTopWidth) >= 2);
    const body = wrap.querySelector(".vehicle-badge, .vehicle-freeride-marker");
    const rect = body.getBoundingClientRect();
    const badge = wrap.querySelector(".vehicle-badge");
    const latlng = layer.getLatLng();
    out.push({
      id: vehicle.id, guessed: !vehicle.routeId && Boolean(vehicle.inferredRouteId), ringed, className: wrap.className,
      circle: Boolean(wrap.querySelector(".vehicle-freeride-marker")), circleClass: wrap.querySelector(".vehicle-freeride-marker")?.className ?? "",
      label: badge ? badge.textContent : null, width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10,
      borderStyle: badge ? getComputedStyle(badge).borderTopStyle : null, ringTop: pseudo ? pseudo.top : null, ringOpacity: pseudo ? pseudo.opacity : null,
      lat: latlng.lat, lng: latlng.lng, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2
    });
  });
  return out;
};

const readHub = () => [...document.querySelectorAll(".map-hub-vehicle[data-vehicle-key]")].map((el) => {
  const mark = el.firstElementChild;
  return { key: el.dataset.vehicleKey, aria: el.getAttribute("aria-label"), ringed: mark.classList.contains("map-hub-guessed") && getComputedStyle(mark).boxShadow.includes("rgb(255, 138, 31)"), className: mark.className, text: mark.textContent };
});

async function scenario(name, mode, body) {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 800 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, serviceWorkers: "block" });
  const page = await context.newPage();
  const problems = [];
  const consoleErrors = [];
  const conns = [];
  page.on("pageerror", (e) => problems.push(`page error: ${String(e.message || e)}`));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  await page.route(/tile\.openstreetmap\.org/, (route) => route.fulfill({ status: 200, contentType: "image/svg+xml", body: tileSvg(mode) }));
  await page.routeWebSocket(/\/live\/stream/, (ws) => {
    conns.push(ws);
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "trip") ws.send(JSON.stringify(tripReply(m.tripId)));
    });
  });
  const ctx = {
    page, mode,
    push: (m) => conns.at(-1).send(JSON.stringify(m)),
    check(ok, message) { if (!ok) problems.push(message); },
    until: (fn, arg, timeout = 15_000) => page.waitForFunction(fn, arg, { timeout }),
    out: (step) => path.join(outDir, `guess-${name}-${step}-${mode}-${WIDTH}.png`),
    markers: () => page.evaluate(readMarkers),
    hub: () => page.evaluate(readHub),
    // Under each marker, a small label naming the case (test-only DOM, not part of the page).
    async label(names) {
      await page.evaluate(([marks, byId, dark]) => {
        document.querySelectorAll(".guess-label").forEach((n) => n.remove());
        for (const m of marks) {
          if (byId[m.id] === "") continue;
          const el = document.createElement("div");
          el.className = "guess-label";
          el.textContent = byId[m.id] ?? m.id;
          el.style.cssText = `position:fixed;z-index:99999;left:${m.x}px;top:${m.y + 20}px;transform:translateX(-50%);font:700 9px/1.1 sans-serif;white-space:nowrap;padding:1px 3px;border-radius:3px;pointer-events:none;background:${dark ? "rgba(255,255,255,.85)" : "rgba(0,0,0,.75)"};color:${dark ? "#000" : "#fff"}`;
          document.body.appendChild(el);
        }
      }, [await ctx.markers(), names, mode === "dark"]);
    }
  };
  try {
    await page.goto(url, { waitUntil: "commit" });
    await ctx.until(() => window.__leafletMap && document.getElementById("map-status-text"), null, 30_000);
    await body(ctx);
  } catch (error) {
    problems.push(`stopped: ${error.message.split("\n")[0]}`);
    await page.screenshot({ path: path.join(outDir, `guess-${name}-failed-${mode}-${WIDTH}.png`) }).catch(() => {});
  }
  if (consoleErrors.length) console.log(`console errors in ${name} ${mode}: ${consoleErrors.slice(0, 3).join(" | ")}`);
  console.log(`${problems.length ? "FAIL" : "PASS"} ${name} ${mode}${problems.length ? `: ${problems.join("; ")}` : ""}`);
  if (problems.length) failed = true;
  await context.close();
}

// The bar says it is a guess in words, and its badge has the map's ring.
async function likelyCard(c, route) {
  const bar = await c.page.evaluate(() => { const b = document.querySelector("#vehicle-card-bar .vehicle-card-badge"); return { text: document.getElementById("vehicle-card-bar").textContent, badge: b?.textContent, ringed: b ? getComputedStyle(b).boxShadow.includes("rgb(255, 138, 31)") : false }; });
  c.check(/Likely (to|Route)/.test(bar.text) && bar.badge === route && bar.ringed, `the bar does not mark a guessed ${route}: ${JSON.stringify(bar)}`);
}

// Four to a line in the map's view: the container points the cases are drawn at.
const gridPoints = (count) => Array.from({ length: count }, (_, i) => ({ x: 52 + (i % 4) * 100, y: 210 + Math.floor(i / 4) * 100 }));

for (const mode of ["light", "dark"]) {
  // The cases side by side on the map, away from every hub.
  await scenario("map", mode, async (c) => {
    const { page } = c;
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 18, { animate: false }), [P.lat, P.lng]);
    const spots = await page.evaluate((pts) => pts.map((p) => { const ll = window.__leafletMap.containerPointToLatLng([p.x, p.y]); return [ll.lat, ll.lng]; }), gridPoints(CASES.length));
    const rows = CASES.map((k, i) => row({ ...k, lat: spots[i][0], lng: spots[i][1] }));
    c.push(snap(1, rows));
    await c.until((n) => document.querySelectorAll(".vehicle-marker-wrap").length === n, CASES.length);
    await page.waitForTimeout(600); // tiles and the marker transitions
    const markers = await c.markers();
    const guessedIds = new Set(CASES.filter((k) => k.guessed).map((k) => k.id));
    const ringedIds = new Set(markers.filter((m) => m.ringed).map((m) => m.id));
    c.check(markers.length === CASES.length, `expected ${CASES.length} markers, found ${markers.length}`);
    c.check(guessedIds.size === ringedIds.size && [...guessedIds].every((id) => ringedIds.has(id)), `ringed markers [${[...ringedIds]}] are not the guessed vehicles [${[...guessedIds]}]`);
    c.check(markers.every((m) => m.guessed === guessedIds.has(m.id)), "the page and the script disagree about which vehicles are guessed");
    const by = new Map(markers.map((m) => [m.id, m]));
    const at = (k) => spots[CASES.findIndex((x) => x.id === k)];
    // FreeRides: the circle for the named end, the same circle and the same side-of-street position for a guess; plain while no end is named.
    c.check(by.get("1101").circleClass.includes("vehicle-freeride-union") && by.get("1103").circleClass.includes("vehicle-freeride-union"), "FREE and guessed FREE to Union Station are not the same circle");
    c.check(by.get("1102").circleClass.includes("vehicle-freeride-civic") && by.get("1104").circleClass.includes("vehicle-freeride-civic"), "FREE and guessed FREE to Civic Center are not the same circle");
    for (const [real, guess] of [["1101", "1103"], ["1102", "1104"]]) {
      const dReal = [by.get(real).lat - at(real)[0], by.get(real).lng - at(real)[1]];
      const dGuess = [by.get(guess).lat - at(guess)[0], by.get(guess).lng - at(guess)[1]];
      c.check(Math.abs(dReal[0] - dGuess[0]) < 1e-9 && Math.abs(dReal[1] - dGuess[1]) < 1e-9 && Math.abs(dGuess[0]) > 5e-5, `guessed FreeRide ${guess} is not offset like ${real}: ${dGuess} vs ${dReal}`);
    }
    c.check(Math.abs(by.get("1101").width - by.get("1103").width) <= 0.5 && Math.abs(by.get("1101").height - by.get("1103").height) <= 0.5, "the guessed FreeRide circle is not the normal size");
    c.check(!by.get("1105").circle && /vehicle-unassigned/.test(by.get("1105").className), `a guessed FreeRide with no end is not the plain unassigned marker: ${by.get("1105").className}`);
    c.check(Math.abs(by.get("1105").lat - at("1105")[0]) < 1e-9 && Math.abs(by.get("1105").lng - at("1105")[1]) < 1e-9, "a guessed FreeRide with no end was moved");
    // Badges: the same label, size and a solid border; no question mark.
    for (const [real, guess] of [["1106", "1107"], ["1109", "1108"], ["1111", "1110"]]) {
      const a = by.get(real), b = by.get(guess);
      c.check(a.label === b.label && !/\?/.test(b.label), `label ${b.label} (${guess}) differs from ${a.label} (${real}) or has a question mark`);
      c.check(Math.abs(a.width - b.width) <= 0.5 && Math.abs(a.height - b.height) <= 0.5, `the guessed badge ${guess} (${b.width}x${b.height}) is not the size of ${real} (${a.width}x${a.height})`);
      c.check(b.borderStyle === "solid", `the guessed badge ${guess} has a ${b.borderStyle} border`);
    }
    c.check(!by.get("1112").ringed, "a known trip is ringed");
    await c.label(Object.fromEntries(CASES.map((k) => [k.id, k.name])));
    await page.screenshot({ path: c.out("cases") });
    await page.screenshot({ path: c.out("cases-crop"), clip: { x: 0, y: 130, width: WIDTH, height: 380 } });
    // The guess becomes known: the plain marker is redrawn as the circle for that end (no reload, the same vehicle).
    await page.evaluate(() => document.querySelectorAll(".guess-label").forEach((n) => n.remove()));
    c.push(snap(2, CASES.map((k, i) => row({ ...k, lat: spots[i][0], lng: spots[i][1], target: k.id === "1105" ? "civic" : k.target }))));
    await c.until(() => [...document.querySelectorAll(".vehicle-freeride-civic")].length >= 3, null, 10_000);
    const after = new Map((await c.markers()).map((m) => [m.id, m]));
    c.check(after.get("1105").circle && after.get("1105").circleClass.includes("vehicle-freeride-civic") && after.get("1105").ringed, `the guess that became known was not redrawn as the ringed circle: ${after.get("1105").className}`);
    c.check(after.get("1105").lat !== at("1105")[0], "the guess that became known is not on the FreeRide's side of the street");
  });

  // Selected, faded, and position-uncertain guesses keep the ring.
  await scenario("states", mode, async (c) => {
    const { page } = c;
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 18, { animate: false }), [P.lat, P.lng]);
    const states = [
      { id: "2101", name: "guess 15", guess: { route: "15", headsign: "Union Station" } },
      { id: "2102", name: "guess 15, uncertain", guess: { route: "15", headsign: "Union Station" }, uncertain: true },
      { id: "2103", name: "guess FREE, uncertain", guess: { route: "FREE", headsign: FREE_UNION }, target: "union", uncertain: true },
      { id: "2104", name: "guess, no end, uncertain", guess: { route: "FREE", headsign: FREE_UNION }, uncertain: true },
      { id: "2105", name: "guess FREE", guess: { route: "FREE", headsign: FREE_CIVIC }, target: "civic" },
      { id: "2106", name: "bus 20", route: "20", trip: "t2106", headsign: "Union Station", directionName: "Westbound" },
      { id: "2107", name: "guess C", guess: { route: "C", headsign: "Union Station" } },
      { id: "2108", name: "guess, no end", guess: { route: "FREE", headsign: FREE_UNION } }
    ];
    const spots = await page.evaluate((pts) => pts.map((p) => { const ll = window.__leafletMap.containerPointToLatLng([p.x, p.y]); return [ll.lat, ll.lng]; }), gridPoints(states.length));
    c.push(snap(1, states.map((k, i) => row({ ...k, lat: spots[i][0], lng: spots[i][1] }))));
    await c.until((n) => document.querySelectorAll(".vehicle-marker-wrap").length === n, states.length);
    await page.waitForTimeout(500);
    const names = Object.fromEntries(states.map((k) => [k.id, k.name]));
    let markers = await c.markers();
    const guessedIds = states.filter((k) => k.guess).map((k) => k.id);
    c.check(markers.filter((m) => m.ringed).map((m) => m.id).sort().join() === guessedIds.sort().join(), "ringed markers are not the guessed vehicles (uncertain look)");
    c.check(markers.filter((m) => /vehicle-uncertain/.test(m.className)).length === 3 && markers.filter((m) => /vehicle-uncertain/.test(m.className)).every((m) => m.ringed && m.ringOpacity === "1"), "an uncertain guess lost or faded its ring");
    await c.label(names);
    await page.screenshot({ path: c.out("uncertain"), clip: { x: 0, y: 130, width: WIDTH, height: 300 } });
    // Tap a guessed badge: it is selected, the other routes fade; the ring stays and moves outside the selection rings. At zoom 18 the icons are 1.5x (bus-size), so the 6px selected ring inset is 9px.
    const target = markers.find((m) => m.id === "2101");
    await page.mouse.click(target.x, target.y);
    await c.until(() => !document.getElementById("vehicle-card").hidden);
    await page.waitForTimeout(500);
    markers = await c.markers();
    const selected = markers.find((m) => m.id === "2101");
    c.check(/vehicle-selected/.test(selected.className) && selected.ringed && Math.abs(parseFloat(selected.ringTop) + 9) < 0.1, `the selected guessed badge lost its ring: ${selected.className} ${selected.ringTop}`);
    c.check(markers.filter((m) => /vehicle-faded/.test(m.className)).length >= 5, "the other routes did not fade");
    c.check(markers.filter((m) => m.ringed).map((m) => m.id).sort().join() === guessedIds.sort().join(), "ringed markers are not the guessed vehicles (selected)");
    await likelyCard(c, "15");
    await c.label(names);
    await page.screenshot({ path: c.out("selected-badge"), clip: { x: 0, y: 0, width: WIDTH, height: 800 } });
    // And a guessed FreeRide circle.
    await page.click("#vehicle-card-close");
    const circle = (await c.markers()).find((m) => m.id === "2105");
    await page.mouse.click(circle.x, circle.y);
    await c.until(() => !document.getElementById("vehicle-card").hidden);
    await page.waitForTimeout(500);
    const picked = (await c.markers()).find((m) => m.id === "2105");
    c.check(/vehicle-selected/.test(picked.className) && picked.ringed, `the selected guessed FreeRide lost its ring: ${picked.className}`);
    await likelyCard(c, "FREE");
    await c.label(names);
    await page.screenshot({ path: c.out("selected-circle"), clip: { x: 0, y: 0, width: WIDTH, height: 800 } });
  });

  // Red pills (no route, none guessed) sit under every vehicle that has a route, wherever they overlap.
  await scenario("stack", mode, async (c) => {
    const { page } = c;
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 18, { animate: false }), [P.lat, P.lng]);
    const FREE_NO_END = { route: "FREE", headsign: FREE_UNION };
    // Each pair: the routed vehicle at (x, y) and, 12 px south of it so the two overlap and the red one has the higher latitude row, a red pill.
    const pairs = [
      { name: "red listed after", x: 80, y: 230, north: { id: "3101", route: "15", trip: "t3101", headsign: "Union Station" }, south: { id: "3102" }, order: "north-first" },
      { name: "red listed first", x: 200, y: 230, north: { id: "3103", route: "15", trip: "t3103", headsign: "Union Station" }, south: { id: "3104" }, order: "south-first" },
      { name: "red gains a route", x: 320, y: 230, north: { id: "3105", route: "15", trip: "t3105", headsign: "Union Station" }, south: { id: "3106" }, order: "north-first" },
      { name: "red under a selected pair", x: 80, y: 350, north: { id: "3107", route: "15", trip: "t3107", headsign: "Union Station" }, south: { id: "3108" }, order: "north-first" },
      { name: "red under a guess", x: 200, y: 350, north: { id: "3109", guess: FREE_NO_END }, south: { id: "3110" }, order: "south-first" },
      { name: "routed loses its route", x: 320, y: 350, north: { id: "3111", route: "15", trip: "t3111", headsign: "Union Station" }, south: { id: "3112", route: "20", trip: "t3112", headsign: "Union Station" }, order: "north-first" }
    ];
    const at = await page.evaluate((list) => list.flatMap((p) => ["north", "south"].map((k) => { const ll = window.__leafletMap.containerPointToLatLng([p.x, p.y + (k === "south" ? 12 : 0)]); return [ll.lat, ll.lng]; })), pairs);
    const rowsFor = (override = {}) => pairs.flatMap((p, i) => {
      const made = { north: row({ ...p.north, ...override[p.north.id], lat: at[i * 2][0], lng: at[i * 2][1] }), south: row({ ...p.south, ...override[p.south.id], lat: at[i * 2 + 1][0], lng: at[i * 2 + 1][1] }) };
      return p.order === "north-first" ? [made.north, made.south] : [made.south, made.north];
    });
    // Which marker is on top where two overlap: the vehicle owning the element the browser hits halfway between their centres.
    const topAt = (a, b) => page.evaluate(([ida, idb]) => {
      const centre = (id) => {
        let found = null;
        window.__leafletMap.eachLayer((l) => { if (l._vehicle?.id === id && l.getElement) { const r = l.getElement().querySelector(".vehicle-badge, .vehicle-freeride-marker").getBoundingClientRect(); found = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; } });
        return found;
      };
      const pa = centre(ida), pb = centre(idb);
      const hit = document.elementFromPoint((pa.x + pb.x) / 2, (pa.y + pb.y) / 2)?.closest(".leaflet-marker-icon");
      let owner = null;
      window.__leafletMap.eachLayer((l) => { if (l.getElement && l.getElement() === hit) owner = l._vehicle?.id; });
      return owner;
    }, [a, b]);
    c.push(snap(1, rowsFor()));
    await c.until((n) => document.querySelectorAll(".vehicle-marker-wrap").length === n, pairs.length * 2);
    await page.waitForTimeout(600);
    for (const p of pairs.slice(0, 4)) {
      if (p.name === "red under a selected pair") continue;
      c.check((await topAt(p.north.id, p.south.id)) === p.north.id, `${p.name}: the red pill is on top of the routed vehicle`);
    }
    c.check((await topAt("3109", "3110")) === "3109", "the red pill is on top of the guessed FreeRide with no end");
    c.check((await topAt("3111", "3112")) === "3112", "two routed vehicles are no longer in latitude order");
    c.check((await topAt("3107", "3108")) === "3107", "the red pill is on top of the routed vehicle before selection");
    await c.label(Object.fromEntries(pairs.flatMap((p) => [[p.north.id, p.name], [p.south.id, ""]])));
    await page.screenshot({ path: c.out("overlap"), clip: { x: 0, y: 140, width: WIDTH, height: 300 } });
    await page.evaluate(() => document.querySelectorAll(".guess-label").forEach((n) => n.remove()));
    // A red pill nothing covers can still be tapped, and the selected one comes to the front, then drops back.
    const redPoint = (where = "edge") => page.evaluate((spot) => { let r = null; window.__leafletMap.eachLayer((l) => { if (l._vehicle?.id === "3108") { const b = l.getElement().querySelector(".vehicle-badge").getBoundingClientRect(); r = { x: b.left + b.width / 2, y: spot === "edge" ? b.bottom - 3 : b.top + b.height / 2 }; } }); return r; }, where);
    const red = await redPoint();
    await page.mouse.click(red.x, red.y);
    await c.until(() => !document.getElementById("vehicle-card").hidden);
    await page.waitForTimeout(400);
    c.check(/3108/.test(await page.locator("#vehicle-card").textContent()), "tapping the uncovered part of the red pill did not open its card");
    c.check((await topAt("3107", "3108")) === "3108", "the selected red pill did not come to the front");
    // Where the two overlap, another tap steps to the other vehicle, and once more back to the red one.
    for (const id of ["3107", "3108"]) {
      const again = await redPoint("centre");
      const under = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); const b = document.getElementById("vehicle-card").getBoundingClientRect(); return `${e?.closest("[id]")?.id || ""} ${e?.className} at ${Math.round(x)},${Math.round(y)}, card ${Math.round(b.top)}-${Math.round(b.bottom)}`; }, again);
      await page.screenshot({ path: c.out(`step-${id}`) });
      await page.mouse.click(again.x, again.y);
      await page.waitForTimeout(900); // the stops arrive and the map finishes moving
      const clear = await page.evaluate((want) => { let bottom = null; window.__leafletMap.eachLayer((l) => { if (l._vehicle?.id === want) bottom = l.getElement().querySelector(".vehicle-badge").getBoundingClientRect().bottom; }); return Math.round(document.getElementById("vehicle-card").getBoundingClientRect().top - bottom); }, id);
      c.check(clear >= 0, `the card covers ${-clear} px of the selected vehicle ${id}`);
      const card = await page.locator("#vehicle-card").textContent(); // the number is in the folded part
      c.check(card.includes(id), `tapping where they overlap did not step to vehicle ${id}: tapped ${under}; the card reads ${card.replace(/\s+/g, " ").slice(0, 80)}`);
    }
    await page.click("#vehicle-card-close");
    await page.waitForTimeout(400);
    c.check((await topAt("3107", "3108")) === "3107", "the red pill did not drop back under the routed vehicle after it was deselected");
    // Gaining and losing a route while on screen.
    c.push(snap(2, rowsFor({ 3106: { route: "20" }, 3112: { route: "" } })));
    await page.waitForTimeout(800);
    c.check((await topAt("3105", "3106")) === "3106", "a red pill that gained a route is still under the vehicle north of it");
    c.check((await topAt("3111", "3112")) === "3111", "a vehicle that lost its route is still on top of the one north of it");
    c.push(snap(3, rowsFor({ 3112: { route: "" } })));
    await page.waitForTimeout(800);
    c.check((await topAt("3105", "3106")) === "3105", "a red pill that gained a route and then lost it is not back under the vehicle north of it");
  });

  // The hub's listing: the same cases inside Union Station's catchment.
  await scenario("hub", mode, async (c) => {
    const { page } = c;
    const catchment = [[39.75305, -104.9998], [39.75315, -105.001], [39.7548, -105.00325], [39.7557, -105.00355], [39.75605, -105.0028], [39.75525, -105.0018], [39.75405, -104.9998]];
    const inside = (lat, lng) => {
      let ins = false;
      for (let i = 0, j = catchment.length - 1; i < catchment.length; j = i++) {
        const [a, b] = catchment[i], [cc, d] = catchment[j];
        if ((a > lat) !== (cc > lat) && lng < ((d - b) * (lat - a)) / (cc - a) + b) ins = !ins;
      }
      return ins;
    };
    const spots = [];
    for (let lat = 39.7533; lat < 39.7558 && spots.length < CASES.length; lat += 0.00025) for (let lng = -105.0033; lng < -105.0; lng += 0.0005) if (spots.length < CASES.length && inside(lat, lng) && inside(lat + 0.00008, lng + 0.00008) && inside(lat - 0.00008, lng - 0.00008)) spots.push([lat, lng]);
    c.check(spots.length === CASES.length, `only ${spots.length} places inside the Union Station catchment`);
    await page.evaluate(() => window.__leafletMap.setView([39.7544, -105.0013], 17, { animate: false }));
    c.push(snap(1, CASES.map((k, i) => row({ ...k, lat: spots[i][0], lng: spots[i][1] }))));
    await openBoxes(page);
    await c.until((n) => document.querySelectorAll(".map-hub-vehicle[data-vehicle-key]").length === n, CASES.length);
    await page.waitForTimeout(500);
    const entries = await c.hub();
    const guessedKeys = CASES.filter((k) => k.guessed).map(keyOf).sort();
    c.check(entries.length === CASES.length, `the listing has ${entries.length} vehicles, expected ${CASES.length}`);
    c.check(entries.filter((e) => e.ringed).map((e) => e.key).sort().join() === guessedKeys.join(), `ringed listing entries [${entries.filter((e) => e.ringed).map((e) => e.key)}] are not the guessed vehicles [${guessedKeys}]`);
    const entry = (k) => entries.find((e) => e.key === keyOf(CASES.find((x) => x.id === k)));
    c.check(/map-hub-free vehicle-freeride-union/.test(entry("1103").className) && /map-hub-free vehicle-freeride-union/.test(entry("1101").className), "the listing's guessed FreeRide to Union is not the normal circle");
    c.check(/map-hub-free vehicle-freeride-civic/.test(entry("1104").className), "the listing's guessed FreeRide to Civic is not the normal circle");
    c.check(/map-hub-unassigned/.test(entry("1105").className), "the listing's guessed FreeRide with no end is not the plain dot");
    c.check(entry("1107").text === "15" && /Likely route 15/.test(entry("1107").aria) && !/\?/.test(entry("1107").text), `the listing's guessed 15 reads "${entry("1107").text}" / "${entry("1107").aria}"`);
    c.check(!entry("1112").ringed, "a known trip is ringed in the listing");
    await page.screenshot({ path: c.out("listing") });
    const strip = await page.evaluate(() => { const r = document.getElementById("map-hub-strip").getBoundingClientRect(); return { x: Math.max(0, r.left - 6), y: Math.max(0, r.top - 6), width: Math.min(window.innerWidth, r.width + 12), height: r.height + 12 }; });
    await page.screenshot({ path: c.out("listing-crop"), clip: strip });
  });
}

await browser.close();
process.exit(failed ? 1 : 0);
