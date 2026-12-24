// The Protomaps build the tile workflows draw from (scripts/tile-date.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildExists, chooseDate, recentDates } from "../scripts/tile-date.mjs";

const now = Date.UTC(2027, 0, 1, 5, 17); // the monthly run
const pinned = "20261219";
const only = (...dates) => async (date) => dates.includes(date);

test("the dates tried go back over the new year, newest first", () => {
  assert.deepEqual(recentDates(now, 2), ["20270101", "20261231", "20261230"]);
});

test("latest is the newest build there is, never the pinned one", async () => {
  assert.equal(await chooseDate("latest", { pinned, now, exists: only(pinned, "20261230", "20261231") }), "20261231");
});

test("pinned is kept while its build exists, and the newest is used after that", async () => {
  assert.equal(await chooseDate("pinned", { pinned, now, exists: only(pinned, "20261231") }), pinned);
  assert.equal(await chooseDate("pinned", { pinned, now, exists: only("20261231") }), "20261231");
});

test("a date asked for by hand is used or refused, never swapped", async () => {
  assert.equal(await chooseDate("20261230", { pinned, now, exists: only("20261230") }), "20261230");
  await assert.rejects(chooseDate("20261201", { pinned, now, exists: only("20261231") }), /no Protomaps build for 20261201/);
  await assert.rejects(chooseDate("$(date)", { pinned, now, exists: async () => true }), /is not latest, pinned or a date/);
  await assert.rejects(chooseDate("latest", { pinned, now, exists: only() }), /no Protomaps build found/);
});

test("a build is there when its first bytes are a PMTiles file's; a server in trouble is not a missing build", async () => {
  const answer = (status, body) => async (url, { headers }) => {
    assert.equal(url, "https://x.test/20261231.pmtiles");
    assert.equal(headers.range, "bytes=0-6");
    return new Response(body, { status });
  };
  const ask = (fetchImpl) => buildExists("20261231", { fetchImpl, base: "https://x.test", tries: 2, waitMs: 0 });
  assert.equal(await ask(answer(206, "PMTiles")), true);
  assert.equal(await ask(answer(200, "PMTiles and the rest")), true);
  assert.equal(await ask(answer(200, "<html>")), false);
  assert.equal(await ask(answer(404, "")), false);
  assert.equal(await ask(answer(403, "")), false);
  await assert.rejects(ask(answer(503, "")), /HTTP 503/);
});

test("the workflows ask the script, and the monthly run gives all three sets of tiles one date", () => {
  const read = (name) => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");
  for (const name of ["tiles", "tiles-17", "tiles-wide", "tile-variants", "tuner-data"]) {
    assert.match(read(name), /node scripts\/tile-date\.mjs/, name);
    assert.doesNotMatch(read(name), /cat tiles\/DATA_DATE/, name);
  }
  assert.equal(read("tiles").match(/data_date: \$\{\{ needs\.extract\.outputs\.date \}\}/g)?.length, 2);
});
