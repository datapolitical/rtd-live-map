// The fixed feed of the browser checks (scripts/test-feed.mjs) must keep putting vehicles inside the catchment of
// both stations, or the spacing check would fail for a reason that is not the page's. The stations are read from
// public/map.js itself, so a moved polygon breaks this test instead of the check.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { UNION_POINTS, CIVIC_POINTS, OPEN_POINTS, stationRows, row } from "../scripts/test-feed.mjs";

const source = readFileSync(new URL("../public/map.js", import.meta.url), "utf8");
const start = source.indexOf("const HUBS = [");
const end = source.indexOf("\n];", start);
assert.ok(start > 0 && end > start, "HUBS not found in public/map.js");
const HUBS = new Function(`return ${source.slice(start + "const HUBS = ".length, end + 3)}`)();

function inside(polygon, lat, lng) {
  let ins = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [latI, lngI] = polygon[i];
    const [latJ, lngJ] = polygon[j];
    if ((latI > lat) !== (latJ > lat) && lng < ((lngJ - lngI) * (lat - latI)) / (latJ - latI) + lngI) ins = !ins;
  }
  return ins;
}
const hub = (id) => HUBS.find((h) => h.id === id);

test("the fixed vehicles sit inside the Union Station and Civic Center catchments", () => {
  for (const [lat, lng] of UNION_POINTS) assert.ok(inside(hub("union").catchment, lat, lng), `Union point ${lat},${lng}`);
  for (const [lat, lng] of CIVIC_POINTS) assert.ok(inside(hub("civic").catchment, lat, lng), `Civic point ${lat},${lng}`);
  assert.ok(!hub("union").minVehicles && !hub("civic").minVehicles, "a station that needs several vehicles would need more fixed ones");
});

test("the far vehicle is in no station", () => {
  const far = stationRows().at(-1);
  for (const h of HUBS) assert.ok(!inside(h.catchment, far[5], far[4]), `far vehicle is inside ${h.id}`);
});

test("the open buses are in no station, and one route has several", () => {
  for (const [id, , lat, lng] of OPEN_POINTS) for (const h of HUBS) assert.ok(!inside(h.catchment, lat, lng), `bus ${id} is inside ${h.id}`);
  assert.ok(OPEN_POINTS.filter(([, route]) => route === "15").length >= 2);
});

test("a row has the 23 columns of the relay's list", () => {
  assert.equal(row({ id: "1", lat: 39.7, lng: -105 }).length, 23);
});
