// The relay's current full snapshot over plain HTTP, so the page can draw vehicles on its already-open
// HTTP/2 connection while the WebSocket is still shaking hands. Same bytes as the socket's first
// message on ?gz=1&all=1 (a gzip frame, or JSON when the browser cannot gunzip), with the relay's own
// seq and at inside it so the page can drop it if the socket's first message is newer.
//
// The answer is kept at the edge for a few seconds so a burst of page opens costs the relay one request;
// the browser is told never to keep it (and the service worker never touches /live/).

const EDGE_SECONDS = 3;

const json = (body, status, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

// The edge keeps it for EDGE_SECONDS; the browser must never keep it.
function forBrowser(res, edge) {
  const out = new Response(res.body, res);
  out.headers.set("cache-control", "no-store");
  out.headers.set("x-edge-cache", edge);
  return out;
}

export async function onRequest({ request, env, waitUntil }) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  if (!env.LIVE_ROOM) return json({ error: "The live relay is not set up" }, 503);
  const gz = new URL(request.url).searchParams.get("gz") === "1";
  const query = `${gz ? "gz=1&" : ""}all=1`; // only two shapes exist, so only two cache keys
  const key = new Request(`${new URL(request.url).origin}/live/snapshot?${query}`);
  const cache = globalThis.caches?.default;
  const hit = cache ? await cache.match(key) : undefined;
  if (hit) return forBrowser(hit, "HIT");

  const room = env.LIVE_ROOM.get(env.LIVE_ROOM.idFromName("rtd"));
  const upstream = await room.fetch(new Request(`https://live-room.internal/snapshot?${query}`));
  if (!upstream.ok) return json({ error: "No snapshot available" }, upstream.status === 404 ? 404 : 502);
  const body = await upstream.arrayBuffer();
  const headers = { "content-type": upstream.headers.get("content-type") || "application/octet-stream", "cache-control": `public, max-age=${EDGE_SECONDS}` };
  if (cache) {
    const put = cache.put(key, new Response(body, { headers }));
    if (waitUntil) waitUntil(put);
    else await put;
  }
  return forBrowser(new Response(body, { headers }), "MISS");
}
