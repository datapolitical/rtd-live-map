// The page opens on the slim line of station names (WebKit, scripted feed, 375/402/430 wide, dark and light at 402).
//   - the first paint is one slim line of two names (buttons, 44px or more, aria-expanded=false): no full box and no fold
//     animation ever shows on the strip before it
//   - a tap on Union Station opens that box and leaves Civic Center as a name; 15 s after the last touch it folds again
// Usage: PREVIEW_URL=https://... node scripts/station-start-check.mjs [outDir]
import fs from "node:fs";
import { webkit } from "playwright";
import { useFixedFeed, openRows } from "./test-feed.mjs";

const url = process.env.PREVIEW_URL;
if (!url) { console.log("No PREVIEW_URL: nothing to check."); process.exit(0); }
const out = process.argv[2] || "station-start-results";
fs.mkdirSync(out, { recursive: true });
let failed = false;
const fail = (m) => { failed = true; console.log("FAIL: " + m); };

const browser = await webkit.launch();

// Before anything is painted: notes whether a full box, the fold class or an animation ever showed on the strip.
const watchFlash = () => {
  window.__flash = { sections: 0, folding: false, animations: 0 };
  const note = () => {
    const strip = document.getElementById("map-hub-strip");
    if (!strip) return;
    if (strip.querySelector(".map-hub-section")) window.__flash.sections++;
    if (strip.classList.contains("map-hub-strip-folding")) window.__flash.folding = true;
    if (strip.getAnimations?.().length) window.__flash.animations++;
  };
  new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true });
};

const read = (page) => page.evaluate(() => {
  const strip = document.getElementById("map-hub-strip");
  const b = strip.getBoundingClientRect();
  return {
    shown: !strip.hidden, folded: strip.classList.contains("map-hub-strip-folded"), w: innerWidth, strip: { l: b.left, r: b.right, h: b.height },
    sections: [...strip.querySelectorAll(".map-hub-section")].map((e) => e.dataset.hubId),
    folds: [...strip.querySelectorAll(".map-hub-fold")].map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.hubFold, tag: e.tagName, expanded: e.getAttribute("aria-expanded"), text: e.textContent.trim(), h: r.height, l: r.left, r: r.right }; })
  };
});

for (const [width, scheme] of [[375, "dark"], [402, "dark"], [402, "light"], [430, "dark"]]) {
  const tag = (m) => `${width} ${scheme}: ${m}`;
  const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror: " + String(e.message).slice(0, 200)));
  const shot = (name) => page.screenshot({ path: `${out}/${name}-${width}-${scheme}.png` });
  await page.addInitScript(watchFlash);
  await useFixedFeed(context, page, openRows);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  await page.evaluate(() => window.__leafletMap.setView([39.7455, -104.9925], 15, { animate: false }));
  await page.waitForFunction(() => document.querySelectorAll(".map-hub-fold").length === 2, null, { timeout: 15_000 }).catch(() => fail(tag("the two station names did not appear")));
  await page.waitForTimeout(700);

  // First paint: one slim line, nothing else ever showed.
  let d = await read(page);
  if (d.sections.length || d.folds.length !== 2 || !d.folded) fail(tag(`the page did not open on the slim line: ${JSON.stringify({ sections: d.sections, folds: d.folds.length, folded: d.folded })}`));
  for (const f of d.folds) {
    if (f.tag !== "BUTTON" || f.expanded !== "false" || f.h < 43.5 || !/▾/.test(f.text)) fail(tag(`a name is not a 44px button with aria-expanded=false and a ▾: ${JSON.stringify(f)}`));
    if (f.l < 0 || f.r > d.w) fail(tag(`a name runs off the screen: ${JSON.stringify(f)}`));
  }
  if (!d.folds.some((f) => f.text.startsWith("Union Station")) || !d.folds.some((f) => f.text.startsWith("Civic Center"))) fail(tag(`the names read ${JSON.stringify(d.folds.map((f) => f.text))}`));
  const flash = await page.evaluate(() => window.__flash);
  if (flash.sections || flash.folding || flash.animations) fail(tag(`a full box, the fold class or an animation showed before or at the slim line: ${JSON.stringify(flash)}`));
  await shot("1-load");

  // A tap on Union Station opens it; Civic Center stays a name.
  await page.locator('.map-hub-fold[data-hub-fold="union"]').tap();
  await page.waitForTimeout(600);
  d = await read(page);
  if (d.sections.join() !== "union" || d.folds.length !== 1 || d.folds[0].id !== "civic" || d.folded) fail(tag(`after a tap on Union Station: ${JSON.stringify({ sections: d.sections, folds: d.folds.map((f) => f.id), folded: d.folded })}`));
  await shot("2-tapped-union");

  // Untouched, it folds again 15 s after the tap (the page's own clock; a little more for the next draw).
  await page.waitForTimeout(16_000);
  await page.waitForFunction(() => document.querySelectorAll(".map-hub-section").length === 0, null, { timeout: 6000 }).catch(() => fail(tag("the box did not fold again 15 s after the tap")));
  await page.waitForTimeout(1200); // past the fold glow
  await shot("3-folded-again");
  await context.close();
}
await browser.close();
console.log(failed ? "station-start-check: FAILED" : "station-start-check: ok");
process.exit(failed ? 1 : 0); // the scripted socket would otherwise keep the process alive
