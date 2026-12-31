// RTD's TripUpdate feed (GTFS-realtime) at a stable address of ours: https://live.chrisfnicholson.com/live/gtfs-rt/TripUpdate.pb.
// A trip planner that reads RTD's feed (Transitous, which runs MOTIS) can read Denver's live times from here; RTD's own address
// now redirects twice, and that planner's proxy follows one.
//
// The relay (worker rtd-system-map-live, bound as LIVE_ROOM) answers with RTD's own file, byte for byte, as it last downloaded it
// for the map, so nothing is asked of RTD for this and nothing is added or left out. Its header time is the time of the data:
// Last-Modified is that time and the ETag changes only when RTD's file does. When the relay has nothing, or the newest copy is more
// than five minutes old by its own time, it answers 503 and so does this. Contract: DESIGN.md, "Live data: the TripUpdate feed for
// other apps", in the rtd-system-map repository.
//
// The answer is kept at the edge for EDGE_SECONDS, so however many ask, the relay is asked about four times a minute at most per
// Cloudflare location. A client that sends If-None-Match or If-Modified-Since gets a 304 when it already has the file.

const EDGE_SECONDS = 15;
const PATH = "/live/gtfs-rt/TripUpdate.pb";

const text = (body, status, headers = {}) =>
  new Response(`${body}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers } });

// RFC 9110 13.1.2 and 13.1.3: If-None-Match decides alone when present (weak comparison), else If-Modified-Since.
function notModified(request, etag, lastModified) {
  const none = request.headers.get("if-none-match");
  if (none !== null) return none.trim() === "*" || none.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);
  const since = Date.parse(request.headers.get("if-modified-since") ?? "");
  const modified = Date.parse(lastModified ?? "");
  return Number.isFinite(since) && Number.isFinite(modified) && modified <= since;
}

// What the client is sent: the file, a 304, or just the headers for a HEAD. `stored` holds the whole file.
function answer(request, stored) {
  const headers = new Headers(stored.headers);
  const etag = headers.get("etag");
  if (etag && notModified(request, etag, headers.get("last-modified"))) {
    headers.delete("content-type");
    headers.delete("content-length");
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : stored.body, { status: 200, headers });
}

export async function onRequest({ request, env, waitUntil }) {
  if (request.method !== "GET" && request.method !== "HEAD") return text("Method not allowed", 405, { allow: "GET, HEAD" });
  if (!env.LIVE_ROOM) return text("The live relay is not set up", 503, { "retry-after": "60" });
  const cache = globalThis.caches?.default;
  // One key for everyone: a plain GET of the address, whatever the client sent (conditional headers are answered here, not by the cache).
  const key = new Request(`${new URL(request.url).origin}${PATH}`);
  const hit = cache ? await cache.match(key) : undefined;
  if (hit) return answer(request, hit);

  const room = env.LIVE_ROOM.get(env.LIVE_ROOM.idFromName("rtd"));
  const upstream = await room.fetch(new Request("https://live-room.internal/gtfs-rt/TripUpdate.pb"));
  // Not a file: nothing is kept. The relay's 503 says why (nothing read yet, or the newest copy is too old) and is passed on.
  if (upstream.status === 503) return text((await upstream.text()).trim() || "No trip updates", 503, { "retry-after": upstream.headers.get("retry-after") || "15" });
  if (!upstream.ok) return text("The relay could not answer", 502);

  const body = await upstream.arrayBuffer();
  const headers = new Headers({ "content-type": upstream.headers.get("content-type") || "application/x-protobuf", "cache-control": `public, max-age=${EDGE_SECONDS}` });
  for (const name of ["etag", "last-modified"]) if (upstream.headers.get(name)) headers.set(name, upstream.headers.get(name));
  if (cache) {
    const put = cache.put(key, new Response(body, { headers }));
    if (waitUntil) waitUntil(put);
    else await put;
  }
  return answer(request, new Response(body, { headers }));
}
