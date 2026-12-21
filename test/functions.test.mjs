import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/live/stream.js";

const liveEnvironment = (handler) => ({ LIVE_ROOM: { idFromName: (name) => ({ name }), get: (id) => ({ fetch: (request) => handler(request, id) }) } });
const ORIGIN = "https://rtd-live-map.pages.dev";

test("/live/stream requires GET, a WebSocket upgrade and the page's own origin", async () => {
  const env = liveEnvironment(async () => new Response("proxied"));
  const url = `${ORIGIN}/live/stream`;
  assert.equal((await onRequest({ request: new Request(url, { method: "POST" }), env })).status, 405);
  const noUpgrade = await onRequest({ request: new Request(url), env });
  assert.equal(noUpgrade.status, 426);
  assert.equal(noUpgrade.headers.get("Upgrade"), "websocket");
  const foreign = await onRequest({ request: new Request(url, { headers: { Upgrade: "websocket", Origin: "https://unrelated.example" } }), env });
  assert.equal(foreign.status, 403);
  assert.equal((await onRequest({ request: new Request(url, { headers: { Upgrade: "websocket" } }), env: {} })).status, 503);
});

test("/live/stream reaches the relay object 'rtd' and passes only gz and all", async () => {
  let seen;
  let id;
  const env = liveEnvironment(async (request, objectId) => { seen = request; id = objectId; return new Response("proxied"); });
  const headers = { Upgrade: "websocket", Origin: ORIGIN };
  const ok = await onRequest({ request: new Request(`${ORIGIN}/live/stream?gz=1&all=1&for=card&junk=1`, { headers }), env });
  assert.equal(ok.status, 200);
  assert.equal(id.name, "rtd");
  assert.equal(new URL(seen.url).pathname, "/stream");
  assert.equal(new URL(seen.url).search, "?gz=1&all=1");
  assert.equal(seen.headers.get("Upgrade"), "websocket");
  await onRequest({ request: new Request(`${ORIGIN}/live/stream?all=1`, { headers }), env });
  assert.equal(new URL(seen.url).search, "?all=1");
  await onRequest({ request: new Request(`${ORIGIN}/live/stream?all=2&gz=0`, { headers }), env });
  assert.equal(new URL(seen.url).search, "");
});
