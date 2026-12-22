import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { KEY, loadRatings, saveRatings, tap, ranking, rankLabel, ratingsText } from "../public/dark-ratings.mjs";
import { SPOTS } from "../tiles/variants.mjs";

const ids = "abcdefghijklmn".split("");
const names = Object.fromEntries(ids.map((id) => [id, `Option ${id}`]));
const memory = (seed) => { const m = new Map(seed ? [[KEY, seed]] : []); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), m }; };

test("tapping a score sets it, another score changes it, the same score clears it", () => {
  let r = {};
  r = tap(r, "c", 7); assert.deepEqual(r, { c: 7 });
  r = tap(r, "c", 4); assert.deepEqual(r, { c: 4 });
  r = tap(r, "c", 4); assert.deepEqual(r, {});
  assert.deepEqual(tap({ a: 1 }, "a", 11), { a: 1 }, "11 is not a score");
  const before = { a: 3 }; tap(before, "a", 3); assert.deepEqual(before, { a: 3 }, "never changes its input");
});

test("ratings survive a save and a load; junk and unknown ids are dropped", () => {
  const s = memory();
  assert.equal(saveRatings(s, { a: 3, n: 10 }), true);
  assert.deepEqual(loadRatings(s, ids), { a: 3, n: 10 });
  assert.deepEqual(loadRatings(memory("not json"), ids), {});
  assert.deepEqual(loadRatings(memory(JSON.stringify({ a: 0, b: 11, c: 2.5, d: "7", e: 5, zz: 4 })), ids), { e: 5 });
  assert.deepEqual(loadRatings(null, ids), {});
});

test("a browser that refuses storage does not break anything", () => {
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); } };
  assert.deepEqual(loadRatings(broken, ids), {});
  assert.equal(saveRatings(broken, { a: 1 }), false);
});

test("ranking: best first, ties share a rank and go by letter", () => {
  const r = ranking({ n: 9, c: 7, f: 7, a: 4, b: 9 }, ids);
  assert.deepEqual(r.map((x) => [x.id, x.rank, x.tie]), [["b", 1, true], ["n", 1, true], ["c", 3, true], ["f", 3, true], ["a", 5, false]]);
  assert.deepEqual(r.map(rankLabel), ["T1", "T1", "T3", "T3", "5"]);
  assert.deepEqual(ranking({}, ids), []);
});

test("copy text: letter, name and score, best first, with the tie marked and the unrated listed", () => {
  const text = ratingsText({ n: 9, c: 7, f: 7, a: 4 }, ids, names);
  assert.equal(text.split("\n")[0], "Dark map ratings, 4 of 14 rated (10 is best)");
  assert.deepEqual(text.split("\n").slice(1, 5), ["1. N - Option n - 9/10", "T2. C - Option c - 7/10", "T2. F - Option f - 7/10", "4. A - Option a - 4/10"]);
  assert.equal(text.split("\n")[5], "Not rated: B, D, E, G, H, I, J, K, L, M");
  assert.equal(ratingsText({}, ids, names), "Dark map ratings, 0 of 14 rated (10 is best)\nNothing rated yet.");
  assert.ok(!ratingsText(Object.fromEntries(ids.map((id) => [id, 5])), ids, names).includes("Not rated"));
});

test("the page and the tile list use the same centre for 16th & California, the station's GTFS location", () => {
  const js = fs.readFileSync(new URL("../public/dark-options.js", import.meta.url), "utf8");
  const m = js.match(/downtown: \[([-\d.]+), ([-\d.]+)\]/);
  const d = SPOTS.find((s) => s.name === "downtown");
  assert.deepEqual([Number(m[1]), Number(m[2])], [d.lat, d.lng]);
  // RTD GTFS stop 34114 "16th Street / California Station": 39.744864, -104.992508 (within 20 m)
  const metres = Math.hypot((d.lat - 39.744864) * 111_320, (d.lng + 104.992508) * 111_320 * Math.cos((39.7449 * Math.PI) / 180));
  assert.ok(metres < 20, `${metres} m from the station`);
});

test("the page has no Pick this button and sets no overflow-x on the page", () => {
  const js = fs.readFileSync(new URL("../public/dark-options.js", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../public/dark-options.css", import.meta.url), "utf8");
  assert.ok(!/Pick this|do-pick/.test(js + css));
  assert.ok(!/overflow-x\s*:\s*hidden/.test(css));
});
