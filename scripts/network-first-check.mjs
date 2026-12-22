// The page opens from the network first; the saved copy is the fallback (public/sw.js, static routing). Run in a real
// browser against a deployed preview. Usage: PREVIEW_URL=https://... [MAIN_URL=https://...] node scripts/network-first-check.mjs chromium|webkit [outDir]
//
// Cases (each in a fresh browser context):
//   online            the page comes from the network (no saved-copy marker), at the build the site serves
//   no connection     the saved page opens, the same build, every file it names loads, and it starts in slow mode
//   stalled network   (Chromium only: it needs the DevTools protocol) a page that takes 6 s opens as the saved page after the
//                     short wait, and the late network page does not replace it; nothing unsaved is fetched before the first vehicles
//   switch off        the gear menu's switch removes the worker and its caches; on again registers it
//   upgrade           (Chromium only) from the sw.js that is live now (test/fixtures): the new version takes over and the saved page works
//   no routing        a browser without static routing keeps no worker (simulated by ?noroutes=1 in Chromium; real in a WebKit that lacks it)
//   range             a Range request to the site answers as it does without a worker
// Numbers: bytes received and time until the first vehicles are drawn, on a slow and a stalled link, for this preview
// and (MAIN_URL) the site as it is now. Never reports a case as covering a browser that lacked static routing.
import fs from "node:fs";
import { chromium, webkit } from "playwright";
import { startShaper } from "./shaper.mjs";

const kind = process.argv[2] || "chromium";
const url = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
const mainUrl = (process.env.MAIN_URL || "").replace(/\/$/, "");
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[3] || "network-first-results";
fs.mkdirSync(out, { recursive: true });
const results = { kind, cases: {}, numbers: {} };
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
const say = (m) => console.log(m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every context goes through the link shaper (scripts/shaper.mjs), which does nothing until a case sets a poor link.
const shaper = await startShaper();
const browser = await (kind === "webkit" ? webkit : chromium).launch(kind === "chromium" ? { proxy: { server: "per-context" } } : {});
const newContext = (options = {}) => browser.newContext({ viewport: { width: 402, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: kind === "chromium" ? true : undefined, proxy: { server: shaper.server }, ...options });
const build = (page) => page.evaluate(() => document.querySelector('meta[name="build-info"]')?.content || "");
const savedMarker = (page) => page.evaluate(() => !!document.querySelector('meta[name="rtd-source"]'));
const routing = (page) => page.evaluate(async () => { try { const r = await (await caches.open("route-status")).match("/route-status"); return r ? await r.json() : null; } catch { return null; } });
const waitRouting = (page, timeout = 30_000) => page.waitForFunction(async () => { try { const r = await (await caches.open("route-status")).match("/route-status"); return r ? r.json() : null; } catch { return null; } }, null, { timeout, polling: 500 }).then((h) => h.jsonValue()).catch(() => null);
const savedPageReady = (page, timeout = 30_000) => page.waitForFunction(async () => { for (const n of await caches.keys()) if (n.startsWith("pages-") && await (await caches.open(n)).match("/")) return true; return false; }, null, { timeout, polling: 500 }).then(() => true).catch(() => false);
const registrations = (page) => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);

// A first visit: the page registers the worker once the first tiles are in (or after 10 s); wait for its note and its saved page.
async function prime(page) {
  await page.goto(url + "/", { waitUntil: "load" });
  const status = await waitRouting(page);
  const saved = status && (status.registered || status.explicit) ? await savedPageReady(page) : false;
  await page.waitForTimeout(1500);
  if (!status) {
    const dump = await page.evaluate(async () => {
      const regs = await navigator.serviceWorker.getRegistrations();
      return { regs: regs.map((r) => ({ scope: r.scope, active: r.active && r.active.scriptURL + " " + r.active.state, waiting: !!r.waiting, installing: r.installing && r.installing.state })), caches: await caches.keys(), controller: !!navigator.serviceWorker.controller, off: localStorage.getItem("rtd-sw-off"), on: localStorage.getItem("rtd-sw-on"), perf: performance.getEntriesByType("mark").map((m) => m.name).join(","), noteKeys: (await (await caches.open("route-status")).keys()).map((k) => k.url), registerNow: await navigator.serviceWorker.register("/sw.js").then((r) => "ok " + r.scope, (e) => "error " + e.name + ": " + e.message) };
    }).catch((e) => ({ error: String(e) }));
    say(`${kind}: no route note after 30 s: ${JSON.stringify(dump)}`);
  }
  return { status, saved };
}

// ---- 0. does this browser have static routing at all?
let routed = false;
{
  const context = await newContext();
  const page = await context.newPage();
  const { status, saved } = await prime(page);
  results.cases.routing = status;
  say(`${kind}: route note ${JSON.stringify(status)}, saved page ${saved}`);
  routed = !!(status && status.registered);
  if (!status) fail(`${kind}: the helper left no note about static routing`);
  if (!routed) {
    // No static routing: no worker may remain, and the page must still open.
    await page.waitForTimeout(3000);
    const left = await registrations(page);
    say(`${kind}: this browser has no static routing (${status ? `addRoutes ${status.addRoutes}, URLPattern ${status.urlPattern}, error ${status.error || "none"}` : "no note"}); registrations left: ${left}`);
    if (left) fail(`${kind}: no static routing but a worker is still registered`);
    await page.reload({ waitUntil: "load" });
    if (await page.evaluate(() => !!navigator.serviceWorker.controller)) fail(`${kind}: no static routing but a worker controls the page`);
    results.cases.noRoutingBrowser = { addRoutes: status?.addRoutes, registrations: left };
  } else if (!saved) fail(`${kind}: static routing registered but no saved page was kept`);
  await context.close();
}

if (routed) {
  // ---- 1. online: the network page
  {
    const context = await newContext();
    const page = await context.newPage();
    await prime(page);
    const served = await (await fetch(url + "/")).text();
    const servedBuild = /<meta name="build-info" content="([^"]*)"/.exec(served)?.[1];
    await page.goto(url + "/", { waitUntil: "load" });
    const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
    const marker = await savedMarker(page);
    const b = await build(page);
    results.cases.online = { controlled, savedMarker: marker, build: b };
    say(`online: controlled ${controlled}, saved marker ${marker}, build ${b}`);
    if (!controlled) fail("online: the repeat load is not controlled by the worker");
    if (marker) fail("online: a good connection opened the saved copy");
    if (b !== servedBuild) fail(`online: the page is build "${b}", the site serves "${servedBuild}"`);
    // Range requests are not answered by the worker or its caches.
    const withWorker = await page.evaluate(async () => { const r = await fetch("/vendor/leaflet/leaflet.js", { headers: { Range: "bytes=0-9" } }); return { status: r.status, length: (await r.arrayBuffer()).byteLength }; });
    const plain = await newContext({ serviceWorkers: "block" });
    const plainPage = await plain.newPage();
    await plainPage.goto(url + "/?cold=1", { waitUntil: "commit" });
    const without = await plainPage.evaluate(async () => { const r = await fetch("/vendor/leaflet/leaflet.js", { headers: { Range: "bytes=0-9" } }); return { status: r.status, length: (await r.arrayBuffer()).byteLength }; });
    results.cases.range = { withWorker, without };
    say(`range: with the worker ${JSON.stringify(withWorker)}, without ${JSON.stringify(without)}`);
    if (withWorker.status !== without.status || withWorker.length !== without.length) fail("range: a Range request answers differently with the worker");
    await plain.close();

    // ---- 2. no connection: the saved page, same build, its files all load
    const failedFiles = [];
    page.on("requestfailed", (r) => { if (/\.[0-9a-f]{8}\.(m?js|css)$/.test(new URL(r.url()).pathname)) failedFiles.push(r.url()); });
    await context.setOffline(true);
    await page.goto(url + "/", { waitUntil: "load" }).catch((e) => fail(`no connection: the page did not open (${e.message.split("\n")[0]})`));
    await page.waitForFunction(() => window.__leafletMap, null, { timeout: 15_000 }).catch(() => fail("no connection: the map did not start from the saved copy"));
    const offlineMarker = await savedMarker(page);
    const offlineBuild = await build(page);
    const slow = await page.evaluate(() => ({ on: window.__rtdSlow?.on, why: window.__rtdSlow?.why }));
    results.cases.noConnection = { savedMarker: offlineMarker, build: offlineBuild, failedFiles, slow };
    say(`no connection: saved marker ${offlineMarker}, build ${offlineBuild}, files failed ${failedFiles.length}, slow ${JSON.stringify(slow)}`);
    if (!offlineMarker) fail("no connection: the page is not the saved copy");
    if (offlineBuild !== b) fail(`no connection: the saved page is build "${offlineBuild}", the network page was "${b}"`);
    if (failedFiles.length) fail(`no connection: files the saved page names did not load: ${failedFiles.join(", ")}`);
    if (!slow.on) fail("no connection: the saved page did not start in slow mode");
    await page.screenshot({ path: `${out}/no-connection.png` });
    await context.setOffline(false);
    await context.close();
  }

  // ---- 3. stalled network: the link shaper holds every chunk 3 s each way (a round trip of 6 s)
  {
    const context = await newContext();
    const page = await context.newPage();
    await prime(page);
    // A place the map has not drawn before (its tiles are in no cache), and no remembered vehicles, so the first vehicles are live ones.
    await page.evaluate(() => { localStorage.setItem("rtd-map-last-place", JSON.stringify([39.5871, -104.8433])); localStorage.removeItem("rtd-last-snapshot"); });
    const requests = [];
    page.on("request", (r) => requests.push({ url: r.url(), at: Date.now() }));
    shaper.set({ latency: 3000, bps: 100 * 1024 });
    const t0 = Date.now();
    await page.goto(url + "/", { waitUntil: "commit", timeout: 60_000 });
    const opened = Date.now() - t0;
    const marker = await savedMarker(page);
    results.cases.stalled = { openedMs: opened, savedMarker: marker };
    say(`stalled: opened in ${opened} ms, saved marker ${marker}`);
    if (!marker) fail("stalled: a page 6+ s away was not replaced by the saved page");
    if (opened > 4500) fail(`stalled: the saved page took ${opened} ms to open`);
    // The late network page must not replace it: wait past the network's own time and look again.
    await page.waitForTimeout(14_000);
    if (!(await savedMarker(page))) fail("stalled: the late network page replaced the saved one");
    const state = await page.evaluate(() => ({ on: window.__rtdSlow?.on, done: window.__rtdSlow?.done, first: performance.getEntriesByName("first-vehicles")[0]?.startTime ?? null, snapshotHttp: performance.getEntriesByName("snapshot-http-start").length }));
    say(`stalled: ${JSON.stringify(state)}`);
    results.cases.stalled.state = state;
    const before = requests.filter((r) => /\/tiles\/(img|manifest)\/|tile-version\.txt/.test(r.url));
    results.cases.stalled.heldRequests = before.map((r) => new URL(r.url).pathname);
    if (state.first == null && before.length) fail(`stalled: unsaved tiles or checks were requested before the first vehicles: ${before.map((r) => new URL(r.url).pathname).slice(0, 4).join(", ")}`);
    if (state.first != null) say(`stalled: first vehicles drawn at ${Math.round(state.first)} ms; requests for tiles or checks before release: ${before.length}`);
    shaper.set({});
    await page.screenshot({ path: `${out}/stalled.png` });
    await context.close();
  }

  // ---- 4. the switch
  {
    const context = await newContext();
    const page = await context.newPage();
    await prime(page);
    await page.waitForFunction(() => window.__leafletMap, null, { timeout: 15_000 });
    await page.locator("#map-options-toggle").tap();
    const box = page.locator("#opt-save-map");
    if (!(await box.isChecked())) fail("switch: the saved copy is not on by default in a browser with static routing");
    await box.uncheck();
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistrations()).length === 0 && (await caches.keys()).length === 0, null, { timeout: 15_000, polling: 300 }).catch(() => fail("switch: off did not remove the worker and its caches"));
    await page.reload({ waitUntil: "load" });
    if (await page.evaluate(() => !!navigator.serviceWorker.controller)) fail("switch: off, but the page is still controlled");
    await page.waitForTimeout(500);
    await page.locator("#map-options-toggle").tap();
    await page.locator("#opt-save-map").check();
    const back = await waitRouting(page, 30_000);
    results.cases.switch = { backOn: !!back };
    if (!back || !back.registered) fail("switch: on did not register the worker again");
    say(`switch: off removed the worker, on registered it again (${!!back?.registered})`);
    await context.close();
  }

  // ---- 5. upgrade from the sw.js that is live now (Chromium: the old script is served by the test)
  if (kind === "chromium") {
    const old = fs.readFileSync(new URL("./fixtures/sw-before-network-first.js.txt", import.meta.url), "utf8");
    const context = await newContext();
    let served = 0;
    await context.route("**/sw.js", (route) => { served++; route.fulfill({ status: 200, contentType: "text/javascript", body: old, headers: { "cache-control": "no-store" } }); });
    const page = await context.newPage();
    await page.goto(url + "/", { waitUntil: "load" });
    const oldActive = await page.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return r && r.active ? r.active.scriptURL : null; }, null, { timeout: 30_000, polling: 500 }).then((h) => h.jsonValue()).catch(() => null);
    results.cases.upgrade = { oldWorkerServed: served, oldActive };
    say(`upgrade: the old sw.js was served ${served} time(s), active ${oldActive}`);
    if (!served || !oldActive) { fail("upgrade: the old sw.js could not be installed for the test (not covered)"); }
    else {
      await page.waitForTimeout(1000);
      await page.reload({ waitUntil: "load" });
      await context.unroute("**/sw.js");
      await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
      const status = await waitRouting(page, 30_000);
      say(`upgrade: new version's note ${JSON.stringify(status)}`);
      if (!status || !status.registered) fail("upgrade: the new version did not register its routes over the old one");
      await savedPageReady(page);
      await page.waitForTimeout(2500);
      await page.reload({ waitUntil: "load" });
      await context.setOffline(true);
      await page.goto(url + "/", { waitUntil: "load" }).catch((e) => fail(`upgrade: offline open failed (${e.message.split("\n")[0]})`));
      const marker = await savedMarker(page);
      results.cases.upgrade.offlineSavedMarker = marker;
      say(`upgrade: offline after the upgrade opens the saved copy: ${marker}`);
      if (!marker) fail("upgrade: after the upgrade the saved copy did not open without a connection");
      await context.setOffline(false);
    }
    await context.close();
  }

  // ---- 6. a browser without static routing keeps no worker (simulated: the worker is told to act as if addRoutes were missing)
  if (kind === "chromium") {
    const context = await newContext();
    const page = await context.newPage();
    await page.goto(url + "/?cold=1", { waitUntil: "load" });
    await page.evaluate(() => navigator.serviceWorker.register("/sw.js?noroutes=1"));
    const status = await waitRouting(page, 20_000);
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistrations()).length === 0, null, { timeout: 20_000, polling: 300 }).catch(() => fail("no routing: the worker did not remove itself"));
    const caches = await page.evaluate(async () => caches.keys());
    results.cases.noRoutingSimulated = { status, caches };
    say(`no routing (simulated): note ${JSON.stringify(status)}, caches ${JSON.stringify(caches)}`);
    if (!status || status.registered !== false) fail("no routing: the note says routes were registered");
    if (caches.some((n) => n !== "route-status")) fail(`no routing: caches were kept: ${caches.join(", ")}`);
    await context.close();
  }
}

// ---- numbers: bytes down and time until the first live vehicles, on a slow and a stalled link, for this preview against the site as it is now
async function measure(site, label, profile) {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto(site + "/", { waitUntil: "load" });
  await waitRouting(page, 20_000).catch(() => null);
  await page.waitForTimeout(5000); // an old helper installs after the first tiles
  // Somewhere the map has not drawn, and no remembered vehicles: the first vehicles drawn are the relay's.
  await page.evaluate(() => { localStorage.setItem("rtd-map-last-place", JSON.stringify([39.6203, -104.9261])); localStorage.removeItem("rtd-last-snapshot"); });
  shaper.set(profile);
  shaper.resetBytes();
  const t0 = Date.now();
  await page.goto(site + "/", { waitUntil: "commit", timeout: 90_000 }).catch(() => null);
  let first = null;
  let bytes = null;
  const poll = Date.now();
  while (Date.now() - poll < 60_000) {
    const v = await page.evaluate(() => (window.__perf && window.__perf.firstVehicle != null ? window.__perf.firstVehicle : null)).catch(() => null);
    if (v != null) { first = v; bytes = shaper.bytes().down; break; }
    await sleep(100);
  }
  const wall = Date.now() - t0;
  const savedCopy = await savedMarker(page).catch(() => null);
  const slow = await page.evaluate(() => window.__rtdSlow?.on ?? null).catch(() => null);
  shaper.set({});
  await context.close();
  return { site: label, profile: profile.name, firstVehicleMs: first, bytesDownBeforeFirstVehicle: bytes, savedCopy, slowMode: slow, wallMs: wall };
}
if (kind === "chromium") {
  const profiles = [
    { name: "slow (600 ms round trip, 150 KB/s)", latency: 300, bps: 150 * 1024 },
    { name: "stalled page (4 s round trip, 100 KB/s)", latency: 2000, bps: 100 * 1024 },
    { name: "fast (no delay)", latency: 0, bps: Infinity }
  ];
  results.numbers = [];
  for (const profile of profiles) {
    for (const [site, label] of [[mainUrl, "main (the live site now)"], [url, "this preview"]]) {
      if (!site) continue;
      const row = await measure(site, label, profile).catch((e) => ({ site: label, profile: profile.name, error: e.message.split("\n")[0] }));
      results.numbers.push(row);
      say(`NUMBERS ${JSON.stringify(row)}`);
    }
  }
}

fs.writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2));
await browser.close();
shaper.close();
process.exit(failed ? 1 : 0);
