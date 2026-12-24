import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { problems, sameSchedule, WATCH_MAX } from "../scripts/refresh-schedule.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8"));
const near = read("near-stops.json");
const trips = read("station-trips.json");
const stops = read("stops.json");
const some = (list, share) => list.slice(0, Math.floor(list.length * share));

test("the files in the repository are sound, and a service change's worth of difference is let through", () => {
  assert.deepEqual(problems("near-stops.json", near, near), []);
  assert.deepEqual(problems("station-trips.json", trips, trips), []);
  assert.deepEqual(problems("stops.json", stops, stops), []);
  assert.deepEqual(problems("near-stops.json", near, { ...near, feed: "next", groups: some(near.groups, 0.9) }), []);
  assert.deepEqual(problems("station-trips.json", trips, { ...trips, feed: "next", trips: trips.trips.map(([, ...rest]) => ["new", ...rest]) }), [], "new trip ids are what a service change is");
});

test("a broken feed is refused, and the reason says what is wrong", () => {
  assert.match(problems("near-stops.json", near, { ...near, groups: some(near.groups, 0.5) }).join(), new RegExp(`entries, was ${near.groups.length}$`));
  assert.match(problems("near-stops.json", near, { ...near, routes: [] }).join(), /0 routes/);
  assert.match(problems("near-stops.json", near, { ...near, v: 2 }).join(), /format 2, the page reads 1/);
  assert.match(problems("near-stops.json", near, { ...near, feed: "" }).join(), /no feed version/);
  assert.match(problems("station-trips.json", trips, { ...trips, trips: [] }).join(), /0 entries/);
  assert.match(problems("station-trips.json", trips, { ...trips, stations: { ...trips.stations, civic: [] } }).join(), /0 stops at civic/);
  assert.match(problems("station-trips.json", trips, { ...trips, stations: { union: trips.stations.union } }).join(), /0 stops at civic/);
  const tooMany = Array.from({ length: WATCH_MAX + 1 }, (_, i) => String(i));
  assert.match(problems("station-trips.json", trips, { ...trips, stations: { ...trips.stations, union: tooMany } }).join(), /41 stops at union/);
  assert.match(problems("stops.json", stops, { ...stops, places: some(stops.places, 0.5) }).join(), /entries, was/);
  assert.match(problems("stops.json", stops, { ...stops, trips: [116031094, 75, 0] }).join(), /75 trips, was \d{5}/);
  for (const junk of [null, undefined, "x"]) assert.equal(problems("near-stops.json", near, junk).length, 1);
  assert.ok(problems("near-stops.json", near, {}).length > 0);
});

test("RTD republishing the same schedule under a new version is no change; one stop more is", () => {
  assert.equal(sameSchedule(near, { ...near, feed: "a later version" }), true);
  assert.equal(sameSchedule(near, { ...near, groups: near.groups.slice(1) }), false);
  assert.equal(sameSchedule(null ?? undefined, near), false);
});
