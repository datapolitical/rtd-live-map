// Feeds the deployed page scripted relay messages in WebKit at 375 px and checks what a rider sees when
// data goes old: a bus that changes trip, vanishes or parks; a frame that fails to draw; a malformed message;
// a silent socket; old vehicle data; an unsupported schema. Each scenario asserts and takes screenshots.
// Usage: PREVIEW_URL=https://... node scripts/stale-scenarios.mjs [outDir]
// Exits non-zero when any assertion fails (the screenshots are for a human to look at as well).
import { mkdir } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { webkit } from "playwright";

const url = process.env.PREVIEW_URL;
if (!url) {
  console.log("No PREVIEW_URL: nothing to check.");
  process.exit(0);
}
const outDir = process.argv[2] || "webkit-results";
await mkdir(outDir, { recursive: true });

const P = { lat: 39.62, lng: -104.98 }; // away from every station hub
const nowS = () => Math.floor(Date.now() / 1000);
const row = ({ id, trip = "", lat = P.lat, lng = P.lng, at = nowS() - 130, garage = "" }) =>
  [id, "15", trip, null, lng, lat, 90, at, 1, "stop", null, 4, "Test Station", "Outbound", null, null, null, trip ? 1 : 0, garage ? 1 : 0, garage, null, 0, 0];
const snap = (seq, rows, { vehiclesAt = nowS() - 2, routes } = {}) => ({ v: 2, kind: "snapshot", seq, at: Date.now(), vehicles: { at: vehiclesAt, list: rows, uncertain: [] }, ...(routes ? { routes } : {}) });
const tripReply = (tripId) => ({ type: "trip", tripId, at: Date.now(), stops: [{ stopId: "s1", stopName: `Stop for ${tripId}`, stopSequence: 1, status: null, predictedArrival: Date.now() + 300_000, predictedDeparture: null, scheduledArrival: Date.now() + 300_000, scheduledDeparture: null, lat: P.lat + 0.001, lng: P.lng + 0.001 }] });

const browser = await webkit.launch();
let failed = false;

// `snapshot`: { message, delayMs } is what /live/snapshot answers (the early HTTP snapshot); the default is a 404, so the scenarios
// that script the socket are not mixed with whatever the real relay holds.
async function scenario(name, { byConn = {}, tripsFail = false, snapshot = null } = {}, body) {
  let refuse = false; // the relay is out of reach: every new socket closes at once
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await context.route("**/live/snapshot*", async (route) => {
    if (!snapshot) { await route.fulfill({ status: 404, contentType: "application/json", body: "{}" }); return; }
    if (snapshot.delayMs) await new Promise((resolve) => setTimeout(resolve, snapshot.delayMs));
    const text = Buffer.from(JSON.stringify(snapshot.message));
    const gz = new URL(route.request().url()).searchParams.get("gz") === "1";
    await route.fulfill({ status: 200, contentType: gz ? "application/octet-stream" : "application/json", headers: { "cache-control": "no-store" }, body: gz ? gzipSync(text) : text });
  });
  const page = await context.newPage();
  const conns = [];
  const trips = [];
  const problems = [];
  const consoleErrors = [];
  page.on("pageerror", (e) => problems.push(`page error: ${String(e.message || e)}`));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  await page.routeWebSocket(/\/live\/stream/, (ws) => {
    conns.push(ws);
    if (refuse) { ws.close(); return; }
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "trip") { trips.push(m.tripId); ws.send(JSON.stringify(tripsFail ? { type: "trip", tripId: m.tripId, error: "no stops" } : tripReply(m.tripId))); }
    });
    const script = byConn[conns.length];
    if (script) setTimeout(() => script(ws), 50);
  });
  const ctx = {
    page, conns, trips, consoleErrors,
    push: (m) => conns.at(-1).send(JSON.stringify(m)),
    disconnect: () => { refuse = true; return conns.at(-1).close(); },
    bar: () => page.locator("#map-status-text").innerText(),
    card: () => page.locator("#vehicle-card-body").innerText(),
    count: (sel) => page.locator(sel).count(),
    until: (fn, arg, timeout = 15_000) => page.waitForFunction(fn, arg, { timeout }),
    check(ok, message) { if (!ok) problems.push(message); },
    async shot(step) {
      await page.screenshot({ path: path.join(outDir, `scenario-${name}-${step}-375.png`) });
      const bar = await page.evaluate(() => {
        const b = document.getElementById("map-status");
        const a = document.querySelector(".leaflet-control-attribution");
        const rb = b.getBoundingClientRect();
        const ra = a?.getBoundingClientRect();
        return { text: b.innerText, fits: b.scrollWidth <= b.clientWidth && rb.left >= 0 && rb.right <= window.innerWidth, overlaps: !!ra && ra.width > 0 && rb.right > ra.left && rb.left < ra.right && rb.bottom > ra.top && rb.top < ra.bottom };
      });
      if (!bar.fits) problems.push(`${step}: the bar does not fit at 375 px (${bar.text})`);
      if (bar.overlaps) problems.push(`${step}: the bar overlaps the attribution (${bar.text})`);
    },
    async tap(lat = P.lat, lng = P.lng) {
      const point = await page.evaluate(([la, lo]) => { const map = window.__leafletMap; const p = map.latLngToContainerPoint([la, lo]); const r = map.getContainer().getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; }, [lat, lng]);
      await page.mouse.click(point.x, point.y);
      await ctx.until(() => !document.getElementById("vehicle-card").hidden);
      await page.click("#vehicle-card-bar"); // these scenarios read the opened card
    },
    async watchBar() {
      await page.evaluate(() => {
        window.__barTexts = [];
        const el = document.getElementById("map-status-text");
        new MutationObserver(() => window.__barTexts.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
      });
    },
    barTexts: () => page.evaluate(() => window.__barTexts)
  };
  try {
    await page.goto(url, { waitUntil: "commit" });
    await ctx.until(() => window.__leafletMap && document.getElementById("map-status-text"), null, 30_000);
    await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 15, { animate: false }), [P.lat, P.lng]);
    await ctx.watchBar();
    await body(ctx);
  } catch (error) {
    problems.push(`stopped: ${error.message.split("\n")[0]}`);
    await page.screenshot({ path: path.join(outDir, `scenario-${name}-failed-375.png`) }).catch(() => {});
  }
  console.log(`${problems.length ? "FAIL" : "PASS"} ${name}${problems.length ? `: ${problems.join("; ")}` : ""}`);
  if (problems.length) failed = true;
  await context.close();
}

const markers = ".vehicle-marker-wrap";
const page_close = (c) => c.page.click("#vehicle-card-close");

// Buses close enough that their invisible tap boxes overlap: each tap opens the bus under it, not the one drawn on
// top (further south is on top), and a tap just off a badge opens the nearest bus.
await scenario("tap-nearest", {}, async (c) => {
  const spots = [[0, 0], [34, 6], [-34, 12], [4, 26], [38, 34], [-30, 40]];
  const at = await c.page.evaluate((list) => { const map = window.__leafletMap; const o = map.getSize().divideBy(2); return list.map(([x, y]) => { const ll = map.containerPointToLatLng([o.x + x, o.y + 60 + y]); return [ll.lat, ll.lng]; }); }, spots);
  const ids = spots.map((_, i) => `24${10 + i}`);
  c.push(snap(1, ids.map((id, i) => row({ id, trip: `t${id}`, lat: at[i][0], lng: at[i][1] }))));
  await c.until(([s, n]) => document.querySelectorAll(s).length === n, [markers, ids.length]);
  for (const [i, id] of ids.entries()) {
    await c.tap(at[i][0], at[i][1]);
    await c.page.waitForTimeout(500);
    const card = (await c.page.locator("#vehicle-card").innerText()).replace(/\s+/g, " ");
    c.check(card.includes(`Vehicle ${id}`), `tapping vehicle ${id} opened another: ${card.slice(0, 80)}`);
    await page_close(c);
    await c.page.waitForTimeout(500);
  }
  const miss = await c.page.evaluate(([la, lo]) => { const map = window.__leafletMap; const p = map.latLngToContainerPoint([la, lo]); const r = map.getContainer().getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y - 20 }; }, at[0]);
  await c.page.mouse.click(miss.x, miss.y);
  await c.until(() => !document.getElementById("vehicle-card").hidden);
  await c.page.click("#vehicle-card-bar"); // the vehicle number is in the opened card
  const card = (await c.page.locator("#vehicle-card").innerText()).replace(/\s+/g, " ");
  c.check(card.includes(`Vehicle ${ids[0]}`), `a tap just above vehicle ${ids[0]} opened another: ${card.slice(0, 80)}`);
});

await scenario("trip-change", {}, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until((s) => document.querySelectorAll(s).length === 1, markers);
  await c.tap();
  await c.until(() => /Vehicle 1515/.test(document.getElementById("vehicle-card-body").innerText));
  await c.until(() => /Stop for t1/.test(document.getElementById("vehicle-card-body").innerText));
  c.push(snap(2, [row({ id: "1515", trip: "t2", lat: P.lat + 0.0004, at: nowS() - 5 })]));
  await c.until(() => /Stop for t2/.test(document.getElementById("vehicle-card-body").innerText));
  c.check(c.trips.includes("t2"), "the new trip's stops were not requested");
  c.check((await c.count(markers)) === 1, `expected one marker, found ${await c.count(markers)}`);
  c.check((await c.count(".vehicle-selected")) === 1, "the selected marker is not highlighted");
  c.check(/Vehicle 1515/.test(await c.card()), "the card lost the vehicle");
  c.check(!/No longer reporting/.test(await c.card()), "the card says the bus left");
  await c.shot("after-trip-change");
});

await scenario("vanishes", {}, async (c) => {
  const other = row({ id: "2000", trip: "tx", lat: P.lat + 0.004, at: nowS() - 5 });
  c.push(snap(1, [row({ id: "1515", trip: "t1" }), other]));
  await c.until((s) => document.querySelectorAll(s).length === 2, markers);
  await c.tap();
  c.push(snap(2, [other]));
  await c.until(() => /No longer reporting/.test(document.getElementById("vehicle-card-body").innerText));
  const text = await c.card();
  c.check(/last seen 2m ago/.test(text), `last seen should be the bus's own report time (2m): ${text.replace(/\s+/g, " ")}`);
  c.check((await c.count(".vehicle-gone")) === 1, "the gone marker is not dimmed");
  c.check((await c.count(markers)) === 2, "the gone marker was removed while its card is open");
  await c.shot("gone");
  c.push(snap(3, [row({ id: "1515", trip: "t1", at: nowS() - 3 }), other]));
  await c.until(() => !/No longer reporting/.test(document.getElementById("vehicle-card-body").innerText));
  c.check((await c.count(".vehicle-gone")) === 0, "the returned bus is still dimmed");
  c.push(snap(4, [other]));
  await c.until(() => /No longer reporting/.test(document.getElementById("vehicle-card-body").innerText));
  await page_close(c);
  await c.until((s) => document.querySelectorAll(s).length === 1, markers);
  c.check((await c.count(".vehicle-gone")) === 0, "closing the card left the dimmed marker");
  await c.shot("closed");
});
await scenario("parks-at-garage", {}, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until((s) => document.querySelectorAll(s).length === 1, markers);
  await c.tap();
  c.push(snap(2, [row({ id: "1515", trip: "", garage: "Elati", at: nowS() - 4 })]));
  await c.page.waitForTimeout(1500);
  c.check((await c.count(markers)) === 1, "the parked selected bus is not drawn");
  c.check(!/No longer reporting/.test(await c.card()), "a bus that is still listed is called gone");
  c.check((await c.count(".vehicle-gone")) === 0, "a listed bus is dimmed");
  const first = await c.card();
  await c.page.waitForTimeout(2500);
  const second = await c.card();
  c.check(/\d+s ago/.test(second) && first !== second, `the card's age does not count: ${first.replace(/\s+/g, " ")} -> ${second.replace(/\s+/g, " ")}`);
  await c.shot("parked");
  await page_close(c);
  await c.until((s) => document.querySelectorAll(s).length === 0, markers);
});

const searchFor = async (c, text) => {
  await c.page.locator("#map-find-toggle").tap();
  await c.until(() => window.__find !== undefined);
  await c.page.keyboard.type(text, { delay: 40 });
  await c.page.waitForSelector("#map-find-results .map-find-row", { timeout: 5000 });
};
const chipText = async (c) => (await c.page.locator("#map-find-chip").innerText()).replace(/\s+/g, " ").trim();

// A route is shown and the relay cannot give its trips' stops: no line, everything else as usual.
await scenario("route-no-stops", { tripsFail: true }, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until((s) => document.querySelectorAll(s).length === 1, markers);
  await searchFor(c, "15");
  await c.page.keyboard.press("Enter");
  await c.page.waitForSelector("#map-find-chip:not([hidden])", { timeout: 5000 });
  await c.until(() => window.__find.asked > 0 && window.__find.pending === 0);
  c.check((await c.count(".find-route-line")) === 0, "a line is drawn without stops");
  c.check((await c.count(markers)) === 1, "the route's bus is not drawn");
  c.check(/1 out now/.test(await chipText(c)), `the route's bar reads "${await chipText(c)}"`);
  await c.shot("shown");
  await c.page.locator("#map-find-chip-clear").tap();
  c.check(await c.page.evaluate(() => document.getElementById("map-find-chip").hidden), "the route's bar stayed after clearing");
});

// The connection is gone: the search still works on what the page has, and does not say "now".
await scenario("search-disconnected", {}, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until((s) => document.querySelectorAll(s).length === 1, markers);
  await c.disconnect();
  await c.until(() => document.getElementById("map-status-text").textContent === "Retrying…");
  await searchFor(c, "15");
  await c.shot("results");
  await c.page.keyboard.press("Enter");
  await c.page.waitForSelector("#map-find-chip:not([hidden])", { timeout: 5000 });
  const text = await chipText(c);
  c.check(/1 out/.test(text) && !/now/.test(text), `disconnected, the route's bar reads "${text}"`);
  c.check((await c.count(markers)) === 1, "the route's bus is not drawn");
  await c.shot("shown");
});

// The scripted relay here ignores what the page sends, as one that predates ack and sync does. A message the page cannot apply
// makes it ask for a repair on the same socket (sync); with no answer it gives up after about 5 s and replaces the socket.
// So these two failures end in a reconnect, five seconds later than they used to, and the bar must not say "now" meanwhile.
const poison = { columns: ["id"], rows: [null] }; // passes the checks, then throws while the state is drawn
const barNeverLive = async (c, from) => {
  const texts = (await c.barTexts()).slice(from);
  while (texts.length && (texts.at(-1) === "now" || /^\d+s ago$/.test(texts.at(-1)))) texts.pop(); // the recovery at the end
  c.check(!texts.some((t) => t === "now" || /^\d+s ago$/.test(t)), `the bar looked live during the failure: ${[...new Set(texts)].join(" | ")}`);
};

await scenario("state-fails", { byConn: { 2: (ws) => ws.send(JSON.stringify(snap(3, [row({ id: "1515", trip: "t1" })], { routes: poison }))), 3: (ws) => ws.send(JSON.stringify(snap(4, [row({ id: "1515", trip: "t1", at: nowS() - 2 })]))) } }, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until(() => document.getElementById("map-status-text").textContent === "now");
  const from = (await c.barTexts()).length;
  c.push(snap(2, [row({ id: "1515", trip: "t1" })], { routes: poison }));
  await c.until(() => document.getElementById("map-status-text").textContent === "Retrying…", null, 15_000);
  await c.shot("reconnecting");
  await c.until(() => document.getElementById("map-status-text").textContent === "now", null, 20_000);
  c.check(c.conns.length >= 3, `expected the page to reconnect twice, saw ${c.conns.length} sockets`);
  c.check(c.consoleErrors.some((e) => /relay/.test(e)), "the failure was not logged");
  await barNeverLive(c, from);
  await c.shot("recovered");
});

await scenario("malformed-v2", { byConn: { 2: (ws) => ws.send(JSON.stringify(snap(3, [row({ id: "1515", trip: "t1" })]))) } }, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until(() => document.getElementById("map-status-text").textContent === "now");
  const from = (await c.barTexts()).length;
  c.push({ v: 2, kind: "snapshot", seq: 2, at: Date.now(), vehicles: { at: nowS(), list: "nope" } });
  await c.until(() => document.getElementById("map-status-text").textContent === "Retrying…", null, 15_000);
  await c.shot("malformed");
  await c.until(() => document.getElementById("map-status-text").textContent === "now", null, 15_000);
  c.check(c.conns.length === 2, `expected one reconnect, saw ${c.conns.length} sockets`);
  c.check(!(await c.barTexts()).includes("Reload page"), "a malformed message asked for a reload");
  await barNeverLive(c, from);
  await c.shot("recovered");
});

await scenario("silent-socket", { byConn: { 2: (ws) => ws.close(), 3: (ws) => ws.send(JSON.stringify(snap(5, [row({ id: "1515", trip: "t1" })]))) } }, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until(() => document.getElementById("map-status-text").textContent === "now");
  // Nothing more is sent: after 30 s the page replaces the socket (the second one closes at once, the third is good).
  await c.until(() => document.getElementById("map-status-text").textContent === "Retrying…", null, 50_000);
  c.check(c.conns.length >= 2, "the silent socket was not replaced");
  await c.shot("reconnecting");
  await c.until(() => document.getElementById("map-status-text").textContent === "now", null, 20_000);
  await c.shot("recovered");
});

await scenario("old-data", {}, async (c) => {
  // A new socket's first snapshot with old vehicle data (the relay was idle and sent what it had stored) is not drawn:
  // the bar says it is waiting for RTD, and a tick does not change that.
  c.push(snap(1, [row({ id: "1515", trip: "t1", at: nowS() - 600 })], { vehiclesAt: nowS() - 600 }));
  await c.until(() => document.getElementById("map-status-text").textContent === "Waiting for RTD…");
  c.push({ v: 2, kind: "tick", seq: 1, at: Date.now() });
  await c.page.waitForTimeout(500);
  c.check((await c.bar()) === "Waiting for RTD…", `a tick freshened old data: ${await c.bar()}`);
  await c.shot("old");
});

await scenario("unsupported-schema", {}, async (c) => {
  c.push(snap(1, [row({ id: "1515", trip: "t1" })]));
  await c.until(() => document.getElementById("map-status-text").textContent === "now");
  c.push({ v: 3, kind: "snapshot", seq: 9, at: Date.now() });
  await c.until(() => document.getElementById("map-status-text").textContent === "Reload page");
  await c.page.waitForTimeout(3500);
  c.check(c.conns.length === 1, `the page kept reconnecting (${c.conns.length} sockets)`);
  c.check((await c.bar()) === "Reload page", "the bar changed back");
  await c.shot("reload");
});

// The early snapshot over HTTP goes through the same guards as the socket's frames.
await scenario("http-snapshot-old", { snapshot: { message: snap(1, [row({ id: "1515", trip: "t1" })], { vehiclesAt: nowS() - 600 }) } }, async (c) => {
  await c.page.waitForTimeout(3000);
  c.check((await c.count(markers)) === 0, "a ten-minute-old HTTP snapshot was drawn");
  c.check(!/^now$|updated just now/.test(await c.bar()), `the bar says live: ${await c.bar()}`);
  c.push(snap(1, [row({ id: "2000", trip: "tx", at: nowS() - 5 })]));
  await c.until((m) => document.querySelectorAll(m).length === 1 && document.getElementById("map-status-text").textContent === "now", markers);
  await c.shot("socket-after-old-http");
});

await scenario("http-snapshot-fresh", { snapshot: { message: snap(1, [row({ id: "1515", trip: "t1", at: nowS() - 5 })]) } }, async (c) => {
  await c.until((m) => document.querySelectorAll(m).length === 1, markers, 10_000);
  const bar = await c.bar();
  c.check(!/min old|Retrying|Reload/.test(bar), `a fresh HTTP snapshot reads as a problem: ${bar}`);
  await c.shot("http-drawn");
  c.push(snap(2, [row({ id: "1515", trip: "t1", at: nowS() - 3 }), row({ id: "2000", trip: "tx", lat: P.lat + 0.004, at: nowS() - 3 })]));
  await c.until((m) => document.querySelectorAll(m).length === 2 && document.getElementById("map-status-text").textContent === "now", markers);
});

await scenario("http-snapshot-late", { snapshot: { message: snap(1, [row({ id: "9999", trip: "tz", at: nowS() - 5 })]), delayMs: 1800 }, byConn: { 1: (ws) => ws.send(JSON.stringify(snap(7, [row({ id: "1515", trip: "t1", at: nowS() - 3 }), row({ id: "2000", trip: "tx", lat: P.lat + 0.004, at: nowS() - 3 })]))) } }, async (c) => {
  await c.until((m) => document.querySelectorAll(m).length === 2, markers);
  await c.page.waitForTimeout(3000);
  c.check((await c.count(markers)) === 2, `a late HTTP snapshot changed the markers: ${await c.count(markers)}`);
  c.check(await c.page.evaluate(() => performance.getEntriesByName("snapshot-http-done").length === 1), "the HTTP snapshot never arrived, so nothing was tested");
});

await browser.close();
process.exit(failed ? 1 : 0);
