// /live/plan: the iPhone app's trip-planning request, passed to the relay. Made-up places and addresses only.
import assert from "node:assert/strict";
import test from "node:test";
import { BODY_MAX, PERSON_HEADER, network, onRequest, personOf } from "../functions/live/plan.js";

const URL_ = "https://rtd-live-map.pages.dev/live/plan";
const BODY = JSON.stringify({ v: 1, from: { lat: 39.7527, lon: -105.0 }, to: { lat: 39.7475, lon: -104.9428 }, arriveBy: true, time: 1798760000, n: 3 });
const ANSWER = JSON.stringify({ v: 1, at: 1798750000, trips: [] });
const environment = (handler) => ({ LIVE_ROOM: { idFromName: (name) => ({ name }), get: (id) => ({ fetch: (request) => handler(request, id) }) } });
const post = (body = BODY, headers = {}) => new Request(URL_, { method: "POST", body, headers });
const ok = (status = 200, body = ANSWER, headers = {}) => new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

test("only POST is allowed: every other method is 405 JSON, with no CORS headers and no preflight", async () => {
  const env = environment(async () => ok());
  for (const method of ["GET", "PUT", "DELETE", "OPTIONS", "HEAD"]) {
    const res = await onRequest({ request: new Request(URL_, { method }), env });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("allow"), "POST");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    if (method !== "HEAD") assert.deepEqual(await res.json(), { v: 1, error: "method" });
  }
});

test("without the relay binding, or when it fails, the answer is 503 planner-unavailable", async () => {
  const expected = { v: 1, error: "planner-unavailable" };
  const none = await onRequest({ request: post(), env: {} });
  assert.equal(none.status, 503);
  assert.deepEqual(await none.json(), expected);
  assert.equal(none.headers.get("cache-control"), "no-store");
  for (const handler of [async () => { throw new Error("relay down"); }, () => { throw new Error("sync"); }]) {
    const res = await onRequest({ request: post(), env: environment(handler) });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), expected);
  }
  const brokenBinding = { LIVE_ROOM: { idFromName() { throw new Error("no"); }, get() {} } };
  assert.equal((await onRequest({ request: post(), env: brokenBinding })).status, 503);
});

test("a relay that does not have trip planning yet (or answers something else) reads as 503 planner-unavailable", async () => {
  for (const answer of [
    ok(404, JSON.stringify({ error: "Not found" })),
    ok(404, "Use the site"),
    ok(500, "oops"),
    ok(502, ANSWER),
    ok(200, "<html>nope</html>"),
    ok(200, JSON.stringify({ error: "Not found" })),
    ok(200, JSON.stringify({ v: 2, at: 1, trips: [] })),
    ok(200, JSON.stringify({ v: 1, at: 1 })),
    ok(400, JSON.stringify({ error: "x" })),
    ok(429, "busy"),
  ]) {
    const res = await onRequest({ request: post(), env: environment(async () => answer) });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { v: 1, error: "planner-unavailable" });
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("the body is capped at 1 KB, by its declared size and by what is read, and the relay is not asked", async () => {
  assert.equal(BODY_MAX, 1024);
  let asked = 0;
  const env = environment(async () => { asked++; return ok(); });
  const big = await onRequest({ request: post("x".repeat(1025)), env });
  assert.equal(big.status, 400);
  assert.deepEqual(await big.json(), { v: 1, error: "bad-request" });
  assert.equal((await onRequest({ request: post("x".repeat(5000), { "content-length": "10" }), env })).status, 400);
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new TextEncoder().encode("y".repeat(400))); } });
  assert.equal((await onRequest({ request: new Request(URL_, { method: "POST", body: stream, duplex: "half" }), env })).status, 400);
  assert.equal((await onRequest({ request: post(new Uint8Array([0xff, 0xfe])), env })).status, 400);
  assert.equal(asked, 0);
  assert.equal((await onRequest({ request: post("x".repeat(1024)), env })).status, 200);
  assert.equal(asked, 1);
});

test("the body goes to the relay object 'rtd' as it is, and the relay's answer comes back as it is, never cached", async () => {
  let seen, id, sentBody;
  const env = environment(async (request, objectId) => { seen = request; id = objectId; sentBody = await request.text(); return ok(); });
  const res = await onRequest({ request: new Request(`${URL_}?utm=1&lat=39.7`, { method: "POST", body: BODY, headers: { "content-type": "application/json" } }), env });
  assert.equal(id.name, "rtd");
  assert.equal(seen.method, "POST");
  assert.equal(seen.url, "https://live-room.internal/plan", "no query string goes on");
  assert.equal(sentBody, BODY);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), ANSWER);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("content-type"), /^application\/json/);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("the relay's own errors pass through with their status; a 429 keeps its Retry-After", async () => {
  const cases = [
    [400, { v: 1, error: "bad-request" }],
    [422, { v: 1, error: "outside-area" }],
    [429, { v: 1, error: "busy", retryAfter: 42 }, { "retry-after": "42" }],
    [503, { v: 1, error: "planner-unavailable" }],
  ];
  for (const [status, body, headers] of cases) {
    const res = await onRequest({ request: post(), env: environment(async () => ok(status, JSON.stringify(body), { "cache-control": "max-age=600", ...headers })) });
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), body);
    assert.equal(res.headers.get("cache-control"), "no-store", "the relay's cache header is not passed on");
    assert.equal(res.headers.get("retry-after"), headers?.["retry-after"] ?? null);
  }
});

test("only what this function sets reaches the relay: not the caller's headers, and a faked person header is replaced", async () => {
  let seen;
  const env = environment(async (request) => { seen = request; return ok(); });
  const sent = { "content-type": "text/plain", "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.9", [PERSON_HEADER]: "0000000000000000", authorization: "Bearer x", cookie: "a=b", "x-real-ip": "192.0.2.1" };
  await onRequest({ request: post(BODY, sent), env });
  const got = Object.fromEntries(seen.headers);
  assert.deepEqual(Object.keys(got).sort(), ["content-type", PERSON_HEADER].sort());
  assert.equal(got["content-type"], "application/json");
  assert.match(got[PERSON_HEADER], /^[0-9a-f]{16}$/);
  assert.notEqual(got[PERSON_HEADER], "0000000000000000");
  const everything = JSON.stringify([...seen.headers, seen.url, await seen.text()]);
  for (const ip of ["203.0.113.7", "198.51.100.9", "192.0.2.1"]) assert.ok(!everything.includes(ip), `${ip} reached the relay`);
  // No address, no person header: the relay counts the request as nobody's in particular and the overall limits still hold.
  await onRequest({ request: post(BODY, {}), env });
  assert.equal(seen.headers.get(PERSON_HEADER), null);
});

test("the same network is the same person, another is not, and the token changes with the day", async () => {
  const who = (ip, now) => personOf(post(BODY, { "cf-connecting-ip": ip }), now);
  const day1 = Date.UTC(2026, 11, 31, 12);
  const a = await who("203.0.113.7", day1);
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(await who("203.0.113.7", day1 + 3600_000), a);
  assert.notEqual(await who("203.0.113.8", day1), a);
  assert.notEqual(await who("203.0.113.7", day1 + 86400_000), a);
  // IPv6: every address in one /64 is one person.
  const v6 = await who("2001:db8:1:2:aaaa:bbbb:cccc:dddd", day1);
  assert.equal(await who("2001:DB8:1:2::1", day1), v6);
  assert.notEqual(await who("2001:db8:1:3::1", day1), v6);
});

test("network(): IPv4 as it is, IPv6 as its /64, including shortened and mapped forms", () => {
  assert.equal(network("203.0.113.7"), "203.0.113.7");
  assert.equal(network("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), "2001:0db8:0001:0002");
  assert.equal(network("2001:db8::1"), "2001:0db8:0000:0000");
  assert.equal(network("::1"), "0000:0000:0000:0000");
  assert.equal(network("::"), "0000:0000:0000:0000");
  assert.equal(network("2001:db8:1:2::"), "2001:0db8:0001:0002");
  assert.equal(network("::ffff:203.0.113.7"), "203.0.113.7");
});

test("nothing is logged", async () => {
  const names = ["log", "info", "warn", "error", "debug", "trace"];
  const real = Object.fromEntries(names.map((n) => [n, console[n]]));
  const lines = [];
  for (const n of names) console[n] = (...a) => lines.push(a);
  try {
    await onRequest({ request: post(BODY, { "cf-connecting-ip": "203.0.113.7" }), env: environment(async () => ok()) });
    await onRequest({ request: post(BODY), env: environment(async () => { throw new Error("39.7527 -105.0"); }) });
    await onRequest({ request: post("garbage".repeat(500)), env: {} });
  } finally {
    for (const n of names) console[n] = real[n];
  }
  assert.deepEqual(lines, []);
});
