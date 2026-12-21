// Stale saved page: opens the live preview with an old tile version injected into index.html (what a phone
// holding last month's saved copy sees) and checks that the tiles still draw within a few seconds, at zoom 15
// (image files) and zoom 16 (archive reader). Also checks that an unknown tile address is a real 404.
// Usage: PREVIEW_URL=https://preview-live.chrisfnicholson.com node scripts/stale-tile-check.mjs
import { webkit } from "playwright";

const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
if (!base) { console.log("No PREVIEW_URL: nothing to do."); process.exit(0); }
const CENTER = [39.7502, -104.9962];
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };

const html = await (await fetch(`${base}/`)).text();
const current = (html.match(/<meta name="tile-version" content="([^"]+)"/) || [])[1];
if (!current) { console.log("The preview has no tile version: nothing to check."); process.exit(0); }
const stale = "0123456789";

const missing = await fetch(`${base}/tiles/img/${stale}/dark/15/1/1.webp`);
if (missing.status !== 404) fail(`an unknown tile answered ${missing.status}, not 404`);

const browser = await webkit.launch();
for (const zoom of [15, 16]) {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 2, colorScheme: "dark", serviceWorkers: "block" });
  const page = await context.newPage();
  // The saved page names an old tile set: rewrite the meta tag the moment the parser creates it.
  await page.addInitScript((old) => {
    const fix = () => { const m = document.querySelector('meta[name="tile-version"]'); if (m) { m.content = old; return true; } return false; };
    if (!fix()) new MutationObserver((_, obs) => { if (fix()) obs.disconnect(); }).observe(document, { childList: true, subtree: true });
  }, stale);
  await page.addInitScript((c) => localStorage.setItem("rtd-map-last-place", JSON.stringify(c)), CENTER);
  page.on("console", (m) => { if (m.type() === "error") console.log("console: " + m.text().slice(0, 200)); });
  page.on("pageerror", (e) => console.log("pageerror: " + e.message.slice(0, 200)));
  await page.goto(`${base}/`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__leafletMap || window.__earlyMap, null, { timeout: 30_000 });
  await page.evaluate(([c, z]) => (window.__leafletMap || window.__earlyMap).setView(c, z, { animate: false }), [CENTER, zoom]);
  const shown = () => page.evaluate((z) => {
    const imgs = [...document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile")].filter((i) => i.naturalWidth > 0);
    return { drawn: imgs.length, meta: document.querySelector('meta[name="tile-version"]').content };
  }, zoom);
  let result = { drawn: 0 };
  for (let i = 0; i < 16 && result.drawn < 2; i++) { await page.waitForTimeout(500); result = await shown(); }
  console.log(`zoom ${zoom}: ${result.drawn} tile image(s) drawn, tile version now ${result.meta}`);
  if (result.drawn < 2) { fail(`zoom ${zoom}: no tiles drawn with a stale tile version`); await page.screenshot({ path: `stale-z${zoom}.png` }).catch(() => {}); }
  if (result.meta !== current) fail(`zoom ${zoom}: the page did not switch to ${current}`);
  await context.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
