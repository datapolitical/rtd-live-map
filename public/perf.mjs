// The ?perf=1 overlay: the page's timings and every file's Resource Timing, for a screenshot
// from a real phone. Loaded by map.js only when the address has ?perf; the normal page never fetches it.

const MARKS = [
  ["snapshot-http-start", "http snapshot start"], ["snapshot-http-done", "http snapshot done"], ["ws-start", "socket opened (start)"], ["ws-open", "socket open"], ["first-message", "first message received"],
  ["first-decoded", "first message decoded"], ["leaflet-ready", "Leaflet ready"], ["map-created", "map created"],
  ["snapshot-drawn", "last-seen snapshot drawn"], ["first-vehicles", "first vehicles drawn"], ["first-live-vehicles", "first live vehicles drawn"], ["first-tile", "first tile loaded"], ["tiles-loaded", "all visible tiles loaded"],
  ["font-ready", "font ready"]
];

const kb = (n) => (n ? `${(n / 1024).toFixed(1)}k` : "-");
const short = (name) => { try { const u = new URL(name); return (u.host === location.host ? "" : u.host.split(".")[0] + ": ") + u.pathname.replace(/^\/vendor\//, ""); } catch { return name; } };

function render() {
  const nav = performance.getEntriesByType("navigation")[0];
  const lines = [];
  const cold = new URLSearchParams(location.search).has("cold");
  const controlled = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  lines.push(cold ? "COLD (no SW, no snapshot)" : "WARM");
  lines.push(`service worker controlling this page: ${controlled ? "yes" : "no"}`);
  lines.push("TIMINGS (ms from navigation start)");
  if (nav) lines.push(`${"response end".padEnd(26)}${Math.round(nav.responseEnd)}   dom ready ${Math.round(nav.domContentLoadedEventEnd)}   load ${Math.round(nav.loadEventEnd)}`);
  for (const [name, label] of MARKS) {
    const m = performance.getEntriesByName(name, "mark")[0];
    lines.push(`${label.padEnd(26)}${m ? Math.round(m.startTime) : "-"}`);
  }
  const first = window.__early && window.__early.firstBytes;
  lines.push(`first frame ${kb(first)} (compressed)`);
  const log = window.__updateLog || [];
  if (log.length) {
    const last = log[log.length - 1];
    lines.push(`updates ${log.length}; last: decode ${last.decodeMs} ms, process ${last.processMs} ms, ${last.vehicles} vehicles, ${document.querySelectorAll(".leaflet-marker-icon").length} marker nodes`);
  }
  lines.push("");
  lines.push("FILES  start / dur / size / cache");
  const res = performance.getEntriesByType("resource").sort((a, b) => a.startTime - b.startTime);
  for (const r of res) {
    const size = r.transferSize || r.encodedBodySize || 0;
    const cache = r.transferSize === 0 && r.encodedBodySize > 0 ? "hit" : r.transferSize ? "net" : "?";
    lines.push(`${String(Math.round(r.startTime)).padStart(5)} ${String(Math.round(r.duration)).padStart(5)} ${kb(size).padStart(7)} ${cache.padEnd(3)} ${short(r.name)}`);
  }
  return lines.join("\n");
}

const box = document.createElement("pre");
box.id = "perf-overlay";
box.style.cssText = "position:fixed;left:0;right:0;bottom:0;max-height:55vh;overflow:auto;margin:0;padding:6px 8px;z-index:100000;background:rgba(0,0,0,.88);color:#8f8;font:10px/1.25 ui-monospace,Menlo,monospace;white-space:pre;-webkit-overflow-scrolling:touch";
document.body.append(box);
const draw = () => { box.textContent = render(); };
draw();
setInterval(draw, 1000);
window.__perfOverlay = draw;
