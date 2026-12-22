// BRANCH ONLY (wide-tiles). The pictures for judging the look of the dark wide tiles, with made-up vehicles spread across the
// district so the route badges show against the land colour. Dark 402x874 at 2x: zoom 9, 10, 11, 12 on downtown and zoom 10
// and 11 on the northwest and southeast corners of the district; dark 1920x1080: zoom 9, 10, 11 on downtown; light 402x874:
// zoom 9 and 10 on downtown (light is unchanged). Nothing is asserted here.
// Usage: PREVIEW_URL=http://127.0.0.1:8080 node look.mjs <outDir> [light]   ("light": include the light pictures)
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";
import { useFixedFeed, row } from "../../scripts/test-feed.mjs";
import { readCoverage, districtBox, xToLon, yToLat, DOWNTOWN } from "../../tiles/make-wide.mjs";

const url = process.env.PREVIEW_URL;
const outDir = process.argv[2] || "look";
const withLight = process.argv[3] === "light";
await mkdir(outDir, { recursive: true });

const d = districtBox(readCoverage(), 13);
const lon = (x) => xToLon(x, 13), lat = (y) => yToLat(y, 13);
const CENTRES = { downtown: [DOWNTOWN.lat, DOWNTOWN.lng], "far-northwest": [lat(d.y0), lon(d.x0)], "far-southeast": [lat(d.y1), lon(d.x1)] };

// Made-up vehicles: a jittered grid over the district box (the same ones on every picture), the first few at downtown.
const ROUTES = ["15", "20", "0", "16", "A", "B", "E", "FF1", "H", "L", "72", "88"];
const vehicles = () => {
  const rows = [];
  let n = 0;
  const south = lat(d.y1), north = lat(d.y0), west = lon(d.x0), east = lon(d.x1);
  const NX = 9, NY = 11;
  for (let i = 0; i < NX; i++) for (let j = 0; j < NY; j++) {
    const jx = ((i * 7 + j * 3) % 5) / 5 - 0.4, jy = ((i * 5 + j * 11) % 7) / 7 - 0.4;
    const la = south + ((j + 0.5 + jy * 0.6) / NY) * (north - south), lo = west + ((i + 0.5 + jx * 0.6) / NX) * (east - west);
    rows.push(row({ id: `3${String(n).padStart(3, "0")}`, route: ROUTES[n % ROUTES.length], trip: `tv${n}`, lat: la, lng: lo }));
    n++;
  }
  for (const [dla, dlo] of [[0.004, 0.004], [-0.006, 0.01], [0.012, -0.008], [-0.01, -0.012]]) rows.push(row({ id: `3${String(n).padStart(3, "0")}`, route: ROUTES[n % ROUTES.length], trip: `tv${n}`, lat: DOWNTOWN.lat + dla, lng: DOWNTOWN.lng + dlo })), n++;
  return rows;
};

const SHOTS = [
  { scheme: "dark", w: 402, h: 874, phone: true, items: [["downtown", 9], ["downtown", 10], ["downtown", 11], ["downtown", 12], ["far-northwest", 10], ["far-northwest", 11], ["far-southeast", 10], ["far-southeast", 11]] },
  { scheme: "dark", w: 1920, h: 1080, phone: false, items: [["downtown", 9], ["downtown", 10], ["downtown", 11]] },
  ...(withLight ? [{ scheme: "light", w: 402, h: 874, phone: true, items: [["downtown", 9], ["downtown", 10]] }] : [])
];

const browser = await webkit.launch();
const done = [];
for (const s of SHOTS) {
  const context = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: s.phone ? 2 : 1, hasTouch: s.phone, isMobile: s.phone, colorScheme: s.scheme, serviceWorkers: "block" });
  const page = await context.newPage();
  await useFixedFeed(context, page, vehicles);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__leafletMap, null, { timeout: 30_000 });
  for (const [key, zoom] of s.items) {
    const [la, lo] = CENTRES[key];
    await page.evaluate(([a, b, z]) => window.__leafletMap.setView([a, b], z, { animate: false }), [la, lo, zoom]);
    await page.waitForFunction(() => !document.querySelector(".leaflet-tile-loading"), null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(6000); // a scripted snapshot arrives every 5 s
    const badges = await page.evaluate(() => document.querySelectorAll(".leaflet-marker-icon, .vehicle, .bus-badge").length);
    const name = `${s.scheme}-z${zoom}-${s.w}x${s.h}-${key}`;
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    done.push({ name, markers: badges });
    console.log(`${name}: ${badges} marker elements`);
  }
  await context.close();
}
await browser.close();
await writeFile(path.join(outDir, "look.json"), JSON.stringify({ centres: CENTRES, done }, null, 2));
process.exit(0); // the scripted feed's timers would keep the process alive
