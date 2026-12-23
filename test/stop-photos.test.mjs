import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import test from "node:test";
import { captionFor, decodePhotoList, photoFor, stopPhotoFor } from "../public/stop-photos.mjs";

const FILE = { v: 1, base: "https://photos.example.test/v1/", ids: [100, 200, 300], names: ["Main St & 1st Ave", "Main St & 2nd Ave", "Elm St & 3rd Ave"], dirs: ["west", "", "northeast"] };
const list = decodePhotoList(FILE);

const NOW = 1_800_000_000_000;
const nowS = NOW / 1000;
const place = (...ids) => ({ lat: 39.74, lng: -104.99, ids, codes: [] });
const message = (stops, over = {}) => ({ kind: "stops", at: NOW, receivedAt: NOW, feed: nowS - 10, stops, ...over });
const bus = (over = {}) => ({ tripId: "t1", routeId: "15", ...over });
const comingAt = (stopId, seconds = 240, trip = "t1") => message({ [stopId]: { times: [[trip, nowS + seconds, "15"]] } });
const ask = (over = {}) => stopPhotoFor({ vehicle: bus(), places: [place("100")], message: comingAt("100"), now: NOW, list, ...over });

test("the photo list: format and lookup", () => {
  assert.equal(list.base, FILE.base);
  assert.deepEqual(photoFor(list, "100"), { id: "100", name: "Main St & 1st Ave", dir: "west", url: "https://photos.example.test/v1/100.webp" });
  assert.equal(photoFor(list, 100).url, "https://photos.example.test/v1/100.webp");
  assert.equal(photoFor(list, "999"), null);
  assert.equal(photoFor(null, "100"), null);
});

test("a stop picked in the card's list is matched by its stop id, never by its name", () => {
  assert.equal(photoFor(list, "100").id, "100");
  assert.equal(photoFor(list, "200").name, "Main St & 2nd Ave");
  assert.equal(photoFor(list, "Main St & 1st Ave"), null, "a name is not an id");
  assert.equal(photoFor(list, undefined), null, "a stop with no id");
  assert.equal(photoFor(list, ""), null);
  assert.equal(photoFor(list, "s1"), null, "a stop with no photo");
  // no position, no bubble, no nearby places are needed for a picked stop: photoFor is all it takes
  assert.equal(stopPhotoFor({ vehicle: bus(), places: [], message: null, now: NOW, list }), null, "the nearby rule still needs all of them");
});

test("the photo list: anything that is not the format is refused", () => {
  assert.equal(decodePhotoList(null), null);
  assert.equal(decodePhotoList({ ...FILE, v: 2 }), null);
  assert.equal(decodePhotoList({ ...FILE, base: "http://photos.example.test/v1/" }), null, "not https");
  assert.equal(decodePhotoList({ ...FILE, base: "https://photos.example.test/v1" }), null, "no trailing slash");
  assert.equal(decodePhotoList({ ...FILE, names: ["only one"] }), null, "columns of different lengths");
  assert.equal(decodePhotoList({ ...FILE, dirs: undefined }), null);
  const odd = decodePhotoList({ ...FILE, ids: [100, "x", 300], names: ["a", "b", ""], dirs: ["", "", ""] });
  assert.deepEqual([...odd.byId.keys()], ["100"], "a bad id or an empty name is left out, the rest stay");
});

test("the caption is one short line: name, then the way vehicles travel when RTD names one", () => {
  assert.equal(captionFor(photoFor(list, "100")), "Main St & 1st Ave · heading west");
  assert.equal(captionFor(photoFor(list, "200")), "Main St & 2nd Ave");
});

test("the button is for the stop the minutes bubble uses", () => {
  assert.equal(ask().id, "100");
  // two chosen places: the bus's next call is at the second, so that stop's photo
  assert.equal(ask({ places: [place("100"), place("300")], message: comingAt("300") }).id, "300");
  // a stop id of a station's several gates: the gate the minutes are for
  assert.equal(ask({ places: [place("100", "200")], message: comingAt("200") }).id, "200");
  // a bus due at two chosen places: the nearest chosen one that is still ahead, as the bubble does
  const both = message({ 100: { times: [["t1", nowS + 300, "15"]] }, 300: { times: [["t1", nowS + 120, "15"]] } });
  assert.equal(ask({ places: [place("100"), place("300")], message: both }).id, "100");
});

test("no button: position unknown, or nothing chosen nearby", () => {
  assert.equal(ask({ places: [] }), null);
  assert.equal(ask({ places: undefined }), null);
  assert.equal(ask({ message: null }), null);
});

test("no button: the stop has no photo, or the list is not loaded", () => {
  assert.equal(ask({ places: [place("999")], message: comingAt("999") }), null);
  assert.equal(ask({ list: null }), null);
});

test("no button: this bus is not coming to a chosen stop", () => {
  assert.equal(ask({ message: comingAt("100", 240, "another-trip") }), null);
  assert.equal(ask({ message: comingAt("500") }), null, "coming to a stop that is not chosen");
  assert.equal(ask({ message: comingAt("100", -60) }), null, "the call has passed");
  assert.equal(ask({ message: comingAt("100", 900) }), null, "over the longest wait the bubble shows");
  assert.equal(ask({ message: message({ 100: { times: [["t1", nowS + 240, "15"]], skipped: ["t1"] } }) }), null, "skipped or canceled");
});

test("no button: where the bubble is never drawn", () => {
  assert.equal(ask({ vehicle: bus({ tripId: "" }) }), null, "no trip");
  assert.equal(ask({ vehicle: bus({ routeId: "" }) }), null, "no route");
  assert.equal(ask({ vehicle: bus({ inferredRouteId: "20" }) }), null, "a guessed route");
  assert.equal(ask({ vehicle: bus({ positionUncertain: true }) }), null);
  assert.equal(ask({ vehicle: bus({ atGarage: true }) }), null);
  assert.equal(ask({ vehicle: null }), null);
});

test("no button: stale predictions", () => {
  assert.equal(ask({ message: comingAt("100", 240) && { ...comingAt("100"), feed: nowS - 400 } }), null, "RTD's own feed is old");
  assert.equal(ask({ message: { ...comingAt("100"), receivedAt: NOW - 120_000 } }), null, "the relay's last answer is old");
  assert.equal(ask({ message: { ...comingAt("100"), problem: "x" } }), null);
});

test("the shipped list, when present, decodes, is small, and names only the photo host", { skip: !existsSync(new URL("../public/stop-photos.json", import.meta.url)) }, () => {
  const url = new URL("../public/stop-photos.json", import.meta.url);
  const text = readFileSync(url, "utf8");
  const shipped = decodePhotoList(JSON.parse(text));
  assert.ok(shipped, "decodes");
  assert.ok(statSync(url).size < 400_000, `${statSync(url).size} bytes is not small`);
  assert.ok(shipped.byId.size > 6000);
  assert.match(shipped.base, /^https:\/\/[a-z0-9-]+\.pages\.dev\/v\d+\/$/);
  const ids = JSON.parse(text).ids;
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), "ids sorted");
  assert.equal(new Set(ids).size, ids.length, "ids unique");
});
