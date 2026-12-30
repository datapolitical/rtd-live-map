// Scripted relay data for the browser checks, so a measurement never depends on what the live feed holds at the
// hour the check runs. Same message shapes as scripts/stale-scenarios.mjs and scripts/guess-looks.mjs (relay
// protocol v2: a snapshot of 23-column vehicle rows over the /live/stream socket).
//
// useFixedFeed(context, page, makeRows) must be called before page.goto: the page's socket is answered here, never
// connected to the relay, and /live/snapshot answers 404 so the early HTTP snapshot cannot add anything.

export const nowS = () => Math.floor(Date.now() / 1000);

// One vehicle row. `lat`/`lng` are where it reports from; `at` is when (seconds).
export const row = ({ id, route = "15", trip = "", lat, lng, at = nowS() - 5 }) =>
  [id, route, trip, null, lng, lat, 90, at, 1, "stop", null, 4, "Test Station", "Outbound", null, null, null, trip ? 1 : 0, 0, "", null, 0, 0];

export const snap = (seq, rows) => ({ v: 2, kind: "snapshot", seq, at: Date.now(), vehicles: { at: nowS() - 2, list: rows, uncertain: [] } });

const tripReply = (tripId, stops) => ({ type: "trip", tripId, at: Date.now(), stops: stops ?? [{ stopId: "s1", stopName: `Stop for ${tripId}`, stopSequence: 1, status: null, predictedArrival: Date.now() + 300_000, predictedDeparture: null, scheduledArrival: Date.now() + 300_000, scheduledDeparture: null, lat: 39.62, lng: -104.98 }] });

// Vehicles inside the catchment polygons of the two downtown stations (HUBS in public/map.js), a few at each, plus one
// well away from both. The station bar draws a station's half only while a vehicle is assigned there.
export const UNION_POINTS = [[39.7540, -105.0020], [39.7545, -105.0025], [39.7550, -105.0030]];
export const CIVIC_POINTS = [[39.7411, -104.9866], [39.7410, -104.9870], [39.7413, -104.9862]];
export const stationRows = () => [
  ...UNION_POINTS.map(([lat, lng], i) => row({ id: `24${10 + i}`, route: "15", trip: `tu${i}`, lat, lng })),
  ...CIVIC_POINTS.map(([lat, lng], i) => row({ id: `25${10 + i}`, route: "20", trip: `tc${i}`, lat, lng })),
  row({ id: "2600", route: "15", trip: "tfar", lat: 39.70, lng: -104.95 })
];

// The stations' vehicles plus buses in the open part of the opening view (zoom 14 downtown), clear of the stations, the buttons
// and each other: three on route 15, so a route picked in the search has buses to fit, a line to draw and one to tap.
export const OPEN_POINTS = [
  ["1501", "15", 39.7465, -104.9880], ["1502", "15", 39.7365, -104.9990], ["1503", "15", 39.7330, -104.9900],
  ["1001", "10", 39.7440, -105.0020], ["1601", "16", 39.7400, -105.0010], ["4301", "43", 39.7490, -104.9900]
];
export const openRows = () => [...stationRows(), ...OPEN_POINTS.map(([id, route, lat, lng]) => row({ id, route, trip: `t${id}`, lat, lng }))];
// Three stops, for a check that needs a trip's line on the map.
export const lineStops = (tripId) => [[39.7480, -104.9870], [39.7420, -104.9930], [39.7340, -104.9960]].map(([lat, lng], i) => ({ ...tripReply(tripId).stops[0], stopId: `s${i + 1}`, stopName: `Stop ${i + 1} for ${tripId}`, stopSequence: i + 1, lat, lng }));

// Answers the page's socket with a fresh snapshot on every connection and every 5 s, and trip requests with one stop, or what
// makeStops(tripId) gives, in the relay's form (null: the one stop).
// The station boxes start folded to one slim line. This taps every folded name that a tap opens (a hand's way), then keeps them open
// for longer than the 15 s fold with a touch on the strip every 4 s (it must not bubble: a touch outside the search panel closes it).
export async function openBoxes(page) {
  await page.waitForFunction(() => document.querySelector(".map-hub-fold, .map-hub-section"), null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => {
    if (!window.__keepBoxes) window.__keepBoxes = setInterval(() => document.getElementById("map-hub-strip")?.dispatchEvent(new Event("pointerdown", { bubbles: false })), 4000);
  });
  for (let i = 0; i < 4; i++) {
    const fold = page.locator(".map-hub-fold[data-hub-unmin]").first();
    if (!(await fold.count())) break;
    await fold.tap({ timeout: 5000 });
    await page.waitForTimeout(250);
  }
}

export async function useFixedFeed(context, page, makeRows = stationRows, { makeStops = null } = {}) {
  await context.route("**/live/snapshot*", (route) => route.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
  let seq = 0;
  await page.routeWebSocket(/\/live\/stream/, (ws) => {
    const send = () => { try { ws.send(JSON.stringify(snap(++seq, makeRows()))); } catch { /* closed */ } };
    ws.onMessage((raw) => {
      let message = null;
      try { message = JSON.parse(String(raw)); } catch { return; }
      if (message && message.type === "trip") ws.send(JSON.stringify(tripReply(message.tripId, makeStops?.(message.tripId))));
    });
    setTimeout(send, 50);
    const timer = setInterval(send, 5000);
    // With a handler set, Playwright leaves the answer to it: without this the page's own close() would never finish.
    ws.onClose((code, reason) => { clearInterval(timer); ws.close({ code, reason }); });
  });
}
