// The page's WebSocket to the RTD system map's Live relay: one Durable Object
// (worker rtd-system-map-live, bound as LIVE_ROOM in wrangler.jsonc) that polls
// RTD for the whole network and serves every viewer, so this project has no
// poller and no RTD key of its own. Same shape as functions/live/stream.js in
// the rtd-system-map repo, which reaches the same object.

const json = (body, status, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export function onRequest({ request, env }) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return json({ error: "WebSocket upgrade required" }, 426, { Upgrade: "websocket" });
  // Browsers send Origin on a WebSocket handshake. Another site can't quietly
  // stream through this one's relay.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return json({ error: "Origin not allowed" }, 403);
  if (!env.LIVE_ROOM) return json({ error: "The live relay is not set up" }, 503);
  const room = env.LIVE_ROOM.get(env.LIVE_ROOM.idFromName("rtd"));
  // gz=1: the page can gunzip binary frames. all=1: also the vehicles with no trip,
  // with the relay's route guess for each. Nothing else is passed on.
  const incoming = new URL(request.url).searchParams;
  const params = new URLSearchParams();
  if (incoming.get("gz") === "1") params.set("gz", "1");
  if (incoming.get("all") === "1") params.set("all", "1");
  return room.fetch(new Request(`https://live-room.internal/stream${params.size ? `?${params}` : ""}`, request));
}
