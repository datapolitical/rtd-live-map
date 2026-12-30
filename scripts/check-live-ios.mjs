// Read-only smoke test of the two public endpoints used by the iPhone client.
// No RTD credentials or saved fleet. This verifies the server shape, not the Swift runtime.
import assert from "node:assert/strict";
import { applyMessage, classifyMessage } from "../public/relay.mjs";

import { gunzipSync } from "node:zlib";

function parse(data) {
  if (typeof data === "string") return JSON.parse(data);
  const bytes = Buffer.from(data);
  return JSON.parse(bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes);
}

const origin = "live.chrisfnicholson.com";
const signal = AbortSignal.timeout(35000);
const snapshot = fetch("https://" + origin + "/live/snapshot?all=1&gz=1", { signal }).then(async response => {
  assert.equal(response.status, 200);
  const message = parse(await response.arrayBuffer());
  assert.equal(message.kind, "snapshot");
  checkFleet(message);
  console.log("HTTP", message.seq, message.vehicles.list.length, "vehicles");
});
function checkFleet(m) {
  assert.equal(classifyMessage(m), "state");
  assert.ok(m.vehicles.list.length > 0);
  for (const row of m.vehicles.list) {
    assert.ok(row.length >= 12 && typeof row[0] === "string");
    for (const index of [4, 5, 7]) assert.ok(Number.isFinite(row[index]));
  }
}
const stream = new Promise((resolve, reject) => {
  const socket = new WebSocket("wss://" + origin + "/live/stream?all=1&gz=1");
  socket.binaryType = "arraybuffer";
  let state, trip, tripAnswered = false, advanced = false;
  function finish(error) {
    socket.close();
    if (error) reject(error);
    else resolve();
  }
  signal.onabort = () => finish(Error("Timed out waiting for snapshot, trip and update"));
  socket.onerror = event => finish(event.error ?? Error("Socket failed"));
  socket.onmessage = ({ data }) => {
    try {
      const m = parse(data);
      if (m.type === "trip") {
        assert.equal(m.tripId, trip);
        assert.ok(Array.isArray(m.stops) || m.error);
        console.log("Trip reply", m.stops?.length ?? "unavailable");
        tripAnswered = true;
      } else {
        if (!state) {
          checkFleet(m);
          trip = m.vehicles.list.find(r => r[1] && r[2])?.[2];
          if (trip) socket.send(JSON.stringify({ type: "trip", tripId: trip }));
          else tripAnswered = true;
        } else if (m.seq > state.seq) advanced = true;
        state = applyMessage(state, m);
        assert.ok(state);
        console.log("WebSocket", m.kind, state.seq, state.vehicles.list.length, "vehicles");
      }
      if (advanced && tripAnswered) finish();
    } catch (error) { finish(error); }
  };
});
await Promise.all([snapshot, stream]);
