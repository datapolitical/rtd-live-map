// How the test addresses open the page (open-direct = A, open-routes = B).
//
//  1. Headers: the HTML must revalidate, the fingerprinted files must be immutable (both A and B).
//  2. Chromium (supports static routing):
//       A: no service worker is ever registered; reopen timings.
//       B: open once and let the worker install; then, three times, stop every worker over CDP
//          (ServiceWorker.stopAllWorkers), reopen, and require that the navigation was answered by the
//          "cache" route, that the worker was not started before the vehicles were drawn, and that the
//          page was controlled. Then with the network off the page must still open.
//  3. WebKit (Playwright's build): reports what that build actually has (addRoutes or not); nothing about
//     it is assumed, and nothing is claimed beyond what is read back.
// Usage: PREVIEW_URL=https://... node scripts/open-check.mjs [outDir]
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import { chromium, webkit } from "playwright";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const outDir = process.argv[2] || "open-results";
await mkdir(outDir, { recursive: true });
const report = { url, headers: {}, chromium: {}, webkit: {}, failures: [], notes: [] };
const fail = (text) => { report.failures.push(text); console.log(`::error::${text}`); };
const note = (text) => { report.notes.push(text); console.log(`::notice::${text}`); };
// Nothing here may hang a job for 20 minutes: slow steps are bounded and reported, and a watchdog ends the run.
const within = (promise, ms, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} took over ${ms / 1000} s`)), ms))]);
setTimeout(() => { console.log("::error::open-check ran over 10 minutes: stopping"); console.log(JSON.stringify(report)); process.exit(1); }, 10 * 60_000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Polls an async function in the page until it returns something truthy (evaluate awaits promises; waitForFunction may not).
const until = async (page, fn, timeout) => {
  const end = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn).catch(() => false)) return true;
    if (Date.now() > end) throw new Error(`timed out waiting for ${fn.toString().slice(0, 80)}`);
    await sleep(300);
  }
};

// ---- 1. Headers ---------------------------------------------------------------------------------
{
  const res = await fetch(url, { cache: "no-store" });
  const html = await res.text();
  const pick = (r) => ({ status: r.status, "cache-control": r.headers.get("cache-control"), etag: r.headers.get("etag"), "cf-cache-status": r.headers.get("cf-cache-status"), vary: r.headers.get("vary"), "content-encoding": r.headers.get("content-encoding") });
  report.headers.html = pick(res);
  if (!/no-cache|max-age=0|must-revalidate/i.test(res.headers.get("cache-control") || "")) fail(`HTML cache-control does not revalidate: ${res.headers.get("cache-control")}`);
  const refs = [...new Set([...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:m?js|css|woff2))"/g)].map((m) => m[1]))];
  report.headers.files = {};
  for (const ref of refs) {
    const r = await fetch(new URL(ref, url));
    report.headers.files[ref] = pick(r);
    if (r.status !== 200 || !/immutable/.test(r.headers.get("cache-control") || "") || !/max-age=\d{7,}/.test(r.headers.get("cache-control") || "")) fail(`${ref}: ${r.status} cache-control "${r.headers.get("cache-control")}" is not long-lived and immutable`);
  }
  if (!refs.length) fail("the page names no fingerprinted files");
  console.log("HTML headers", report.headers.html);
  console.log("fingerprinted files", Object.values(report.headers.files).slice(0, 3));
}

// ---- helpers ------------------------------------------------------------------------------------
const NAV = () => {
  const n = performance.getEntriesByType("navigation")[0];
  const get = (k) => (n && k in n ? n[k] : "missing");
  const origin = performance.timeOrigin;
  const mark = (name) => { const m = performance.getEntriesByName(name, "mark")[0]; return m ? m.startTime : null; };
  const assets = performance.getEntriesByType("resource").filter((r) => /\.[0-9a-f]{8}\.(m?js|css|woff2)$/.test(r.name));
  const by = {};
  for (const r of assets) { const k = r.workerFinalRouterSource === undefined ? "missing" : r.workerFinalRouterSource || "(empty)"; by[k] = (by[k] || 0) + 1; }
  return {
    openTest: window.__openTest || null,
    workerStart: get("workerStart"), workerRouterEvaluationStart: get("workerRouterEvaluationStart"), workerCacheLookupStart: get("workerCacheLookupStart"),
    workerMatchedRouterSource: get("workerMatchedRouterSource"), workerFinalRouterSource: get("workerFinalRouterSource"),
    responseStart: n ? n.responseStart : null, responseEnd: n ? n.responseEnd : null, transferSize: n ? n.transferSize : null,
    firstVehicle: mark("first-vehicles"), firstVehicleWall: mark("first-vehicles") == null ? null : origin + mark("first-vehicles"),
    controlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller), assetsByRouterSource: by, assetCount: assets.length
  };
};
const openPage = async (context, target = url) => {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  await page.goto(target, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__perf && window.__perf.firstVehicle != null, null, { timeout: 30_000 });
  page.errors = errors;
  return page;
};

// ---- 2. Chromium --------------------------------------------------------------------------------
// Chromium may start a worker in parallel with a static-routed navigation (a warm-up it does on its own, before any
// page script runs). The second pass turns that warm-up off, to tell it apart from the page starting the worker.
const WARMUP_OFF = "--disable-features=ServiceWorkerStaticRouterStartServiceWorker,ServiceWorkerAutoPreload";
async function chromiumPass(label, args, strict) {
const browser = await chromium.launch({ args });
report.chromium.version = browser.version();
const R = (report.chromium[label] = {});
try {
  const context = await browser.newContext({ viewport: { width: 402, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const swRequests = [];
  context.on("request", (r) => { if (/\/sw\.js(\?|$)/.test(r.url())) swRequests.push(Date.now()); });
  const first = await openPage(context);
  const mode = await first.evaluate(() => window.__openTest);
  R.mode = mode; report.chromium.mode = mode;
  const bar = await first.evaluate(() => document.getElementById("map-status").innerText.replace(/\s+/g, " "));
  R.bar = bar;
  if (!/^z\d+(\.\d)?[AB] · /.test(bar)) fail(`status bar does not start with the zoom and the A/B label: "${bar}"`);

  if (mode === "direct") {
    await sleep(3000);
    const regs = await first.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
    const controlled = await first.evaluate(() => !!navigator.serviceWorker.controller);
    R.registrations = regs;
    if (regs !== 0 || controlled) fail(`A registered or is controlled by a service worker (registrations ${regs}, controlled ${controlled})`);
    R.runs = [];
    for (let i = 0; i < 3; i++) {
      const p = await openPage(context);
      R.runs.push(await p.evaluate(NAV));
      await p.close();
    }
  } else if (mode === "routes") {
    // Let the worker install and fill its caches: it registers after the first vehicles are drawn.
    await until(first, async () => { const r = await navigator.serviceWorker.getRegistration(); return !!(r && r.active); }, 40_000);
    await until(first, async () => (await caches.keys()).some((k) => k.startsWith("pages-")) && !!(await (await caches.open("route-status")).match("/route-status")), 20_000);
    R.routeStatus = await first.evaluate(async () => (await (await (await caches.open("route-status")).match("/route-status")).text()));
    console.log("route status", R.routeStatus);
    if (!/"registered":true/.test(R.routeStatus)) fail(`the worker did not register its routes: ${R.routeStatus}`);
    await sleep(1500);
    await first.close();

    const cdpPage = await context.newPage();
    await cdpPage.goto("about:blank");
    const cdp = await context.newCDPSession(cdpPage);
    const events = [];
    cdp.on("ServiceWorker.workerVersionUpdated", (e) => { for (const v of e.versions) events.push({ at: Date.now(), status: v.runningStatus, version: v.versionId, script: v.scriptURL }); });
    await cdp.send("ServiceWorker.enable");
    await sleep(500);
    R.runs = [];
    for (let i = 0; i < 3; i++) {
      await cdp.send("ServiceWorker.stopAllWorkers");
      for (let t = 0; t < 40; t++) { // wait until the last report for every version says stopped
        const last = new Map();
        for (const e of events) last.set(e.version, e.status);
        if (last.size && [...last.values()].every((s) => s === "stopped")) break;
        await sleep(250);
      }
      const stoppedSeen = [...new Set(events.filter((e) => e.status === "stopped").map((e) => e.version))].length;
      events.length = 0;
      const page = await openPage(context);
      const nav = await page.evaluate(NAV);
      await sleep(3000); // does the worker start later (after the vehicles), and when
      const started = events.filter((e) => e.status === "starting" || e.status === "running");
      const run = { ...nav, versionsStopped: stoppedSeen, workerStartedAt: started.length ? started[0].at - nav.firstVehicleWall : null, pageErrors: page.errors };
      R.runs.push(run);
      console.log(`[${label}] run ${i + 1}`, JSON.stringify(run));
      if (nav.workerFinalRouterSource !== "cache") fail(`[${label}] run ${i + 1}: the page was not answered by the cache route (workerFinalRouterSource ${nav.workerFinalRouterSource}, matched ${nav.workerMatchedRouterSource})`);
      if (!nav.controlled) fail(`run ${i + 1}: the page was not controlled by the worker`);
      if (nav.assetCount === 0 || (nav.assetsByRouterSource.cache || 0) < nav.assetCount) note(`run ${i + 1}: fingerprinted files by router source ${JSON.stringify(nav.assetsByRouterSource)}`);
      if (started.length && started[0].at < nav.firstVehicleWall) (strict ? fail : note)(`[${label}] run ${i + 1}: the worker started ${Math.round(nav.firstVehicleWall - started[0].at)} ms before the vehicles were drawn (${started.map((e) => e.status).join(",")})`);
      if (!started.length && !events.length) note(`run ${i + 1}: the worker never started in the 3 s after the vehicles were drawn`);
      await page.close();
    }
    R.updateRequestsForSwJs = swRequests.length;

    // Network off for this one page (not the whole context: that also reaches the worker's own target): the page,
    // its files and its code must still come up from the caches.
    try {
      const page = await within(context.newPage(), 20_000, "opening a page");
      const net = await within(context.newCDPSession(page), 10_000, "attaching to the page");
      await within(net.send("Network.enable"), 10_000, "Network.enable");
      await within(net.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }), 10_000, "going offline");
      await within(page.goto(url, { waitUntil: "commit" }), 20_000, "the offline navigation");
      await page.waitForFunction(() => window.__perf !== undefined && /^[0-9a-f]{7}$/.test((document.getElementById("map-build") || {}).textContent || ""), null, { timeout: 15_000 });
      const nav = await page.evaluate(NAV);
      R.offline = { ...nav, title: await page.title() };
      console.log(`[${label}] offline`, JSON.stringify(R.offline));
      if (nav.workerFinalRouterSource !== "cache") fail(`[${label}] offline: workerFinalRouterSource is ${nav.workerFinalRouterSource}`);
      await within(page.close(), 10_000, "closing the offline page").catch(() => {});
    } catch (error) {
      fail(`[${label}] offline: the page did not open with the network off: ${error.message.split("\n")[0]}`);
    }
  } else fail(`unknown open test "${mode}"`);
  await within(context.close(), 15_000, "closing the context").catch(() => {});
} catch (error) {
  fail(`Chromium check (${label}): ${error.message.split("\n")[0]}`);
}
await within(browser.close(), 15_000, "closing Chromium").catch(() => {});
}
await chromiumPass("default", [], false);
await chromiumPass("warmup-off", [WARMUP_OFF], true);


// ---- 3. WebKit ----------------------------------------------------------------------------------
{
  const wk = await webkit.launch();
  report.webkit.version = wk.version();
  try {
    const context = await wk.newContext({ viewport: { width: 375, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const first = await openPage(context);
    report.webkit.bar = await first.evaluate(() => { const b = document.getElementById("map-status"); return { text: b.innerText.replace(/\s+/g, " "), scrollWidth: b.scrollWidth, clientWidth: b.clientWidth }; });
    if (report.webkit.bar.scrollWidth > report.webkit.bar.clientWidth) fail(`status bar is cut off at 375 px: ${JSON.stringify(report.webkit.bar)}`);
    await first.screenshot({ path: path.join(outDir, "webkit-bar-375.png"), clip: { x: 0, y: 760, width: 375, height: 40 } });
    const mode = await first.evaluate(() => window.__openTest);
    if (mode === "routes") {
      await until(first, async () => !!(await (await caches.open("route-status")).match("/route-status")), 40_000).catch(() => {});
      report.webkit.routeStatus = await first.evaluate(async () => ((await (await caches.open("route-status")).match("/route-status"))?.text() ?? "no route status written (the worker did not install within 40 s)"));
      await first.close();
      const second = await openPage(context);
      report.webkit.reopen = await second.evaluate(NAV);
      await second.close();
      note(`WebKit (${report.webkit.version}) route status: ${report.webkit.routeStatus}`);
    } else {
      report.webkit.reopen = (await (await openPage(context)).evaluate(NAV));
    }
    await context.close();
  } catch (error) {
    report.webkit.error = error.message.split("\n")[0];
    note(`WebKit check: ${report.webkit.error}`);
  }
  await within(wk.close(), 15_000, "closing WebKit").catch(() => {});
}

await writeFile(path.join(outDir, "results.json"), JSON.stringify(report, null, 2));
const lines = [`### Open test ${report.chromium.mode === "routes" ? "B (routes)" : "A (direct)"} - ${url}`, "", "```json", JSON.stringify({ headers: report.headers, chromium: report.chromium, webkit: report.webkit }, null, 1), "```", ""];
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));

if (report.failures.length) { console.log(`FAILED:\n${report.failures.join("\n")}`); process.exit(1); }
console.log("open check passed");
