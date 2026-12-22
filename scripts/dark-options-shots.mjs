// Opens the dark map options page (/dark-options) in WebKit at iPhone size on the custom preview domain, one panel at a
// time (?only=<id>), waits for the tiles and the live vehicles, and saves a screenshot of the screen. Also scrolls the whole
// page to check that panels build lazily (at most 4 maps at once), runs the rating flow at 375 and 402 px (rate, change,
// clear, reload keeps it, order, ties, copy text, the results button, no sideways scroll, no map reload) and checks that
// every variant's tiles are served without a cache. Fails when a panel has no tiles or the page raises an error.
// Usage: PREVIEW_URL=https://preview-live.chrisfnicholson.com node scripts/dark-options-shots.mjs [outDir]
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to do."); process.exit(0); }
const outDir = process.argv[2] || "dark-options-shots";
await mkdir(outDir, { recursive: true });
const IDS = (process.env.IDS || "a,c,f,i,n,o").split(",");
const ZOOMS = (process.env.ZOOMS || "14,15,16").split(",").map(Number); // zoom 15 is the checked one; the others are for a look

const failures = [];
const browser = await webkit.launch();

async function open(query, { width = 402, init } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  if (init) await page.addInitScript(init);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  await page.goto(`${base}/dark-options?${query}`, { waitUntil: "load" });
  return { context, page, errors };
}
const tilesIn = (page, id) => page.evaluate((i) => [...document.querySelectorAll(`#panel-${i} img.leaflet-tile`)].filter((t) => t.complete && t.naturalWidth > 1).length, id);

for (const [id, zoom] of IDS.flatMap((i) => ZOOMS.map((z) => [i, z]))) {
  const { context, page, errors } = await open(`only=${id}&z=${zoom}&spot=downtown`);
  try {
    await page.waitForFunction((i) => document.querySelectorAll(`#panel-${i} img.leaflet-tile`).length > 0, id, { timeout: 30_000 });
    await page.waitForFunction((i) => [...document.querySelectorAll(`#panel-${i} img.leaflet-tile`)].every((t) => t.complete), id, { timeout: 30_000 });
    await page.waitForFunction(() => window.__darkOptions && window.__darkOptions.vehicles.length > 0, null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const tiles = await tilesIn(page, id);
    const badges = await page.evaluate((i) => document.querySelectorAll(`#panel-${i} .vehicle-badge, #panel-${i} .vehicle-freeride-marker`).length, id);
    console.log(`panel ${id} z${zoom}: ${tiles} tiles drawn, ${badges} vehicle markers`);
    if (tiles < 4) failures.push(`panel ${id} z${zoom}: only ${tiles} tiles drawn`);
    await page.screenshot({ path: path.join(outDir, zoom === 15 ? `panel-${id}.png` : `panel-${id}-z${zoom}.png`) });
  } catch (e) {
    failures.push(`panel ${id} z${zoom}: ${e.message}`);
    await page.screenshot({ path: path.join(outDir, `failed-${id}-z${zoom}.png`) }).catch(() => {});
  }
  if (errors.length) failures.push(`panel ${id} z${zoom} page errors: ${errors.join("; ")}`);
  await context.close();
}

// Lazy loading: scroll the whole page; only the panels near the screen hold a map, and every panel gets its tiles.
{
  const { context, page, errors } = await open("z=14&spot=colfax");
  try {
    const total = await page.evaluate(() => document.querySelectorAll(".do-panel").length);
    let maxBuilt = 0;
    const seen = new Set();
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += 420) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(350);
      const state = await page.evaluate(() => window.__darkOptions.panels.filter((p) => p.map).map((p) => p.id));
      maxBuilt = Math.max(maxBuilt, state.length);
      for (const id of state) seen.add(id);
    }
    console.log(`lazy check: ${total} panels, at most ${maxBuilt} maps built at once, ${seen.size} built over the scroll`);
    if (total !== 15) failures.push(`expected 15 panels, found ${total}`);
    if (maxBuilt > 4) failures.push(`${maxBuilt} maps built at once: panels are not lazy`);
    if (seen.size < 15) failures.push(`only ${seen.size} of 15 panels were built while scrolling`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(outDir, "top-z14-colfax.png") });
  } catch (e) { failures.push(`scroll check: ${e.message}`); }
  if (errors.length) failures.push(`scroll check page errors: ${errors.join("; ")}`);
  await context.close();
}

// ---- ratings ----
const expect = (cond, msg) => { if (!cond) failures.push(msg); };
const scoreOf = (page, id) => page.evaluate((i) => { const b = document.querySelector(`#panel-${i} .do-scale button[aria-pressed="true"]`); return b ? Number(b.dataset.score) : null; }, id);
const summary = (page) => page.locator("#do-summary").innerText();
const rows = (page) => page.evaluate(() => [...document.querySelectorAll("#do-ranking li")].map((li) => [...li.querySelectorAll("span")].map((s) => s.textContent.trim()).filter(Boolean).join(" ")));
const tap = (page, id, n) => page.locator(`#panel-${id} .do-scale button[data-score="${n}"]`).tap();

for (const width of [375, 402]) {
  const label = `rating @${width}`;
  const { context, page, errors } = await open("only=a,c,n&z=15&spot=downtown", {
    width,
    init: () => { window.__copied = null; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } } }); }
  });
  const variantRequests = [];
  page.on("request", (r) => { if (r.url().includes("/tiles/variants/")) variantRequests.push(r.url()); });
  try {
    await page.waitForFunction(() => document.querySelectorAll("#panel-a img.leaflet-tile").length > 0, null, { timeout: 30_000 });
    await page.waitForTimeout(2500);
    // layout: no sideways scroll, ten taps in one row, each at least 32 x 44
    const layout = await page.evaluate(() => {
      const de = document.documentElement;
      const boxes = [...document.querySelectorAll("#panel-a .do-scale button")].map((b) => b.getBoundingClientRect());
      return { sw: de.scrollWidth, cw: de.clientWidth, bw: document.body.scrollWidth, n: boxes.length, tops: new Set(boxes.map((b) => Math.round(b.top))).size, minW: Math.min(...boxes.map((b) => b.width)), minH: Math.min(...boxes.map((b) => b.height)), right: Math.max(...boxes.map((b) => b.right)) };
    });
    console.log(`${label}: layout ${JSON.stringify(layout)}`);
    expect(layout.sw <= layout.cw && layout.bw <= layout.cw, `${label}: page scrolls sideways (${layout.sw} > ${layout.cw})`);
    expect(layout.n === 10 && layout.tops === 1, `${label}: the ten ratings are not in one row`);
    expect(layout.minW >= 32 && layout.minH >= 44, `${label}: rating taps too small (${layout.minW} x ${layout.minH})`);
    expect(layout.right <= width, `${label}: rating row runs off the screen`);
    // rating never reloads a map: same Leaflet objects, same tile elements, no tile requests
    await page.evaluate(() => { window.__mapA = window.__darkOptions.panels.find((p) => p.id === "a").map; window.__tile = document.querySelector("#panel-a img.leaflet-tile"); });
    const requestsBefore = variantRequests.filter((u) => u.includes("/variants/a/")).length;
    expect(await summary(page) === "0 of 15 rated" && await scoreOf(page, "a") === null, `${label}: starts unrated`);
    await tap(page, "a", 7);
    expect(await scoreOf(page, "a") === 7, `${label}: a tap on 7 is not shown as 7`);
    expect(await page.locator("#panel-a .do-rate-value").innerText() === "7 of 10", `${label}: the chosen score is not written out`);
    expect(await summary(page) === "1 of 15 rated", `${label}: summary after one rating: ${await summary(page)}`);
    await tap(page, "a", 4);
    expect(await scoreOf(page, "a") === 4, `${label}: changing 7 to 4 failed`);
    await tap(page, "a", 4);
    expect(await scoreOf(page, "a") === null && await summary(page) === "0 of 15 rated", `${label}: tapping the current score did not clear it`);
    await tap(page, "a", 7);
    // panel A stayed on screen the whole time: its map is the same object, its tile pictures the same elements, no new tile requests
    const untouched = await page.evaluate(() => window.__darkOptions.panels.find((p) => p.id === "a").map === window.__mapA && document.contains(window.__tile));
    const requestsAfter = variantRequests.filter((u) => u.includes("/variants/a/")).length;
    expect(untouched && requestsAfter === requestsBefore, `${label}: rating reloaded a map (${requestsAfter - requestsBefore} tile requests, same map: ${untouched})`);
    await tap(page, "c", 9); await tap(page, "n", 7);
    // reload keeps the ratings
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector("#do-ranking li");
    expect(await scoreOf(page, "a") === 7 && await scoreOf(page, "c") === 9 && await scoreOf(page, "n") === 7, `${label}: ratings did not survive a reload`);
    const order = await rows(page);
    console.log(`${label}: ranking ${JSON.stringify(order)}`);
    expect(order.length === 3 && order[0].startsWith("1 C") && order[1].startsWith("T2 A") && order[2].startsWith("T2 N"), `${label}: ranking order/ties wrong: ${JSON.stringify(order)}`);
    expect(await summary(page) === "3 of 15 rated", `${label}: summary after reload: ${await summary(page)}`);
    // results are reachable from the header at any scroll position, and a row leads to its panel
    await page.evaluate(() => window.scrollTo(0, 900));
    await page.waitForTimeout(400);
    await page.locator("#do-results-btn").tap();
    await page.waitForTimeout(500);
    const jump = await page.evaluate(() => ({ top: document.getElementById("results").getBoundingClientRect().top, bar: document.querySelector(".do-bar").getBoundingClientRect().bottom, y: window.scrollY }));
    expect(jump.top >= jump.bar - 1 && jump.top < 400, `${label}: the Results button did not bring the results under the header (${JSON.stringify(jump)})`);
    await page.screenshot({ path: path.join(outDir, `results-${width}.png`) });
    await page.locator("#do-ranking li a").first().tap();
    await page.waitForTimeout(600);
    const lead = await page.evaluate(() => { const r = document.getElementById("panel-c").getBoundingClientRect(); return { top: r.top, bar: document.querySelector(".do-bar").getBoundingClientRect().bottom }; });
    expect(lead.top >= lead.bar - 20 && lead.top < 200, `${label}: a result row did not lead to its panel (${JSON.stringify(lead)})`);
    // copy: the text goes to the clipboard and is the visible text
    await page.locator("#do-results-btn").tap();
    await page.waitForTimeout(400);
    await page.locator("#do-copy").tap();
    await page.waitForTimeout(400);
    const copied = await page.evaluate(() => window.__copied);
    const shown = await page.locator("#do-copytext").innerText();
    console.log(`${label}: copied text:\n${copied}`);
    expect(copied === shown && /^Dark map ratings, 3 of 15 rated/.test(copied), `${label}: copied text is not the visible text`);
    const lines = copied.split("\n");
    expect(lines[1] === "1. C - Everything 80% - 9/10" && lines[2] === "T2. A - Previous dark map - 7/10" && lines[3].startsWith("T2. N - Recommended"), `${label}: copy text lines wrong: ${JSON.stringify(lines)}`);
    if (width === 402) {
      await page.screenshot({ path: path.join(outDir, "results-copy-402.png") });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => document.getElementById("panel-a").scrollIntoView());
      await page.evaluate(() => window.scrollBy(0, -170));
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(outDir, "panel-a-with-rating-402.png") });
      await page.screenshot({ path: path.join(outDir, "full-page-402.png"), fullPage: true });
    }
  } catch (e) {
    failures.push(`${label}: ${e.message}`);
    await page.screenshot({ path: path.join(outDir, `failed-rating-${width}.png`) }).catch(() => {});
  }
  if (errors.length) failures.push(`${label} page errors: ${errors.join("; ")}`);
  await context.close();
}

// A refused clipboard leaves the text selected, so it can be copied by hand.
{
  const { context, page, errors } = await open("only=a&z=15&spot=downtown", {
    init: () => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("denied")) } });
      document.execCommand = () => false;
    }
  });
  try {
    await page.waitForSelector("#do-copy");
    await page.locator("#panel-a .do-scale button[data-score=\"6\"]").tap();
    await page.locator("#do-copy").tap();
    await page.waitForTimeout(600);
    const sel = await page.evaluate(() => String(window.getSelection()));
    const shown = await page.locator("#do-copytext").innerText();
    console.log(`copy refused: selection ${JSON.stringify(sel.slice(0, 60))}`);
    expect(sel.trim() === shown.trim() && sel.includes("6/10"), "a refused copy did not leave the text selected");
  } catch (e) { failures.push(`copy refused check: ${e.message}`); }
  if (errors.length) failures.push(`copy refused page errors: ${errors.join("; ")}`);
  await context.close();
}

// Every variant's tiles come without a cache: the same picture is never held over from an older render.
{
  const context = await browser.newContext();
  const spots = [[15, 6827, 12435], [16, 13654, 24871]];
  for (const id of "abcdefghijklmno") {
    for (const [z, x, y] of spots) {
      const res = await context.request.get(`${base}/tiles/variants/${id}/${z}/${x}/${y}.webp`);
      const cc = res.headers()["cache-control"] || "", type = res.headers()["content-type"] || "";
      if (res.status() === 200 && /image\/webp/.test(type) && /no-cache|no-store|max-age=0/.test(cc)) continue;
      failures.push(`variant ${id} ${z}/${x}/${y}: status ${res.status()}, ${type}, cache-control "${cc}"`);
    }
  }
  const sample = await context.request.get(`${base}/tiles/variants/n/15/6827/12435.webp`);
  console.log(`variant tile n/15 headers: ${JSON.stringify({ status: sample.status(), cc: sample.headers()["cache-control"], cf: sample.headers()["cf-cache-status"], etag: sample.headers()["etag"] })}`);
  await context.close();
}
await browser.close();
if (failures.length) { console.log("FAILED:\n" + failures.join("\n")); process.exit(1); }
console.log("dark options page: ok");
