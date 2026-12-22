import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { onRequest } from "../functions/live/stream.js";
import { onRequest as snapshot } from "../functions/live/snapshot.js";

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

test("/live/snapshot reaches the relay object 'rtd', asks for gz and all as the page does, and the browser is told never to keep it", async () => {
  const seen = [];
  let id;
  const env = liveEnvironment(async (request, objectId) => { seen.push(request); id = objectId; return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "application/octet-stream" } }); });
  const waited = [];
  const ok = await snapshot({ request: new Request(`${ORIGIN}/live/snapshot?gz=1&all=1&junk=1`), env, waitUntil: (p) => waited.push(p) });
  await Promise.all(waited);
  assert.equal(ok.status, 200);
  assert.equal(id.name, "rtd");
  assert.equal(new URL(seen[0].url).pathname, "/snapshot");
  assert.equal(new URL(seen[0].url).search, "?gz=1&all=1");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [1, 2, 3]);
  await snapshot({ request: new Request(`${ORIGIN}/live/snapshot?all=1`), env, waitUntil() {} });
  assert.equal(new URL(seen.at(-1).url).search, "?all=1");
});

test("/live/snapshot requires GET and a relay, and passes a missing snapshot on without caching it", async () => {
  const url = `${ORIGIN}/live/snapshot`;
  assert.equal((await snapshot({ request: new Request(url, { method: "POST" }), env: {} })).status, 405);
  assert.equal((await snapshot({ request: new Request(url), env: {} })).status, 503);
  const none = await snapshot({ request: new Request(url), env: liveEnvironment(async () => new Response("no", { status: 404 })) });
  assert.equal(none.status, 404);
  assert.equal(none.headers.get("cache-control"), "no-store");
  const broken = await snapshot({ request: new Request(url), env: liveEnvironment(async () => new Response("x", { status: 500 })) });
  assert.equal(broken.status, 502);
});

test("the offline helper never touches /live/snapshot", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(sw, /pathname\.startsWith\("\/live\/"\)/);
});
