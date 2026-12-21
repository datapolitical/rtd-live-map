// Network-only measurements: no browser. Run from anywhere with Node 22 (or 20 with --experimental-websocket).
//   - plain request RTT, the colo that served the page (cf-ray suffix, /cdn-cgi/trace)
//   - the WebSocket upgrade's response headers, connect time, time to the first frame, its size gzipped and decoded
//   - every later frame for SECONDS (default 120): size, kind, how many vehicles it carries (all of them, or only changes)
//   - OSM tile fetch times from tile.openstreetmap.org and the a/b/c subdomains
// Usage: node scripts/perf-net.mjs https://rtd-live-map.pages.dev [seconds] [out.json]
import https from "node:https";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const base = process.argv[2] || process.env.PREVIEW_URL;
const seconds = Number(process.argv[3] || 120);
const outFile = process.argv[4];
if (!base) { console.log("No URL."); process.exit(0); }
const host = new URL(base).host;
const out = { base, at: new Date().toISOString() };
const ms = (t) => Math.round((performance.now() - t) * 10) / 10;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// 1. Plain requests and the colo.
{
  const rtts = []; let ray = null;
  for (let i = 0; i < 8; i++) { const t = performance.now(); const r = await fetch(`${base}/manifest.json?x=${i}`, { headers: { "cache-control": "no-cache" } }); await r.arrayBuffer(); rtts.push(ms(t)); ray = r.headers.get("cf-ray"); }
  out.page = { cfRay: ray, colo: ray?.split("-").pop(), firstRequestMs: rtts[0], warmRttsMs: rtts.slice(1), warmMedianMs: median(rtts.slice(1)) };
  try { const r = await fetch(`https://${host}/cdn-cgi/trace`); const text = await r.text(); out.page.trace = Object.fromEntries(text.trim().split("\n").map((l) => l.split("="))); } catch (e) { out.page.trace = String(e.message); }
}

// 2. The upgrade request's headers (what the relay exposes), read with a raw request.
await new Promise((resolve) => {
  const req = https.request({ host, path: "/live/stream?gz=1&all=1", headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" } });
  const t = performance.now();
  req.on("upgrade", (res, socket) => { out.upgrade = { status: res.statusCode, ms: ms(t), headers: res.headers }; socket.destroy(); resolve(); });
  req.on("response", (res) => { out.upgrade = { status: res.statusCode, ms: ms(t), headers: res.headers }; res.resume(); resolve(); });
  req.on("error", (e) => { out.upgrade = { error: e.message }; resolve(); });
  req.end();
});

// 2b. Where does the Durable Object run? Both requests below open a fresh connection (TCP + TLS) to the same edge;
// the upgrade then also makes the edge call the Durable Object before it answers 101. The difference between the
// two medians is the edge-to-object hop plus the object's own accept time.
{
  const one = (extra) => new Promise((resolve) => {
    const t = performance.now();
    const req = https.request({ host, path: extra.path, agent: false, headers: extra.headers });
    req.on("upgrade", (res, socket) => { const d = ms(t); socket.destroy(); resolve({ ms: d, ray: res.headers["cf-ray"] }); });
    req.on("response", (res) => { res.resume(); res.on("end", () => resolve({ ms: ms(t), ray: res.headers["cf-ray"] })); });
    req.on("error", () => resolve({ ms: null }));
    req.end();
  });
  const plain = [], upg = []; let rays = new Set();
  for (let i = 0; i < 12; i++) {
    const a = await one({ path: `/manifest.json?y=${i}`, headers: {} }); plain.push(a.ms);
    const b = await one({ path: "/live/stream?gz=1&all=1", headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" } }); upg.push(b.ms);
    if (a.ray) rays.add(a.ray.split("-").pop()); if (b.ray) rays.add(b.ray.split("-").pop());
  }
  out.objectHop = { freshPlainMs: plain, freshUpgradeMs: upg, plainMedianMs: median(plain.filter(Boolean)), upgradeMedianMs: median(upg.filter(Boolean)), differenceMs: Math.round((median(upg.filter(Boolean)) - median(plain.filter(Boolean))) * 10) / 10, colos: [...rays] };
}

// 3. The socket, for `seconds`.
await new Promise((resolve) => {
  const u = new URL("/live/stream?gz=1&all=1", base); u.protocol = "wss:";
  const t0 = performance.now();
  const ws = new WebSocket(u);
  ws.binaryType = "arraybuffer";
  const frames = [];
  out.socket = { frames };
  ws.onopen = () => { out.socket.openMs = ms(t0); };
  ws.onerror = (e) => { out.socket.error = String(e.message || "error"); };
  ws.onmessage = (m) => {
    const t = ms(t0);
    const raw = typeof m.data === "string" ? Buffer.from(m.data) : Buffer.from(m.data);
    let text; const gz = typeof m.data !== "string";
    try { text = gz ? gunzipSync(raw).toString() : raw.toString(); } catch { text = raw.toString(); }
    const d0 = performance.now(); const j = JSON.parse(text); const parseMs = ms(d0);
    frames.push({ t, wireBytes: raw.length, jsonBytes: text.length, kind: j.kind || j.type, seq: j.seq, vehicles: j.vehicles?.list?.length ?? null, changed: j.changed?.length ?? null, seen: j.seen?.length ?? null, gone: j.gone?.length ?? null, routes: j.routes ? Object.keys(j.routes).length : null, parseMs });
  };
  setTimeout(() => { try { ws.close(); } catch {} resolve(); }, seconds * 1000);
});
{
  const f = out.socket.frames;
  out.socket.firstFrameMs = f[0]?.t ?? null;
  out.socket.firstFrameAfterOpenMs = f[0] ? Math.round((f[0].t - out.socket.openMs) * 10) / 10 : null;
  const snaps = f.filter((x) => x.kind === "snapshot"), ups = f.filter((x) => x.kind === "update"), ticks = f.filter((x) => x.kind === "tick");
  out.socket.summary = { frames: f.length, snapshots: snaps.length, updates: ups.length, ticks: ticks.length, updateWireMedian: median(ups.map((x) => x.wireBytes)), updateJsonMedian: median(ups.map((x) => x.jsonBytes)), tickWireMedian: median(ticks.map((x) => x.wireBytes)), snapshotWire: snaps[0]?.wireBytes, snapshotJson: snaps[0]?.jsonBytes, vehiclesInSnapshot: snaps[0]?.vehicles, changedMedian: median(ups.map((x) => x.changed ?? 0)) };
}

// 4. Tiles: one z13 tile over Denver from each host, 5 times each (the first includes DNS and TLS).
{
  out.tiles = {};
  for (const h of ["tile.openstreetmap.org", "a.tile.openstreetmap.org", "b.tile.openstreetmap.org", "c.tile.openstreetmap.org"]) {
    const times = []; let info = null;
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      try {
        const r = await fetch(`https://${h}/13/1707/3105.png?perf=${Date.now()}${i}`, { headers: { "user-agent": "rtd-live-map-perf-baseline (measurement, 20 requests)" } });
        const b = await r.arrayBuffer(); times.push(ms(t));
        info = { status: r.status, bytes: b.byteLength, cache: r.headers.get("x-cache"), via: r.headers.get("via"), age: r.headers.get("age"), cacheControl: r.headers.get("cache-control"), server: r.headers.get("server") };
      } catch (e) { times.push(null); info = { error: e.message }; }
    }
    out.tiles[h] = { firstMs: times[0], laterMs: times.slice(1), laterMedianMs: median(times.slice(1).filter((x) => x != null)), ...info };
  }
}
console.log(JSON.stringify({ ...out, socket: { ...out.socket, frames: undefined, framesShown: out.socket.frames.length } }, null, 1));
if (outFile) await mkdir(path.dirname(outFile), { recursive: true });
if (outFile) await writeFile(outFile, JSON.stringify(out, null, 2));
process.exit(0);
