// The iPhone app's trip-planning request, passed on to the Live relay, which asks RTD's trip planner and answers.
// This function only checks the method and the size, passes the body to the relay's object 'rtd' and the answer back, and
// tells the relay (never the other way round) which person is asking, as a daily-salted hash of the address so the
// relay can ration one person without ever seeing the address. Nothing from the request is logged or kept here; the
// answer is never cached. Same-origin pages do not use this, so there are no CORS headers and no preflight.
//
// Safe to deploy before or after the relay has it: a relay without trip planning answers something that is not the
// planner's shape (a 404), and that is turned into 503 planner-unavailable.

export const BODY_MAX = 1024;
export const PERSON_HEADER = "x-plan-person";
const PASS = new Set([200, 400, 422, 429, 503]);

const json = (body, status, headers = {}) =>
  new Response(JSON.stringify({ v: 1, ...body }), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const unavailable = () => json({ error: "planner-unavailable" }, 503);

// The request body as text, or null when it is over BODY_MAX bytes (declared, or actually read) or not UTF-8.
async function readCapped(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > BODY_MAX) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > BODY_MAX) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

// One person's network: an IPv4 address as it is, an IPv6 address as its /64 (one household or phone holds the whole range).
export function network(ip) {
  const mapped = ip.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  if (!ip.includes(":")) return ip;
  const halves = ip.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const groups = halves.length > 1 ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return groups.slice(0, 4).map((g) => g.toLowerCase().padStart(4, "0")).join(":");
}

// 16 hex characters, different each UTC day; the relay holds it for a minute.
export async function personOf(request, now = Date.now()) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return null;
  const salt = new Date(now).toISOString().slice(0, 10);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`plan|${salt}|${network(ip.trim())}`));
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return json({ error: "method" }, 405, { allow: "POST" });
  if (!env?.LIVE_ROOM) return unavailable();
  try {
    const text = await readCapped(request);
    if (text === null) return json({ error: "bad-request" }, 400);
    // Only what is set here reaches the relay: none of the caller's headers, and not its query string.
    const headers = { "content-type": "application/json" };
    const person = await personOf(request);
    if (person) headers[PERSON_HEADER] = person;
    const room = env.LIVE_ROOM.get(env.LIVE_ROOM.idFromName("rtd"));
    const upstream = await room.fetch(new Request("https://live-room.internal/plan", { method: "POST", headers, body: text }));
    if (!PASS.has(upstream.status)) return unavailable();
    const answer = await upstream.text();
    let parsed;
    try { parsed = JSON.parse(answer); } catch { return unavailable(); }
    // Only the planner's own shapes pass; anything else (an older relay's 404, an error page) is "unavailable".
    const shaped = parsed?.v === 1 && (upstream.status === 200 ? Array.isArray(parsed.trips) : typeof parsed.error === "string");
    if (!shaped) return unavailable();
    const headersOut = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    const retry = upstream.headers.get("retry-after");
    if (upstream.status === 429 && retry && /^\d{1,6}$/.test(retry)) headersOut["retry-after"] = retry;
    return new Response(answer, { status: upstream.status, headers: headersOut });
  } catch {
    return unavailable();
  }
}
