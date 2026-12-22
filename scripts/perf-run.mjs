// Loads the deployed page in a real browser under throttling and records where the time goes.
//   Profiles (Chromium, CDP): none; fast 4G (9 Mbps, 85 ms RTT); slow 4G (1.6 Mbps, 150 ms RTT, CPU 4x slower).
//   WebKit unthrottled at 402 wide. Each profile: RUNS cold loads (new context, empty cache), each followed by a
//   warm repeat load in the same context. Then one long run per profile that stays open to watch relay updates.
// Whether CDP throttling also slows WebSocket frames is not guaranteed (see docs/perf-baseline.md);
// HTML, JS, CSS, fonts and tiles are throttled.
// Usage: PREVIEW_URL=https://... node scripts/perf-run.mjs [outDir]    (RUNS=7 HOLD_S=75 to change)
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { chromium, webkit } from "playwright";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to measure."); process.exit(0); }
const outDir = process.argv[2] || "perf-results";
const RUNS = Number(process.env.RUNS || 7);
const HOLD_S = Number(process.env.HOLD_S || 75);
const target = new URL(url); target.searchParams.set("perfrun", "1"); // distinct from real traffic in logs only
await mkdir(outDir, { recursive: true });

// One real first message from the relay (gzip frame, as the page asks), for the mocked-snapshot profiles.
async function captureFrame() {
  try {
    const ws = new WebSocket(`${target.origin.replace(/^http/, "ws")}/live/stream?gz=1&all=1`, { headers: { Origin: target.origin } });
    ws.binaryType = "arraybuffer";
    return await new Promise((resolve) => { const t = setTimeout(() => resolve(null), 20_000); ws.onmessage = (e) => { clearTimeout(t); try { ws.close(); } catch {} resolve(Buffer.from(e.data)); }; ws.onerror = () => resolve(null); });
  } catch { return null; }
}
const capturedFrame = await captureFrame();
// The page does not draw a snapshot whose vehicle data is old (180 s), and a mocked answer is served minutes after it was
// captured: serve the same frame with its vehicle time set to now, as the relay would stamp a fresh one.
function frameStampedNow(frame) {
  try {
    const message = JSON.parse(gunzipSync(frame).toString("utf8"));
    if (message?.vehicles) message.vehicles.at = Math.floor(Date.now() / 1000);
    return gzipSync(Buffer.from(JSON.stringify(message)));
  } catch { return frame; }
}

const PROFILES = [
  { id: "chromium-none", engine: "chromium", label: "Chromium, no throttle" },
  { id: "chromium-fast4g", engine: "chromium", label: "Chromium, fast 4G (9 Mbps, 85 ms RTT)", net: { latency: 85, down: 9e6 / 8, up: 9e6 / 8 } },
  { id: "chromium-slow4g", engine: "chromium", label: "Chromium, slow 4G (1.6 Mbps, 150 ms RTT, CPU 4x)", net: { latency: 150, down: 1.6e6 / 8, up: 0.75e6 / 8 }, cpu: 4 },
  { id: "webkit-none", engine: "webkit", label: "WebKit 402 wide, no throttle" },
  // The page's HTTP-snapshot path before the relay serves /live/snapshot: the answer is a real socket frame captured
  // once and handed to the page by the test harness, so this shows the page code path (draw from HTTP first), not network time.
  { id: "webkit-mock-snapshot", engine: "webkit", label: "WebKit 402 wide, no throttle, /live/snapshot mocked with a captured frame", mockSnapshot: true },
  { id: "chromium-slow4g-mock-snapshot", engine: "chromium", label: "Chromium, slow 4G, /live/snapshot mocked with a captured frame", net: { latency: 150, down: 1.6e6 / 8, up: 0.75e6 / 8 }, cpu: 4, mockSnapshot: true }
];
const MARKS = ["snapshot-http-start", "snapshot-http-done", "ws-start", "ws-open", "first-message", "first-decoded", "leaflet-ready", "map-created", "snapshot-drawn", "first-vehicles", "first-live-vehicles", "first-tile", "tiles-loaded", "font-ready"];
const METRICS = [...MARKS, "responseEnd", "domContentLoaded", "load"];

const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const worst = (a) => { const s = a.filter((x) => x != null); return s.length ? Math.max(...s) : null; };
const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

const initScript = () => {
  window.__lt = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true }); } catch {}
};

async function collect(page) {
  return page.evaluate(() => {
    const marks = {};
    for (const m of performance.getEntriesByType("mark")) if (!(m.name in marks)) marks[m.name] = Math.round(m.startTime * 10) / 10;
    const nav = performance.getEntriesByType("navigation")[0];
    const res = performance.getEntriesByType("resource").map((r) => ({
      name: r.name.replace(location.origin, ""), type: r.initiatorType, start: Math.round(r.startTime), requestStart: r.requestStart ? Math.round(r.requestStart) : null,
      ttfb: r.responseStart && r.requestStart ? Math.round(r.responseStart - r.requestStart) : null,
      download: r.responseStart ? Math.round(r.responseEnd - r.responseStart) : null, end: Math.round(r.responseEnd), duration: Math.round(r.duration),
      size: r.transferSize, body: r.encodedBodySize, decoded: r.decodedBodySize, cached: r.transferSize === 0 && r.encodedBodySize > 0, protocol: r.nextHopProtocol
    }));
    return {
      marks, res, lt: window.__lt || [], updates: window.__updateLog || [],
      nav: nav ? { workerStart: Math.round(nav.workerStart), fetchStart: Math.round(nav.fetchStart), responseEnd: Math.round(nav.responseEnd), ttfb: Math.round(nav.responseStart), domContentLoaded: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), size: nav.transferSize, body: nav.encodedBodySize } : null,
      markerNodes: document.querySelectorAll(".leaflet-marker-icon").length, badges: document.querySelectorAll(".vehicle-badge").length, domNodes: document.getElementsByTagName("*").length,
      tileImgs: document.querySelectorAll("img.leaflet-tile").length
    };
  });
}

async function openPage(browser, prof, ctxOpts) {
  const context = await browser.newContext(ctxOpts);
  if (prof.mockSnapshot && capturedFrame) await context.route("**/live/snapshot*", (route) => route.fulfill({ status: 200, contentType: "application/octet-stream", headers: { "cache-control": "no-store" }, body: frameStampedNow(capturedFrame) }));
  const page = await context.newPage();
  await page.addInitScript(initScript);
  let cdp = null;
  if (prof.engine === "chromium") {
    cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    if (prof.net) await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: prof.net.latency, downloadThroughput: prof.net.down, uploadThroughput: prof.net.up });
    if (prof.cpu) await cdp.send("Emulation.setCPUThrottlingRate", { rate: prof.cpu });
    await cdp.send("Performance.enable");
  }
  return { context, page, cdp };
}

async function load(page, extra = {}) {
  await page.goto(target.href, { waitUntil: "commit" });
  // wait for vehicles, then for the tiles of the first view
  await page.waitForFunction(() => performance.getEntriesByName("first-vehicles").length > 0, null, { timeout: 120_000, polling: 100 });
  await page.waitForFunction(() => performance.getEntriesByName("tiles-loaded").length > 0, null, { timeout: 60_000, polling: 100 }).catch(() => {});
  await page.waitForFunction(() => performance.getEntriesByName("first-live-vehicles").length > 0, null, { timeout: 30_000, polling: 100 }).catch(() => {});
  await page.waitForTimeout(extra.settleMs ?? 1500);
  const result = await collect(page);
  result.swControlled = await page.evaluate(() => !!navigator.serviceWorker?.controller).catch(() => false);
  return result;
}

const viewport = { width: 402, height: 800 };
const ctxOpts = { viewport, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const all = {};

for (const prof of PROFILES) {
  const browser = await (prof.engine === "chromium" ? chromium : webkit).launch();
  const cold = [], warm = [], errors = [];
  for (let i = 0; i < RUNS; i++) {
    const { context, page } = await openPage(browser, prof, ctxOpts);
    page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 200)));
    try {
      cold.push(await load(page));
      if (i === 0) await page.screenshot({ path: path.join(outDir, `${prof.id}-cold.png`) });
      // The saved copy is off by default, so a return visit relies on the browser's own cache; if a helper was turned on, wait for it.
      await page.evaluate(async () => { if (navigator.serviceWorker && await navigator.serviceWorker.getRegistration()) await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 15000))]); }).catch(() => {});
      warm.push(await load(page)); // same context: the browser's HTTP cache is in place
    } catch (e) { errors.push(`run ${i}: ${e.message.split("\n")[0]}`); await page.screenshot({ path: path.join(outDir, `${prof.id}-fail-${i}.png`) }).catch(() => {}); }
    await context.close();
  }
  // Long run: stay open, count updates, long tasks and main-thread time (Chromium only for CDP metrics).
  let runtime = null;
  {
    const { context, page, cdp } = await openPage(browser, prof, ctxOpts);
    try {
      await load(page, { settleMs: 500 });
      const m0 = cdp ? await cdp.send("Performance.getMetrics") : null;
      const t0 = Date.now();
      const u0 = await page.evaluate(() => (window.__updateLog || []).length);
      const lt0 = await page.evaluate(() => window.__lt.length);
      await page.waitForTimeout(HOLD_S * 1000);
      const secs = (Date.now() - t0) / 1000;
      const d = await collect(page);
      const m1 = cdp ? await cdp.send("Performance.getMetrics") : null;
      const get = (m, n) => m?.metrics.find((x) => x.name === n)?.value ?? null;
      const delta = (n) => (m0 && m1 ? r1((get(m1, n) - get(m0, n)) * 1000) : null);
      const ups = d.updates.slice(u0);
      runtime = {
        holdSeconds: secs, updatesInWindow: ups.length, updateRows: d.updates,
        processMsMedian: median(ups.map((u) => u.processMs)), processMsWorst: worst(ups.map((u) => u.processMs)),
        decodeMsMedian: median(ups.map((u) => u.decodeMs)), decodeMsWorst: worst(ups.map((u) => u.decodeMs)),
        longTasksInWindow: d.lt.slice(lt0).length, longTaskMsTotal: d.lt.slice(lt0).reduce((a, x) => a + x[1], 0), longTaskWorstMs: worst(d.lt.slice(lt0).map((x) => x[1])), longTasksAll: d.lt,
        mainThreadMs: { task: delta("TaskDuration"), script: delta("ScriptDuration"), layout: delta("LayoutDuration"), style: delta("RecalcStyleDuration") },
        mainThreadMsPerUpdate: m0 && ups.length ? r1(delta("TaskDuration") / ups.length) : null,
        markerNodes: d.markerNodes, badges: d.badges, domNodes: d.domNodes, vehiclesInLastUpdate: d.updates.at(-1)?.vehicles ?? null
      };
    } catch (e) { errors.push(`runtime: ${e.message.split("\n")[0]}`); }
    await context.close();
  }
  await browser.close();

  const summary = {};
  for (const [which, runs] of [["cold", cold], ["warm", warm]]) {
    summary[which] = {};
    for (const k of METRICS) {
      const v = runs.map((r) => (k in r.marks ? r.marks[k] : k === "responseEnd" ? r.nav?.responseEnd : k === "domContentLoaded" ? r.nav?.domContentLoaded : k === "load" ? r.nav?.load : null));
      summary[which][k] = { median: r1(median(v)), worst: r1(worst(v)), all: v.map(r1) };
    }
    summary[which].swControlled = runs.filter((r) => r.swControlled).length;
    summary[which].bytes = { median: median(runs.map((r) => r.res.reduce((a, x) => a + (x.size || 0), 0) + (r.nav?.size || 0))), requests: median(runs.map((r) => r.res.length + 1)) };
  }
  all[prof.id] = { profile: prof, runs: { cold: cold.length, warm: warm.length }, errors, summary, runtime, coldRuns: cold, warmRuns: warm };
  console.log(`${prof.id}: ${cold.length} cold, ${warm.length} warm, first-vehicles cold median ${summary.cold["first-vehicles"].median} worst ${summary.cold["first-vehicles"].worst}; errors ${errors.length}`);
}

// The ?perf=1 overlay: confirm it draws on both engines and keep a screenshot.
for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  try {
    const b = await engine.launch();
    const c = await b.newContext({ ...ctxOpts, deviceScaleFactor: 3 });
    const pg = await c.newPage();
    const u = new URL(url); u.searchParams.set("perf", "1");
    await pg.goto(u.href, { waitUntil: "commit" });
    await pg.waitForFunction(() => performance.getEntriesByName("tiles-loaded").length > 0 && document.getElementById("perf-overlay"), null, { timeout: 30_000 });
    await pg.waitForTimeout(1500);
    all[`overlay-${name}`] = { text: await pg.evaluate(() => document.getElementById("perf-overlay").textContent) };
    await pg.screenshot({ path: path.join(outDir, `overlay-${name}.png`) });
    await b.close();
  } catch (e) { all[`overlay-${name}`] = { error: e.message.split("\n")[0] }; }
}

// One Chromium performance trace: cold, slow 4G.
try {
  const prof = PROFILES[2];
  const browser = await chromium.launch();
  const { context, page } = await openPage(browser, prof, ctxOpts);
  await browser.startTracing(page, { path: path.join(outDir, "trace-cold-slow4g.json"), screenshots: true, categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink.user_timing", "v8.execute", "loading", "latencyInfo"] });
  await load(page, { settleMs: 500 });
  await browser.stopTracing();
  await context.close(); await browser.close();
} catch (e) { console.log(`trace failed: ${e.message.split("\n")[0]}`); }

// Main-thread time by event in the trace (inclusive: nested events are counted in their parents too).
let traceSummary = null;
try {
  const { readFile } = await import("node:fs/promises");
  const tr = JSON.parse(await readFile(path.join(outDir, "trace-cold-slow4g.json"), "utf8"));
  const events = tr.traceEvents || tr;
  const mainTids = new Set(events.filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain").map((e) => `${e.pid}:${e.tid}`));
  const sums = {};
  for (const e of events) if (e.ph === "X" && mainTids.has(`${e.pid}:${e.tid}`) && e.dur) sums[e.name] = (sums[e.name] || 0) + e.dur / 1000;
  traceSummary = Object.fromEntries(["RunTask", "ParseHTML", "EvaluateScript", "v8.compile", "v8.compileModule", "FunctionCall", "UpdateLayoutTree", "Layout", "PrePaint", "Paint", "Layerize", "Commit", "ImageDecodeTask", "ResourceFinish"].filter((k) => sums[k]).map((k) => [k, Math.round(sums[k])]));
} catch (e) { traceSummary = { error: e.message }; }
all.traceSummaryMs = traceSummary;
await writeFile(path.join(outDir, "results.json"), JSON.stringify({ url: target.origin, runs: RUNS, at: new Date().toISOString(), profiles: all }, null, 2));

// --- Waterfalls and tables (markdown) ---------------------------------------------
const f = (n) => (n == null ? "-" : String(Math.round(n)));
const kb = (n) => (n == null ? "-" : n === 0 ? "0" : (n / 1024).toFixed(1));
let md = `# Perf run (generated)\n\n${target.origin}, ${RUNS} cold + ${RUNS} warm loads per profile, viewport 402x800 @2x, mobile emulation.\n\n`;
md += "## Milestones, ms from navigation start (median / worst)\n\n";
for (const which of ["cold", "warm"]) {
  md += `### ${which}\n\n| milestone | ${PROFILES.map((p) => p.id).join(" | ")} |\n|---|${PROFILES.map(() => "---").join("|")}|\n`;
  for (const k of METRICS) md += `| ${k} | ${PROFILES.map((p) => { const s = all[p.id]?.summary[which][k]; return s ? `${f(s.median)} / ${f(s.worst)}` : "-"; }).join(" | ")} |\n`;
  md += `| loads controlled by the offline helper | ${PROFILES.map((p) => `${all[p.id]?.summary[which].swControlled}/${all[p.id].runs[which]}`).join(" | ")} |\n`;
  md += `| transferred KB | ${PROFILES.map((p) => { const s = all[p.id]?.summary[which].bytes; return s ? `${kb(s.median)} (${s.requests} req)` : "-"; }).join(" | ")} |\n\n`;
}
md += "## Page HTML under the offline helper (warm loads), ms from navigation start, median across runs\n\n| profile | controlled | workerStart | responseStart | responseEnd (HTML done) |\n|---|---|---|---|---|\n";
for (const p of PROFILES) {
  const w = all[p.id]?.warmRuns || [];
  md += `| ${p.id} | ${all[p.id]?.summary.warm.swControlled}/${w.length} | ${f(median(w.map((r) => r.nav?.workerStart)))} | ${f(median(w.map((r) => r.nav?.ttfb)))} | ${f(median(w.map((r) => r.nav?.responseEnd)))} |\n`;
}
md += "\n";
for (const p of PROFILES) {
  const a = all[p.id];
  const runs = a.coldRuns.filter((r) => r.marks["first-vehicles"] != null);
  if (!runs.length) continue;
  const order = runs.map((r, i) => [r.marks["first-vehicles"], i]).sort((x, y) => x[0] - y[0]);
  const med = runs[order[Math.floor(order.length / 2)][1]];
  md += `## Waterfall: ${p.label}, cold, median run (first vehicles at ${f(med.marks["first-vehicles"])} ms)\n\n| start | TTFB | download | end | size KB | file |\n|---:|---:|---:|---:|---:|---|\n`;
  md += `| 0 | ${f(med.nav?.ttfb)} | ${f(med.nav?.responseEnd - med.nav?.ttfb)} | ${f(med.nav?.responseEnd)} | ${kb(med.nav?.size)} | / (document) |\n`;
  for (const r of [...med.res].sort((x, y) => x.start - y.start)) md += `| ${f(r.start)} | ${f(r.ttfb)} | ${f(r.download)} | ${f(r.end)} | ${kb(r.size)} | ${r.name.length > 70 ? r.name.slice(0, 70) + "..." : r.name} |\n`;
  md += `\nMarks: ${MARKS.map((k) => `${k} ${f(med.marks[k])}`).join(", ")}\n\n`;
  // critical path: what the first-vehicles moment was waiting on
  const m = med.marks, scripts = med.res.filter((r) => /\.(m?js)$/.test(r.name.split("?")[0]) && r.end <= (m["leaflet-ready"] ?? 1e9) + 5);
  const lastScript = scripts.sort((x, y) => y.end - x.end)[0];
  {
    const wruns = a.warmRuns.filter((r) => r.marks["first-vehicles"] != null);
    if (wruns.length) {
      const wo = wruns.map((r, i) => [r.marks["first-vehicles"], i]).sort((x, y) => x[0] - y[0]);
      const w = wruns[wo[Math.floor(wo.length / 2)][1]];
      md += `Warm median run (first vehicles at ${f(w.marks["first-vehicles"])} ms): ${w.res.length + 1} requests, ${w.res.filter((r) => r.cached).length} from cache, ${w.res.filter((r) => !r.cached && r.size > 0 && !/tile\.openstreetmap/.test(r.name)).length} own-origin files revalidated over the network.\n\n| start | TTFB | download | end | size KB | file |\n|---:|---:|---:|---:|---:|---|\n| 0 | ${f(w.nav?.ttfb)} | ${f(w.nav?.responseEnd - w.nav?.ttfb)} | ${f(w.nav?.responseEnd)} | ${kb(w.nav?.size)} | / (document) |\n`;
      for (const r of [...w.res].filter((x) => !/tile\.openstreetmap/.test(x.name)).sort((x, y) => x.start - y.start)) md += `| ${f(r.start)} | ${f(r.ttfb)} | ${f(r.download)} | ${f(r.end)} | ${kb(r.size)}${r.cached ? " (cache)" : ""} | ${r.name} |\n`;
      md += "\n";
    }
  }
  const arrived = m["first-message"] ?? 1e9, pageReady = m["map-created"] ?? 1e9;
  const gate = Math.max(arrived, pageReady);
  md += `Critical path to vehicles on screen (the frame is decoded only after map.js adopts the socket, so the page code gates it): document ends ${f(med.nav?.responseEnd)}; last script before the map code ran: ${lastScript ? `${lastScript.name} ends ${f(lastScript.end)}` : "-"}; Leaflet ready ${f(m["leaflet-ready"])}, map created ${f(m["map-created"])}; first frame arrived ${f(m["first-message"])}, decoded ${f(m["first-decoded"])}; vehicles drawn ${f(m["first-vehicles"])}. Gate: ${arrived > pageReady ? "the relay's first frame arriving" : "the page code (scripts downloaded and run, map created)"}; from the gate to vehicles drawn ${f(m["first-vehicles"] - gate)} ms (decode + draw). Tiles start ${f(med.res.filter((r) => /tile\.openstreetmap/.test(r.name)).map((r) => r.start).sort((x, y) => x - y)[0])} ms and the last lands ${f(m["tiles-loaded"])} ms.\n\n`;
  const rt = a.runtime;
  if (rt) md += `Runtime over ${f(rt.holdSeconds)} s: ${rt.updatesInWindow} updates; process ms median ${rt.processMsMedian} worst ${rt.processMsWorst}; decode ms median ${rt.decodeMsMedian} worst ${rt.decodeMsWorst}; long tasks ${rt.longTasksInWindow} (total ${f(rt.longTaskMsTotal)} ms, worst ${f(rt.longTaskWorstMs)}); main thread ms in window ${JSON.stringify(rt.mainThreadMs)}, per update ${rt.mainThreadMsPerUpdate}; marker nodes ${rt.markerNodes}, badges ${rt.badges}, DOM nodes ${rt.domNodes}.\n\n`;
  if (a.errors.length) md += `Errors: ${a.errors.slice(0, 5).join(" | ")}\n\n`;
}
md += `## Chromium trace, cold slow 4G: main-thread ms by event (inclusive)\n\n${JSON.stringify(traceSummary)}\n\n`;
for (const k of ["overlay-chromium", "overlay-webkit"]) md += `${k}: ${all[k]?.error ? "FAILED " + all[k].error : "drew " + all[k].text.split("\n").length + " lines"}\n\n`;
await writeFile(path.join(outDir, "results.md"), md);
console.log(md);
