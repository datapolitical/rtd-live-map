// One screenshot of the preview as a person at 16th & Stout would see it: WebKit, 402 wide, dark, zoom 15, live data.
// Also prints how many bubbles are drawn (never more than the cap) and what is watched.
// Usage: PREVIEW_URL=https://... node scripts/cap-shot.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to do."); process.exit(0); }
const out = process.argv[2] || "cap-shot-results";
fs.mkdirSync(out, { recursive: true });
const at = [39.7454, -104.9938];
const browser = await webkit.launch();
const context = await browser.newContext({
  viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: "dark",
  geolocation: { latitude: at[0], longitude: at[1] }, permissions: ["geolocation"]
});
const page = await context.newPage();
await page.goto(url, { waitUntil: "commit" });
await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
await page.evaluate(([la, lo]) => window.__leafletMap.setView([la, lo], 15, { animate: false }), at);
await page.waitForFunction(() => document.querySelectorAll(".arr-dot").length > 0, null, { timeout: 60_000 }).catch(() => console.log("no bubble appeared in 60 s"));
await page.waitForTimeout(4000);
const info = await page.evaluate(() => ({ bubbles: [...document.querySelectorAll(".arr-dot")].map((d) => d.textContent), stops: window.__arrivalStops?.length, zoom: window.__leafletMap.getZoom() }));
console.log(JSON.stringify(info));
await page.screenshot({ path: `${out}/stout-z15-dark-402.png`, animations: "disabled", timeout: 20_000 });
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
process.exit(0);
