// An independent look at the live feed, used when the page drew no vehicle (webkit-check.mjs exit 3).
// It connects from Node (no browser) to the live site's stream, reads the first snapshot with the page's own
// decoder (public/relay.mjs) and counts the vehicles that are not at a garage and lie inside the view the page opens on.
//   3 or more: the feed has vehicles and the build under test did not draw them: a failure.
//   fewer, or the feed cannot be reached (overnight, relay down): a warning, so a fix can still ship.
// Usage: node scripts/live-control.mjs    (prints the result; exits 1 for a failure, 3 for a warning)
// Env: CONTROL_STREAM_URL (default the live site's stream), CONTROL_ORIGIN (default the live site's origin).
import { fileURLToPath } from "node:url";
import { COL, hasPosition, parseFrame } from "../public/relay.mjs";

export const LIVE_STREAM = "wss://live.chrisfnicholson.com/live/stream?gz=1&all=1";
export const LIVE_ORIGIN = "https://live.chrisfnicholson.com";
export const THRESHOLD = 3;
// What the page opens on (initialCenter and initialZoom in public/map.js; a test keeps these in step),
// at the narrowest phone width the check uses, which shows the fewest vehicles.
export const OPENING = { center: [39.7455, -104.9926], zoom: 14, width: 375, height: 800 };

/** South, north, west, east of the map view, in degrees (Web Mercator, small-area approximation). */
export function viewBounds({ center, zoom, width, height }) {
  const degPerPxLng = 360 / (256 * 2 ** zoom);
  const degPerPxLat = degPerPxLng * Math.cos((center[0] * Math.PI) / 180);
  return {
    south: center[0] - (height / 2) * degPerPxLat, north: center[0] + (height / 2) * degPerPxLat,
    west: center[1] - (width / 2) * degPerPxLng, east: center[1] + (width / 2) * degPerPxLng
  };
}

/** Rows with a position, not at a garage, inside the view. */
export function countInView(rows, bounds = viewBounds(OPENING)) {
  let n = 0;
  for (const row of rows ?? []) {
    if (!hasPosition(row) || row[COL.atGarage]) continue;
    const lat = row[COL.lat], lng = row[COL.lon];
    if (lat >= bounds.south && lat <= bounds.north && lng >= bounds.west && lng <= bounds.east) n++;
  }
  return n;
}

/** control = { count } or { error }. Returns { fail, exit, reason }. */
export function decideNoData(control, threshold = THRESHOLD) {
  if (!control || control.error || !Number.isFinite(control.count)) return { fail: false, exit: 3, reason: `no vehicle drawn; the live feed could not be read (${control?.error ?? "no result"}), so this is a warning` };
  if (control.count >= threshold) return { fail: true, exit: 1, reason: `no vehicle drawn, but the live feed has ${control.count} in the opening view (threshold ${threshold}): this build is not drawing live data` };
  return { fail: false, exit: 3, reason: `no vehicle drawn; the live feed has only ${control.count} in the opening view (threshold ${threshold}), so this is a warning` };
}

/** Reads the first snapshot from the stream. Resolves { count, total } or { error }; never throws. */
export function fetchControl({ url, origin, timeoutMs = 20_000, WebSocketImpl = globalThis.WebSocket, bounds } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let socket = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* already closed */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ error: `no snapshot within ${timeoutMs} ms` }), timeoutMs);
    try {
      socket = new WebSocketImpl(url || LIVE_STREAM, { headers: { Origin: origin || LIVE_ORIGIN } });
      socket.binaryType = "arraybuffer";
      socket.addEventListener("error", () => finish({ error: "could not connect to the stream" }));
      socket.addEventListener("close", () => finish({ error: "the stream closed before a snapshot" }));
      socket.addEventListener("message", async (event) => {
        const message = await parseFrame(event.data);
        if (message?.kind !== "snapshot") return;
        const rows = message.vehicles?.list ?? [];
        finish({ count: countInView(rows, bounds), total: rows.length });
      });
    } catch (error) {
      finish({ error: String(error.message || error) });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const control = await fetchControl({ url: process.env.CONTROL_STREAM_URL, origin: process.env.CONTROL_ORIGIN });
  const verdict = decideNoData(control);
  console.log(JSON.stringify({ control, ...verdict }));
  process.exit(verdict.exit);
}
