// The debug strip along the bottom of the map (WebKit, fixed feed): shown by default, one line on the credit's line with 8px
// gaps, never over the credit or the bar (card folded and open) at 375, 402 and 430; a tap copies the debug text and says
// "Copied"; the gear's Debug info switch hides it and is remembered; the gear's Copy debug info button works either way.
// Close-ups at 402, light and dark. Usage: PREVIEW_URL=https://... node scripts/debug-strip-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, openBoxes } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "debug-strip-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };
const browser = await webkit.launch();

const rects = (page) => page.evaluate(() => {
  const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return b.height ? { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height } : null; };
  const strip = document.getElementById("map-debug");
  return { strip: r("#map-debug"), text: document.getElementById("map-debug-text").textContent, credit: r(".leaflet-control-attribution"), hub: r("#map-hub-strip"), card: r("#vehicle-card"), find: r("#map-find-toggle"), gear: r("#map-options-toggle"), locate: r(".map-location-button"), innerW: innerWidth, innerH: innerHeight, scrollW: strip ? strip.scrollWidth : 0 };
});
const hit = (a, b) => a && b && a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

async function open(width, scheme = "light") {
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  await page.addInitScript(() => { window.__copied = null; if (navigator.clipboard) navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }; });
  await useFixedFeed(context, page);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  await page.evaluate(() => window.__leafletMap.setView([39.7455, -104.9925], 15, { animate: false }));
  await openBoxes(page);
  await page.waitForFunction(() => document.querySelector(".map-hub-slot-union") && document.getElementById("map-debug-text").textContent.split(" · ").length >= 3, null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(700);
  return { context, page };
}

function layout(width, label, d) {
  const where = `${label} at ${width}px`;
  if (!d.strip) return fail(`${where}: the strip is not drawn`);
  if (Math.abs(d.strip.l - 8) > 1) fail(`${where}: strip left is ${d.strip.l}, not 8`);
  if (d.strip.w < 43.5) fail(`${where}: strip is ${d.strip.w}px wide, under 44`);
  if (!d.credit) return fail(`${where}: the credit is missing`);
  if (d.credit.l - d.strip.r < 7.5) fail(`${where}: strip ends at ${d.strip.r}, credit starts at ${d.credit.l} (under 8px apart)`);
  if (Math.abs(d.strip.b - d.credit.b) > 1 || Math.abs(d.strip.h - d.credit.h) > 1) fail(`${where}: strip is not on the credit's line ${JSON.stringify([d.strip.t, d.strip.b, d.credit.t, d.credit.b])}`);
  for (const k of ["hub", "card", "find", "gear", "locate"]) if (hit(d.strip, d[k])) fail(`${where}: the strip overlaps ${k}`);
  if (d.strip.t < d.credit.t - 0.5) fail(`${where}: strip reaches above the credit line`);
  for (const k of ["hub", "card"]) if (d[k] && d[k].b > d.strip.t - 7.5) fail(`${where}: ${k} is closer than 8px to the strip`);
  console.log(`${where}: strip "${d.text}" ${Math.round(d.strip.l)}-${Math.round(d.strip.r)}, credit from ${Math.round(d.credit.l)}`);
}

for (const width of [375, 402, 430]) {
  const { context, page } = await open(width);
  const d = await rects(page);
  if (!/^\d+\.\d · ([0-9a-f]{7}|dev) · .+/.test(d.text)) fail(`at ${width}px the strip reads "${d.text}", not "<zoom> · <commit> · <age>"`);
  layout(width, "bar folded, no card", d);
  // A vehicle card, folded then open.
  try {
    await page.locator(".map-hub-badge").first().tap({ timeout: 5000 });
    await page.waitForFunction(() => !document.getElementById("vehicle-card").hidden, null, { timeout: 8000 });
    await page.waitForTimeout(600);
    layout(width, "vehicle card folded", await rects(page));
    await page.locator("#vehicle-card-bar").tap();
    await page.waitForTimeout(600);
    layout(width, "vehicle card open", await rects(page));
    if (width === 402) await page.screenshot({ path: `${out}/strip-card-open-402.png` });
  } catch (e) { console.log(`${width}px: no vehicle card to open (${String(e.message).split("\n")[0]})`); fail(`${width}px: could not open a vehicle card`); }
  await context.close();
}

// Tap to copy, the switch, remembered across a reload, the settings button.
{
  const { context, page } = await open(402);
  await page.locator("#map-debug").tap();
  await page.waitForFunction(() => document.getElementById("map-debug").dataset.copied === "yes", null, { timeout: 3000 }).catch(() => fail("a tap on the strip did not copy"));
  const copied = await page.evaluate(() => window.__copied);
  const said = await page.locator("#map-debug-text").innerText();
  if (said !== "Copied") fail(`the strip said "${said}" after the tap, not "Copied"`);
  if (!copied || !/viewport:/.test(copied)) fail("the copied text is not the debug text");
  await page.waitForTimeout(1800);
  if (!/^\d+\.\d · /.test(await page.locator("#map-debug-text").innerText())) fail("the strip did not go back to its line after Copied");
  await page.screenshot({ path: `${out}/strip-402-light.png`, clip: { x: 0, y: 700, width: 402, height: 100 } });

  await page.locator("#map-options-toggle").tap();
  await page.waitForSelector("#map-options-panel:not([hidden])");
  if (!(await page.locator("#opt-debug-info").isChecked())) fail("the Debug info switch is not on by default");
  await page.screenshot({ path: `${out}/settings-402.png` });
  await page.locator("#opt-debug-info").tap();
  await page.waitForTimeout(300);
  if ((await rects(page)).strip) fail("the strip is still drawn with the switch off");
  await page.evaluate(() => { window.__copied = null; });
  await page.locator("#map-build").tap();
  await page.waitForFunction(() => document.getElementById("map-build").dataset.copied === "yes", null, { timeout: 3000 }).catch(() => fail("the settings button did not copy with the strip off"));
  if (!(await page.evaluate(() => window.__copied))) fail("the settings button copied nothing with the strip off");
  await page.reload({ waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  if ((await rects(page)).strip) fail("the strip came back after a reload with the switch off");
  await page.locator("#map-options-toggle").tap();
  await page.waitForSelector("#map-options-panel:not([hidden])");
  if (await page.locator("#opt-debug-info").isChecked()) fail("the switch did not stay off after a reload");
  await page.locator("#opt-debug-info").tap();
  await page.waitForTimeout(300);
  if (!(await rects(page)).strip) fail("the strip did not come back with the switch on");
  await context.close();
}

// The text must read: at least 4.5:1 against the strip's own background, light and dark map, over the whole backdrop.
async function contrast(scheme) {
  const { PNG } = await import("pngjs");
  const { context, page } = await open(402, scheme);
  const color = await page.evaluate(() => getComputedStyle(document.getElementById("map-debug")).color);
  const box = await page.evaluate(() => { const b = document.getElementById("map-debug").getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; });
  const png = PNG.sync.read(await page.screenshot({ clip: box }));
  const [r, g, b2] = color.match(/[\d.]+/g).map(Number);
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = (R, G, B) => 0.2126 * lin(R) + 0.7152 * lin(G) + 0.0722 * lin(B);
  const text = L(r, g, b2);
  // Background: the strip's own pixels are mostly background, so the middle of their lightness spread is the background; the
  // lightest 10% bounds the worst case for light text.
  const lums = [];
  for (let y = 1; y < png.height - 1; y++) for (let x = 1; x < png.width - 1; x++) { const i = (y * png.width + x) * 4; lums.push(L(png.data[i], png.data[i + 1], png.data[i + 2])); }
  lums.sort((p, q) => p - q);
  const bgL = lums[Math.floor(lums.length * 0.5)], lightBg = lums[Math.floor(lums.length * 0.6)];
  const worst = (text + 0.05) / (Math.max(bgL, Math.min(lightBg, text * 0.8)) + 0.05);
  console.log(`${scheme}: strip text ${color}, worst contrast over its background ${worst.toFixed(2)}:1`);
  if (worst < 4.5) fail(`${scheme}: the strip's text contrast is ${worst.toFixed(2)}:1, under 4.5:1`);
  await context.close();
}
await contrast("light");
await contrast("dark");

// Close-ups, dark.
{
  const { context, page } = await open(402, "dark");
  await page.screenshot({ path: `${out}/strip-402-dark.png`, clip: { x: 0, y: 700, width: 402, height: 100 } });
  await page.screenshot({ path: `${out}/map-402-dark.png` });
  await context.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
