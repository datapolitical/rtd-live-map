// The dark map tuner page (/dark-tuner) in a phone-sized browser (402 wide) on the custom preview domain: it draws the map
// and the live vehicles with no console or CSP errors; every slider changes the map and dragging one moves neither the map
// nor the page; Compare, Save, reload, Copy and the URL hash work. Saves screenshots for a human to look at, the tuner's
// Chosen preset beside the deployed dark tile (fidelity/), with how far apart the two pictures are, and frame timings while sliders move.
// Usage: PREVIEW_URL=https://preview-live.chrisfnicholson.com [ENGINE=webkit|chromium] node scripts/tuner-check.mjs [outDir]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit, chromium } from "playwright";
import { SLIDERS, PRESETS, presetById, formatHash } from "../tiles/tuner.mjs";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to do."); process.exit(0); }
const engine = process.env.ENGINE === "chromium" ? chromium : webkit;
const outDir = process.argv[2] || "tuner-shots";
await mkdir(path.join(outDir, "fidelity"), { recursive: true });
const failures = [], notes = [];
const expect = (cond, msg) => { if (!cond) failures.push(msg); };
const browser = await engine.launch(process.env.ENGINE === "chromium" ? { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] } : {});

async function open(hash = "", { query = "", dpr = 3, width = 402, height = 874, touch = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch, colorScheme: "dark" });
  const page = await context.newPage();
  const problems = [];
  await page.addInitScript(() => { window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message || e}`));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(`console ${m.type()}: ${m.text()}`); });
  page.on("requestfailed", (r) => problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => { if (r.status() >= 400 && !/favicon|apple-touch/.test(r.url())) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto(`${base}/dark-tuner${query}${hash ? `#${hash}` : ""}`, { waitUntil: "load" });
  return { context, page, problems };
}
const settled = async (page, { vehicles = true } = {}) => {
  await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 60_000 });
  if (vehicles) await page.waitForFunction(() => window.__tuner && window.__tuner.markers > 0, null, { timeout: 45_000 }).catch(() => notes.push("no vehicle markers in view within 45 s"));
  await page.evaluate(() => new Promise((res) => { const m = window.__tuner.map; if (m.loaded() && !m.isMoving()) { m.once("idle", res); m.triggerRepaint(); } else m.once("idle", res); }));
  await page.waitForTimeout(800);
};
const idle = (page) => page.evaluate(() => new Promise((res) => { const m = window.__tuner.map; m.once("idle", res); m.triggerRepaint(); }));
const settingsOf = (page) => page.evaluate(() => window.__tuner.settings);
const canvasHash = (page) => page.evaluate(() => { const c = window.__tuner.map.getCanvas(); const g = document.createElement("canvas"); g.width = 64; g.height = 64; g.getContext("2d").drawImage(c, 0, 0, 64, 64); const d = g.getContext("2d").getImageData(0, 0, 64, 64).data; let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) | 0; return h; });
const styleSig = (page) => page.evaluate(() => JSON.stringify(window.__tuner.map.getStyle().layers.map((l) => [l.id, l.paint, l.layout])).length + ":" + JSON.stringify(window.__tuner.map.getStyle().layers.map((l) => [l.paint, l.layout])).split("").reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 0));
const shot = (page, name) => page.screenshot({ path: path.join(outDir, name) });

// ---- 1. the page, Best, at zoom 14, 15 and 16 with the panel open; collapsed once ----
{
  const { context, page, problems } = await open(formatHash(presetById("best").values, { at: "downtown" }), { query: "?z=14" });
  try {
    await settled(page);
    const info = await page.evaluate(() => ({ markers: window.__tuner.markers, vehicles: window.__tuner.vehicles.length, z: window.__tuner.leafletZoom(), errors: window.__tuner.errors, csp: window.__csp, panel: document.getElementById("dt-panel").getBoundingClientRect().height, vh: innerHeight }));
    console.log(`best z14: ${JSON.stringify(info)}`);
    expect(info.markers > 0, "no live vehicle drawn on the tuner map");
    expect(info.csp.length === 0, `CSP violations: ${info.csp.join("; ")}`);
    expect(info.panel <= info.vh * 0.401, `the panel is ${info.panel}px of ${info.vh}`);
    await shot(page, "best-z14.png");
    for (const z of [15, 16]) { await page.click(`[data-zoom="${z}"]`); await settled(page); await shot(page, `best-z${z}.png`); }
    await page.click('[data-zoom="15"]'); await settled(page);
    await page.click("#dt-toggle"); await settled(page); await shot(page, "best-z15-panel-collapsed.png");
    expect(await page.evaluate(() => document.getElementById("dt-panel").offsetHeight === 0), "the panel did not collapse");
    await page.click("#dt-toggle"); await settled(page);
    // every vehicle in view is drawn, and drawn where it is, zoomed out as well as in
    for (const z of [13, 14, 15, 16]) {
      await page.evaluate((zoom) => { const m = window.__tuner.map; m.jumpTo({ zoom: m.getZoom() + zoom - window.__tuner.leafletZoom() }); }, z);
      await settled(page);
      const drawn = await page.evaluate(() => {
        const t = window.__tuner, box = t.map.getContainer().getBoundingClientRect();
        const inside = (x, y) => x >= 0 && y >= 0 && x <= box.width && y <= box.height;
        const expected = t.vehicles.filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lng)).filter((v) => { const at = t.map.project([v.lng, v.lat]); return inside(Math.round(at.x), Math.round(at.y)); }).length; // a marker sits on a whole pixel (MapLibre rounds it at moveend), so a vehicle within half a pixel of the edge is on screen exactly when its rounded place is
        const shown = [...document.querySelectorAll(".maplibregl-marker")].filter((el) => { const r = el.getBoundingClientRect(); return inside(r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top); }).length;
        return { zoom: t.leafletZoom(), expected, shown, worstOffset: Math.round(t.worstMarkerOffset * 10) / 10 };
      });
      console.log(`vehicles z${z}: ${JSON.stringify(drawn)}`);
      expect(Math.abs(drawn.zoom - z) < 0.01, `asked for zoom ${z}, got ${drawn.zoom}`);
      expect(Math.abs(drawn.shown - drawn.expected) <= 1, `zoom ${z}: ${drawn.shown} vehicles on screen, ${drawn.expected} expected`);
      expect(drawn.worstOffset <= 2, `zoom ${z}: a vehicle is drawn ${drawn.worstOffset}px from its place`);
      await shot(page, `vehicles-z${z}.png`);
    }
    await page.click('[data-zoom="15"]'); await settled(page);
    // places
    for (const id of ["colfax", "highland"]) { await page.click(`[data-place="${id}"]`); await settled(page); await shot(page, `best-z15-${id}.png`); }
    await page.click('[data-place="downtown"]'); await settled(page);
    // presets at zoom 15
    for (const p of PRESETS) {
      if (["e", "h", "j"].includes(p.id) && !process.env.ALL_PRESETS) continue;
      await page.click(`[data-preset="${p.id}"]`); await settled(page);
      expect(JSON.stringify(await settingsOf(page)) === JSON.stringify(p.values), `preset ${p.id} did not set the sliders`);
      await shot(page, `preset-${p.id}-z15.png`);
    }
    const mapErrors = await page.evaluate(() => window.__tuner.errors);
    expect(mapErrors.length === 0, `map errors: ${[...new Set(mapErrors)].slice(0, 5).join("; ")}`);
  } catch (e) { failures.push(`page: ${e.message}`); await shot(page, "failed-page.png").catch(() => {}); }
  for (const p of problems) failures.push(`page: ${p}`);
  await context.close();
}

// ---- 2. every slider: drag it (mouse, so the move is a real drag on the thumb), the map changes, nothing else moves ----
{
  const { context, page, problems } = await open(formatHash(presetById("best").values, { at: "downtown" }), { touch: false, query: "?z=16" });
  try {
    await settled(page);
    for (const sl of SLIDERS) {
      const input = page.locator(`#dt-s-${sl.key}`);
      await input.scrollIntoViewIfNeeded();
      const before = { settings: await settingsOf(page), center: await page.evaluate(() => window.__tuner.map.getCenter().toArray()), zoom: await page.evaluate(() => window.__tuner.map.getZoom()), sig: await styleSig(page) };
      const box = await input.boundingBox();
      const startV = before.settings[sl.key], range = sl.max - sl.min;
      const x0 = box.x + 14 + ((startV - sl.min) / range) * (box.width - 28), y = box.y + box.height / 2;
      const target = startV > sl.min + range / 2 ? sl.min + range * 0.15 : sl.min + range * 0.85;
      const x1 = box.x + 14 + ((target - sl.min) / range) * (box.width - 28);
      await page.mouse.move(x0, y); await page.mouse.down();
      for (let i = 1; i <= 8; i++) { await page.mouse.move(x0 + ((x1 - x0) * i) / 8, y + (i % 2 ? 6 : -6)); await page.waitForTimeout(30); }
      await page.mouse.up(); await idle(page); await page.waitForTimeout(150);
      const after = { settings: await settingsOf(page), center: await page.evaluate(() => window.__tuner.map.getCenter().toArray()), zoom: await page.evaluate(() => window.__tuner.map.getZoom()), sig: await styleSig(page), scroll: await page.evaluate(() => scrollY + scrollX) };
      expect(after.settings[sl.key] !== before.settings[sl.key], `slider ${sl.key}: the value did not change (${before.settings[sl.key]} -> ${after.settings[sl.key]})`);
      expect(KEYS_OTHER(sl.key).every((k) => after.settings[k] === before.settings[k]), `slider ${sl.key}: another setting changed`);
      expect(after.sig !== before.sig, `slider ${sl.key}: the map style did not change`);
      expect(JSON.stringify(after.center) === JSON.stringify(before.center) && after.zoom === before.zoom, `slider ${sl.key}: dragging moved the map`);
      expect(after.scroll === 0, `slider ${sl.key}: the page scrolled`);
      const out = await page.locator(`#dt-s-${sl.key}`).evaluate((el) => el.parentElement.querySelector("output").textContent);
      expect(out === `${after.settings[sl.key]}%`, `slider ${sl.key}: shows ${out}, value ${after.settings[sl.key]}`);
      // reset goes back to the preset value
      await page.click(`.dt-reset[data-key="${sl.key}"]`); await idle(page);
      expect((await settingsOf(page))[sl.key] === presetById("best").values[sl.key], `slider ${sl.key}: reset did not return to Best`);
    }
    // frame timing while a slider moves every frame
    const t = await page.evaluate(async () => {
      const frames = []; let last = performance.now(); let running = true;
      const loop = (now) => { frames.push(now - last); last = now; if (running) requestAnimationFrame(loop); }; requestAnimationFrame(loop);
      const s0 = window.__tuner.settings; const n0 = window.__tuner.timings.length;
      for (let i = 0; i < 90; i++) { window.__tuner.set({ ...s0, main: 20 + (i % 60), side: 20 + ((i * 2) % 60) }); await new Promise((r) => requestAnimationFrame(r)); }
      running = false; await new Promise((r) => setTimeout(r, 100));
      frames.sort((a, b) => a - b); const set = window.__tuner.timings.slice(n0).sort((a, b) => a - b);
      const q = (a, p) => Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))] * 10) / 10;
      return { frames: frames.length, frameMedianMs: q(frames, 0.5), frameP95Ms: q(frames, 0.95), frameMaxMs: q(frames, 1), setStyleMedianMs: q(set, 0.5), setStyleP95Ms: q(set, 0.95), setStyleMaxMs: q(set, 1) };
    });
    console.log(`frame timing while a slider changes every frame: ${JSON.stringify(t)}`);
    notes.push(`frame timing (${process.env.ENGINE || "webkit"}, software rendering in CI): ${JSON.stringify(t)}`);
    await writeFile(path.join(outDir, "timing.json"), JSON.stringify(t, null, 1));
  } catch (e) { failures.push(`sliders: ${e.message}`); await shot(page, "failed-sliders.png").catch(() => {}); }
  for (const p of problems) failures.push(`sliders: ${p}`);
  await context.close();
}
function KEYS_OTHER(key) { return SLIDERS.map((s) => s.key).filter((k) => k !== key); }

// ---- 3. Compare, Save, reload, Copy, the hash ----
{
  const { context, page, problems } = await open(formatHash({ ...presetById("best").values, main: 33 }, { at: "downtown" }), { touch: false });
  try {
    await settled(page);
    const primary = () => page.evaluate(() => window.__tuner.map.getPaintProperty("primary", "line-color"));
    const mine = await primary();
    const box = await page.locator("#dt-compare").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await idle(page);
    const heldColour = await primary();
    expect(await page.evaluate(() => window.__tuner.held), "Compare did not register the hold");
    expect(heldColour === "#7d7466", `while held the map should show the dark map before its settings were chosen, primary roads are ${heldColour}`);
    expect(await page.locator("#dt-flag").isVisible(), "no 'Before the chosen settings' flag while held");
    await shot(page, "compare-held.png");
    await page.mouse.up(); await idle(page);
    expect(await primary() === mine && mine !== "#7d7466", `after release the map should return to the settings (${mine} vs ${await primary()})`);
    // save, flip, delete
    await page.click("#dt-save");
    await page.click('[data-preset="darkest"]'); await idle(page);
    await page.click("#dt-save");
    expect((await page.locator(".dt-apply").allTextContents()).join(",") === "My 1,My 2", "saved versions are not My 1, My 2");
    await page.reload({ waitUntil: "load" }); await settled(page);
    expect((await page.locator(".dt-apply").allTextContents()).join(",") === "My 1,My 2", "saved versions did not survive a reload");
    await page.locator('.dt-apply:has-text("My 1")').click(); await idle(page);
    expect((await settingsOf(page)).main === 33, `tapping My 1 did not restore it: ${JSON.stringify(await settingsOf(page))}`);
    await page.locator('.dt-del[aria-label="Delete My 2"]').click();
    expect((await page.locator(".dt-apply").allTextContents()).join(",") === "My 1", "delete did not remove My 2");
    // hash: reopen the copied link
    await page.waitForTimeout(500);
    const hash = await page.evaluate(() => location.hash);
    expect(/m=33/.test(hash) && /v=/.test(hash), `the URL hash does not hold the settings and view: ${hash}`);
    const second = await context.newPage();
    await second.goto(`${base}/dark-tuner${hash}`, { waitUntil: "load" }); await settled(second, { vehicles: false });
    expect((await settingsOf(second)).main === 33, "a copied link did not reopen the same settings");
    await second.close();
    // copy
    await page.click("#dt-copy"); await page.waitForTimeout(400);
    const toast = await page.locator("#dt-toast").innerText().catch(() => "");
    const text = await page.locator("#dt-text").innerText();
    expect(/Main streets: 33%/.test(text) && /Street name size: 100%/.test(text) && /dark-tuner#/.test(text), `copy text incomplete: ${text}`);
    expect(/copied|selected/i.test(toast), `no copy toast: "${toast}"`);
    notes.push(`copy toast: "${toast}"`);
    await page.evaluate(() => localStorage.clear());
  } catch (e) { failures.push(`compare/save/copy: ${e.message}`); await shot(page, "failed-compare.png").catch(() => {}); }
  for (const p of problems) failures.push(`compare/save/copy: ${p}`);
  await context.close();
}

// ---- 4. fidelity: the Chosen preset at one tile's place, 256 css px at 2x, beside the deployed dark tile (which is drawn with the Chosen settings) ----
{
  const version = (await (await fetch(`${base}/tiles/version.txt`)).text()).trim();
  const tiles = [[15, 6827, 12435], [16, 13654, 24871], [15, 6826, 12436]];
  for (const [z, x, y] of tiles) {
    const n = 2 ** z, lng = ((x + 0.5) / n) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
    const { context, page, problems } = await open(`${formatHash(presetById("chosen").values)}&v=${lat},${lng},${z}`, { query: "?clean=1", dpr: 2 });
    try {
      await settled(page, { vehicles: false });
      const png = await page.screenshot({ clip: { x: 201 - 128, y: 437 - 128, width: 256, height: 256 } });
      await writeFile(path.join(outDir, "fidelity", `tuner-chosen-${z}-${x}-${y}.png`), png);
      if (z >= 16) continue; // zoom 16 is served from the packed archives (range requests), not as loose tiles; the real page's z16 shot is the reference
      const res = await context.request.get(`${base}/tiles/img/${version}/dark/${z}/${x}/${y}.webp`);
      expect(res.status() === 200, `deployed dark tile ${z}/${x}/${y}: HTTP ${res.status()}`);
      const webp = await res.body();
      await writeFile(path.join(outDir, "fidelity", `deployed-dark-${z}-${x}-${y}.webp`), webp);
      // How far apart the two pictures are: mean absolute difference per colour channel (0-255), and the share of pixels
      // that differ by more than 24 in any channel. Labels and the vector extract's own data can differ a little; this is for a human to read.
      const d = await page.evaluate(async ([a, b]) => {
        const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("image did not decode")); i.src = src; });
        const px = async (src) => { const i = await load(src); const c = document.createElement("canvas"); c.width = 512; c.height = 512; const g = c.getContext("2d"); g.drawImage(i, 0, 0, 512, 512); return g.getImageData(0, 0, 512, 512).data; };
        const [A, B] = [await px(a), await px(b)];
        let sum = 0, far = 0;
        for (let i = 0; i < A.length; i += 4) { let m = 0; for (let k = 0; k < 3; k++) { const e = Math.abs(A[i + k] - B[i + k]); sum += e; if (e > m) m = e; } if (m > 24) far++; }
        return { meanDiff: Math.round((sum / (A.length / 4 * 3)) * 100) / 100, farShare: Math.round((far / (A.length / 4)) * 10000) / 100 };
      }, [`data:image/png;base64,${png.toString("base64")}`, `data:image/webp;base64,${webp.toString("base64")}`]).catch((e) => ({ error: e.message }));
      console.log(`fidelity ${z}/${x}/${y}: ${JSON.stringify(d)}`);
      notes.push(`fidelity ${z}/${x}/${y} (Chosen preset against the deployed dark tile): ${JSON.stringify(d)}`);
    } catch (e) { failures.push(`fidelity ${z}/${x}/${y}: ${e.message}`); }
    for (const p of problems) failures.push(`fidelity: ${p}`);
    await context.close();
  }
}

await browser.close();
for (const n of notes) console.log(`note: ${n}`);
if (failures.length) { console.log("FAILED:\n" + failures.join("\n")); process.exit(1); }
console.log("dark tuner page: ok");
