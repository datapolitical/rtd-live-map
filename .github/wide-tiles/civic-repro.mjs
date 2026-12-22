// BRANCH ONLY (wide-tiles). Reproduces the reading behind the spacing check's "FAIL spacing: missing: civic": the station bar
// draws a station's half only while a vehicle is assigned there (hubIsVisible in public/map.js). Feeds the page three
// scripted snapshots and reports which halves of the bar exist, with the same "missing" test the old check used.
// Exit 1 unless the reading holds: no vehicle at Civic Center -> no Civic half; none at either -> no bar; both -> both.
// Usage: PREVIEW_URL=... node civic-repro.mjs
import { webkit } from "playwright";
import { useFixedFeed, row, UNION_POINTS, CIVIC_POINTS, stationRows } from "../../scripts/test-feed.mjs";

const url = process.env.PREVIEW_URL;
const far = row({ id: "2600", route: "15", trip: "tfar", lat: 39.70, lng: -104.95 });
const union = UNION_POINTS.map(([lat, lng], i) => row({ id: `24${10 + i}`, route: "15", trip: `tu${i}`, lat, lng }));
const CASES = [
  { name: "a vehicle at Union Station only", rows: () => [...union, far], expect: { union: true, civic: false } },
  { name: "no vehicle at either station (the small hours)", rows: () => [far], expect: { union: false, civic: false } },
  { name: "vehicles at both stations (the fixed data)", rows: stationRows, expect: { union: true, civic: true } }
];
const browser = await webkit.launch();
let ok = true;
for (const c of CASES) {
  const context = await browser.newContext({ viewport: { width: 402, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await useFixedFeed(context, page, c.rows);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  await page.evaluate(() => window.__leafletMap.setView([39.7455, -104.9925], 15, { animate: false }));
  await page.waitForFunction(() => document.getElementById("map-status-text")?.textContent === "now", null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const seen = await page.evaluate(() => {
    const drawn = (sel) => { const e = document.querySelector(sel); return !!e && e.getBoundingClientRect().height > 0; };
    return { bar: drawn("#map-hub-strip"), union: drawn(".map-hub-slot-union"), civic: drawn(".map-hub-slot-civic") };
  });
  const missing = ["bar", "union", "civic"].filter((k) => !seen[k]);
  const holds = seen.union === c.expect.union && seen.civic === c.expect.civic && seen.bar === (c.expect.union || c.expect.civic);
  console.log(`${holds ? "CONFIRMED" : "NOT AS READ"} - ${c.name}: bar ${seen.bar}, union ${seen.union}, civic ${seen.civic}; the old check would say "missing: ${missing.join(", ") || "nothing"}"`);
  if (!holds) ok = false;
  await context.close();
}
await browser.close();
process.exit(ok ? 0 : 1);
