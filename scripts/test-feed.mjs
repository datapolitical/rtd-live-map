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

// Answers the page's socket with a fresh snapshot on every connection and every 5 s, and trip requests with one stop.
// `stopsOf(tripId)` may give a trip its own stops, in the relay's form.
export async function useFixedFeed(context, page, makeRows = stationRows, { stopsOf = () => null } = {}) {
  await context.route("**/live/snapshot*", (route) => route.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
  let seq = 0;
  await page.routeWebSocket(/\/live\/stream/, (ws) => {
    const send = () => { try { ws.send(JSON.stringify(snap(++seq, makeRows()))); } catch { /* closed */ } };
    ws.onMessage((raw) => {
      let message = null;
      try { message = JSON.parse(String(raw)); } catch { return; }
      if (message && message.type === "trip") ws.send(JSON.stringify(tripReply(message.tripId, stopsOf(message.tripId))));
    });
    setTimeout(send, 50);
    const timer = setInterval(send, 5000);
    ws.onClose(() => clearInterval(timer));
  });
}
