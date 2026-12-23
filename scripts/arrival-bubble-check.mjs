// Renders the static marker mockups in mock/ (WebKit): the map background from the preview, a picture per option, a 7-scene sheet.
// Usage: PREVIEW_URL=https://... node scripts/arrival-bubble-check.mjs [outDir]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { webkit } from "playwright";

const out = process.argv[2] || "arrival-bubble-results";
fs.mkdirSync(out, { recursive: true });
const mock = path.resolve("mock");
const browser = await webkit.launch();
const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
const bgFile = path.join(mock, "bg.png");
if (!fs.existsSync(bgFile) && base) {
  const ctx = await browser.newContext({ viewport: { width: 370, height: 290 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: "dark", timezoneId: "America/Denver" });
  const page = await ctx.newPage();
  const centre = [39.7454, -104.9938];
  await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), centre);
  await page.goto(`${base}/`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30000 });
  await page.evaluate(([c]) => window.__leafletMap.setView(c, 15, { animate: false }), [centre]);
  await page.waitForTimeout(9000);
  await page.addStyleTag({ content: ".leaflet-marker-pane,.leaflet-shadow-pane,.leaflet-overlay-pane,.leaflet-control-container,.leaflet-popup-pane,.leaflet-tooltip-pane{display:none!important} body>*:not(#map){visibility:hidden!important} #map{position:fixed!important;inset:0!important;width:370px!important;height:290px!important}" });
  await page.evaluate(() => window.__leafletMap.invalidateSize());
  await page.waitForTimeout(4000);
  await page.screenshot({ path: bgFile });
  await ctx.close();
  console.log("background taken");
}
fs.copyFileSync(bgFile, path.join(out, "bg.png"));
const shoot = async (file, vp, dsf, fn) => {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: dsf, colorScheme: "dark" });
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(path.join(mock, file)).href);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  await fn(page);
  await ctx.close();
};
await shoot("stills.html", { width: 900, height: 700 }, 3, async (page) => {
  for (const k of "ABCDEFG") await page.locator(`#still-${k}`).screenshot({ path: path.join(out, `option-${k}.png`) });
});
await shoot("sheet.html", { width: 860, height: 1200 }, 2, async (page) => {
  await page.locator("body").screenshot({ path: path.join(out, "all.png") });
});
await shoot("index.html", { width: 402, height: 874 }, 3, async (page) => {
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  console.log("page scrollWidth", sw);
  await page.screenshot({ path: path.join(out, "page.png"), fullPage: true });
});
await browser.close();
console.log("done");
