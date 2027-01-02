// /live/gtfs-rt/TripUpdate.pb: RTD's trip updates, handed through from the relay for trip planners (functions/live/gtfs-rt/TripUpdate.pb.js).
import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/live/gtfs-rt/TripUpdate.pb.js";

const ORIGIN = "https://live.chrisfnicholson.com";
const URL_ = `${ORIGIN}/live/gtfs-rt/TripUpdate.pb`;
const FILE = new Uint8Array([10, 6, 10, 3, 50, 46, 48, 24, 1, 2, 3]);
const ETAG = '"1798747439-11"';
const MODIFIED = "Thu, 31 Dec 2026 20:03:59 GMT";
const fromRelay = () => new Response(FILE, { headers: { "content-type": "application/x-protobuf", etag: ETAG, "last-modified": MODIFIED, "cache-control": "public, max-age=15" } });

const environment = (handler) => ({ LIVE_ROOM: { idFromName: (name) => ({ name }), get: (id) => ({ fetch: (request) => handler(request, id) }) } });
const bytes = async (response) => [...new Uint8Array(await response.arrayBuffer())];

// A stand-in for the edge cache, as Cloudflare's caches.default: a response put in comes back out once per match.
function withCache(run) {
  const stored = new Map();
  const saved = globalThis.caches;
  globalThis.caches = { default: { match: async (request) => stored.get(request.url)?.clone(), put: async (request, response) => { stored.set(request.url, response); } } };
  return Promise.resolve(run(stored)).finally(() => { globalThis.caches = saved; });
}
const call = (request, env, waited = []) => onRequest({ request, env, waitUntil: (p) => waited.push(p) });

test("it asks the relay object 'rtd' for the feed, passes nothing from the query, and hands RTD's bytes and times on", async () => {
  await withCache(async () => {
    const seen = [];
    let id;
    const env = environment(async (request, objectId) => { seen.push(request); id = objectId; return fromRelay(); });
    const waited = [];
    const res = await call(new Request(`${URL_}?junk=1`), env, waited);
    await Promise.all(waited);
    assert.equal(res.status, 200);
    assert.equal(id.name, "rtd");
    assert.equal(new URL(seen[0].url).pathname, "/gtfs-rt/TripUpdate.pb");
    assert.equal(new URL(seen[0].url).search, "");
    assert.equal(res.headers.get("content-type"), "application/x-protobuf");
    assert.equal(res.headers.get("etag"), ETAG);
    assert.equal(res.headers.get("last-modified"), MODIFIED);
    assert.equal(res.headers.get("cache-control"), "public, max-age=15");
    assert.deepEqual(await bytes(res), [...FILE]);
  });
});

test("the edge keeps the answer: a second request, and a HEAD, do not reach the relay", async () => {
  await withCache(async (stored) => {
    let asked = 0;
    const env = environment(async () => { asked++; return fromRelay(); });
    const waited = [];
    await call(new Request(URL_), env, waited);
    await Promise.all(waited);
    assert.equal(stored.size, 1);
    const again = await call(new Request(URL_, { headers: { "if-none-match": '"other"' } }), env);
    assert.equal(again.status, 200);
    assert.deepEqual(await bytes(again), [...FILE]);
    const head = await call(new Request(URL_, { method: "HEAD" }), env);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("etag"), ETAG);
    assert.deepEqual(await bytes(head), []);
    assert.equal(asked, 1, "one relay request for all three");
  });
});

test("a client that already has the file gets a 304, from the relay's answer and from the edge's", async () => {
  await withCache(async () => {
    const env = environment(async () => fromRelay());
    for (const pass of ["miss", "hit"]) {
      const waited = [];
      for (const headers of [{ "if-none-match": ETAG }, { "if-none-match": `W/${ETAG}` }, { "if-none-match": "*" }, { "if-modified-since": MODIFIED }]) {
        const res = await call(new Request(URL_, { headers }), env, waited);
        assert.equal(res.status, 304, `${pass} ${JSON.stringify(headers)}`);
        assert.equal(res.headers.get("etag"), ETAG);
        assert.equal(res.headers.get("last-modified"), MODIFIED);
        assert.deepEqual(await bytes(res), []);
        if (pass === "miss") await Promise.all(waited.splice(0));
      }
    }
    const older = await call(new Request(URL_, { headers: { "if-modified-since": "Thu, 31 Dec 2026 20:03:00 GMT" } }), env);
    assert.equal(older.status, 200);
    const mismatch = await call(new Request(URL_, { headers: { "if-none-match": '"other"', "if-modified-since": MODIFIED } }), env);
    assert.equal(mismatch.status, 200, "the tag decides alone");
  });
});

test("no data from the relay is a 503 that is passed on and never kept; a relay that fails is a 502", async () => {
  await withCache(async (stored) => {
    const noData = environment(async () => new Response("The newest trip updates are 400 s old\n", { status: 503, headers: { "retry-after": "15" } }));
    const res = await call(new Request(URL_), noData);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "15");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(await res.text(), /400 s old/);
    assert.equal(stored.size, 0);
    const broken = await call(new Request(URL_), environment(async () => new Response("x", { status: 500 })));
    assert.equal(broken.status, 502);
    assert.equal(stored.size, 0);
  });
});

test("only GET and HEAD, and only with a relay", async () => {
  assert.equal((await call(new Request(URL_, { method: "POST" }), {})).status, 405);
  assert.equal((await call(new Request(URL_, { method: "POST" }), {})).headers.get("allow"), "GET, HEAD");
  assert.equal((await call(new Request(URL_), {})).status, 503);
});

test("it works where there is no edge cache (a preview, a test)", async () => {
  const saved = globalThis.caches;
  globalThis.caches = undefined;
  try {
    const res = await call(new Request(URL_), environment(async () => fromRelay()));
    assert.equal(res.status, 200);
    assert.deepEqual(await bytes(res), [...FILE]);
  } finally { globalThis.caches = saved; }
});
