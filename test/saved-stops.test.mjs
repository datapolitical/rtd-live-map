import assert from "node:assert/strict";
import test from "node:test";
import { SAVED_KEY, createSavedStops, savedStopsHtml } from "../public/saved-stops.mjs";

const storageOf = (text = null) => {
  const map = new Map(text === null ? [] : [[SAVED_KEY, text]]);
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
};
const street = { id: "10007", name: "Main St <1st>", dir: "westbound", ids: ["10007"], routes: ["15"] };
const station = { id: "30", name: "Broadway Station", dir: "", ids: ["30", "40"], routes: ["E"] };

test("the star saves a stop and takes it out again; the order is the order of saving", () => {
  const storage = storageOf();
  const saved = createSavedStops(storage);
  assert.equal(saved.has(street), false);
  assert.equal(saved.toggle(street), true);
  assert.equal(saved.toggle(station), true);
  assert.deepEqual(createSavedStops(storage).list(), [{ id: "10007", name: "Main St <1st>", sub: "Westbound · stop 10007" }, { id: "30", name: "Broadway Station", sub: "" }], "there on the next visit");
  assert.equal(saved.toggle(street), false);
  assert.deepEqual(saved.list().map((s) => s.id), ["30"]);
  saved.toggle(station);
  assert.equal(storage.map.size, 0, "nothing saved, nothing left behind");
});

test("a station is known by any of its stops", () => {
  const saved = createSavedStops(storageOf());
  saved.toggle(station);
  const next = { ...station, id: "29", ids: ["29", "30", "40"] }; // a new gate came first
  assert.equal(saved.has(next), true);
  assert.equal(saved.toggle(next), false);
  assert.deepEqual(saved.list(), []);
});

test("storage that is blocked, full or holds something else never breaks the page", () => {
  for (const text of ["{", "[]", '{"v":2,"stops":[{"id":"1","name":"x"}]}', '{"v":1,"stops":{}}', "null"]) assert.deepEqual(createSavedStops(storageOf(text)).list(), [], text);
  assert.deepEqual(createSavedStops(storageOf('{"v":1,"stops":[null,{"id":5,"name":"x"},{"id":"6"},{"id":"7","name":"ok","sub":9}]}')).list(), [{ id: "7", name: "ok", sub: "" }]);
  const refuses = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("blocked"); } };
  for (const storage of [null, refuses]) {
    const saved = createSavedStops(storage);
    assert.equal(saved.toggle(street), true);
    assert.equal(saved.has(street), true, "until the page is closed");
  }
});

test("another tab's change is read when the browser tells of it", () => {
  const storage = storageOf();
  const here = createSavedStops(storage), there = createSavedStops(storage);
  there.toggle(street);
  assert.equal(here.has(street), false);
  here.reload();
  assert.equal(here.has(street), true);
});

test("the rows: nothing with none saved, RTD's text escaped, a stop that is no longer in the file can be taken out", () => {
  assert.equal(savedStopsHtml([]), "");
  const list = [{ id: "10007", name: "Main St <1st>", sub: "Westbound · stop 10007" }, { id: "9", name: "Old stop", sub: "stop 9" }];
  const before = savedStopsHtml(list);
  assert.match(before, /aria-label="Saved stops"/);
  assert.match(before, /data-find="stop" data-stop="10007".*Main St &lt;1st&gt;.*Westbound · stop 10007.*data-find="stop" data-stop="9"/s);
  const after = savedStopsHtml(list, { byStop: new Map([["10007", {}]]) });
  assert.match(after, /data-find="stop" data-stop="10007"/);
  assert.match(after, /data-find="gone" data-stop="9".*Tap to remove/s);
});
