import assert from "node:assert/strict";
import test from "node:test";
import { OLD_DATA_S, SNAPSHOT_FORMAT, STALE_RECONNECT_MS, dataAgeSeconds, readableSnapshot, resolveSelection, snapshotStamp, vehicleReportTime, watchdogAction, withSelectedVehicle } from "../public/live-status.mjs";
import { cardHeadHtml, dataOldWords, statusPill } from "../public/display.mjs";
import { hasPosition, classifyMessage } from "../public/relay.mjs";

const keyOf = (v) => (v.tripId ? `trip:${v.tripId}` : `veh:${v.id}`);
const bus = (id, tripId) => ({ id, tripId, lat: 39.7, lng: -105, timestamp: 0, routeId: "15" });

test("selection: the same bus on its next trip keeps the selection under the new key", () => {
  const sel = { key: "trip:t1", vehicleId: "1515", seenAt: 100 };
  const found = resolveSelection(sel, [bus("1515", "t2"), bus("9", "x")], keyOf, 200);
  assert.equal(found.gone, false);
  assert.equal(found.key, "trip:t2");
  assert.equal(found.seenAt, 200);
});

test("selection: the trip key wins when the relay switched feeds and the vehicle id changed", () => {
  const sel = { key: "trip:t1", vehicleId: "1515", seenAt: 100 };
  const found = resolveSelection(sel, [bus("GUID-77", "t1")], keyOf, 200);
  assert.equal(found.gone, false);
  assert.equal(found.key, "trip:t1");
  assert.equal(found.vehicleId, "GUID-77");
});

test("selection: a vehicle gone from the list is gone, keeps its last-seen time, and resumes if it returns", () => {
  let sel = { key: "trip:t1", vehicleId: "1515", seenAt: 100, gone: false };
  const gone = resolveSelection(sel, [bus("9", "x")], keyOf, 300);
  assert.equal(gone.gone, true);
  assert.equal(gone.key, "trip:t1");
  assert.equal(gone.seenAt, 100, "last seen is when it was last listed, not now");
  sel = { ...sel, ...gone };
  assert.equal(resolveSelection(sel, [bus("1515", "t1")], keyOf, 400).gone, false);
  assert.equal(resolveSelection(sel, [bus("1515", "t5")], keyOf, 400).key, "trip:t5");
});

test("selection: the list is the relay's whole list, so a vehicle merely hidden elsewhere is not gone", () => {
  // renderVehicles passes every vehicle, before the option and view filters.
  const sel = { key: "trip:t1", vehicleId: "1515", seenAt: 100 };
  assert.equal(resolveSelection(sel, [bus("1515", "t1")], keyOf, 200).gone, false);
  assert.equal(resolveSelection(null, [], keyOf, 1), null);
});

test("the card says it is no longer reporting and when it was last seen, and its age keeps counting", () => {
  const v = bus("1515", "t1");
  v.timestamp = 1_000_000;
  const live = cardHeadHtml(v, { now: 1_030_000 });
  assert.match(live, /30s ago/);
  assert.match(cardHeadHtml(v, { now: 1_090_000 }), /90s ago|2m ago/, "counts with no new frame");
  const gone = cardHeadHtml(v, { now: 1_200_000, gone: { seenAt: 1_000_000 } });
  assert.match(gone, /No longer reporting/);
  assert.match(gone, /last seen 3m ago/);
});

test("watchdog: 30 s of nothing replaces the socket, counted from the later of last message and socket start", () => {
  const base = { visible: true, lastValidAt: 1_000_000, startedAt: 900_000 };
  assert.equal(watchdogAction({ ...base, now: 1_000_000 + STALE_RECONNECT_MS }), null);
  assert.equal(watchdogAction({ ...base, now: 1_000_000 + STALE_RECONNECT_MS + 1 }), "replace");
  // a socket stuck connecting that never delivered anything
  assert.equal(watchdogAction({ now: 1_031_000, visible: true, lastValidAt: null, startedAt: 1_000_000 }), "replace");
  // a replacement gets a full window: no tight loop
  assert.equal(watchdogAction({ now: 1_031_000, visible: true, lastValidAt: 900_000, startedAt: 1_030_500 }), null);
  assert.equal(watchdogAction({ now: 2_000_000, visible: false, lastValidAt: null, startedAt: 0 }), null, "nothing while hidden");
  assert.equal(watchdogAction({ now: 2_000_000, visible: true, stopped: true, lastValidAt: null, startedAt: 0 }), null, "nothing once the page needs a reload");
});

test("data age: vehicles.at is epoch seconds; unknown or future times never alarm", () => {
  const now = 1_700_000_300_000;
  assert.equal(dataAgeSeconds(1_700_000_000, now), 300);
  assert.ok(Number.isNaN(dataAgeSeconds(0, now)));
  assert.ok(Number.isNaN(dataAgeSeconds(undefined, now)));
  assert.equal(dataAgeSeconds(1_700_000_400, now), 0, "a phone clock behind the relay reads as 0, not negative");
});

test("status bar: old vehicle data is named, normal ones (and a clock a minute off) are not, reconnecting and reload win", () => {
  assert.equal(OLD_DATA_S, 180);
  assert.equal(statusPill({ ageSeconds: 2, dataAge: 40, shown: 3, total: 3 }).text, "now");
  assert.equal(statusPill({ ageSeconds: 2, dataAge: 100, shown: 3, total: 3 }).text, "now", "overnight feed gaps and a slow phone clock do not alarm");
  assert.equal(statusPill({ ageSeconds: 2, dataAge: OLD_DATA_S, shown: 3, total: 3 }).text, "now");
  const old = statusPill({ ageSeconds: 2, dataAge: 600, shown: 3, total: 3 });
  assert.equal(old.text, "10 min old");
  assert.ok(old.text.length <= 13, "no longer than Reconnecting…, which fits the bar at 375 px");
  assert.equal(old.state, "error");
  assert.match(old.title, /vehicle data 10 min old/);
  assert.equal(dataOldWords(7300), "2 hr old");
  assert.equal(dataOldWords(26 * 3600), "1 day old");
  assert.equal(dataOldWords(400 * 86400), "99 days old");
  assert.equal(statusPill({ ageSeconds: 2, dataAge: 600, socketDown: true }).text, "Reconnecting…");
  const reload = statusPill({ ageSeconds: 2, dataAge: 5, needsReload: true, socketDown: true, shown: 1, total: 1 });
  assert.equal(reload.text, "Reload page");
  assert.ok(reload.text.length <= 16, "fits the bar at 375 px");
});

test("snapshot stamp: the time the data was measured, never the save time or the future", () => {
  const now = 1_700_000_900_000;
  assert.equal(snapshotStamp({ vehicles: { at: 1_700_000_000, list: [1] } }, now), 1_700_000_000_000);
  assert.equal(snapshotStamp({ vehicles: { at: 1_700_009_999, list: [1] } }, now), now);
  assert.equal(snapshotStamp({ vehicles: { at: 0, list: [1] } }, now), null);
  assert.equal(snapshotStamp({ vehicles: { list: [1] } }, now), null);
  assert.equal(snapshotStamp(null, now), null);
});

test("saved snapshot: the ten-minute limit counts from the data; an old-format one is not trusted", () => {
  const now = 1_700_000_000_000;
  const saved = (t, f = SNAPSHOT_FORMAT) => ({ f, t, routes: null, vehicles: { at: 1, list: [[1]] } });
  assert.ok(readableSnapshot(saved(now - 9 * 60_000), now));
  assert.equal(readableSnapshot(saved(now - 11 * 60_000), now), null, "data 11 min old, though it may have been saved a second ago");
  assert.equal(readableSnapshot(saved(now - 1_000, null), now), null, "old format stamped the save time");
  assert.equal(readableSnapshot({ t: now, vehicles: { list: [[1]] } }, now), null);
  assert.equal(readableSnapshot("junk", now), null);
  assert.equal(readableSnapshot({ f: SNAPSHOT_FORMAT, t: now, vehicles: { list: [] } }, now), null);
  assert.equal(readableSnapshot(saved(now + 5000), now), null);
});

test("rows: one without a finite position is skipped on its own", () => {
  assert.equal(hasPosition(["a", "1", "t", null, -104.9, 39.7]), true);
  assert.equal(hasPosition(["a", "1", "t", null, null, 39.7]), false);
  assert.equal(hasPosition(["a", "1", "t", null, -104.9, "x"]), false);
  assert.equal(hasPosition(null), false);
  assert.equal(hasPosition("row"), false);
});

test("message classes: understood messages are alive, other schemas are incompatible, the rest ignored", () => {
  assert.equal(classifyMessage({ v: 2, kind: "tick", at: 1 }), "tick");
  assert.equal(classifyMessage({ v: 2, kind: "snapshot", at: 1, vehicles: { at: 1, list: [] } }), "state");
  assert.equal(classifyMessage({ v: 2, kind: "update", at: 1, changed: [] }), "state");
  assert.equal(classifyMessage({ type: "trip", tripId: "t" }), "trip");
  assert.equal(classifyMessage({ v: 3, kind: "tick", at: 1 }), "incompatible");
  assert.equal(classifyMessage({ v: 2, kind: "snapshot", at: 1, vehicles: { list: "x" } }), "malformed");
  assert.equal(classifyMessage({ v: 2, kind: "update", at: 1, changed: [5] }), "malformed");
  assert.equal(classifyMessage({ v: 2, kind: "tick" }), "malformed");
  assert.equal(classifyMessage({ v: 2, kind: "mystery", at: 1 }), "ignore");
  assert.equal(classifyMessage(null), "ignore");
  assert.equal(classifyMessage({ hello: 1 }), "ignore");
});

test("last seen is the vehicle's own report time, not when the card opened or it was last listed", () => {
  const now = 1_000_000;
  const reported = { ...bus("1515", "t1"), timestamp: 940_000 };
  assert.equal(vehicleReportTime(reported, now), 940_000);
  assert.equal(vehicleReportTime({ ...reported, timestamp: 2_000_000 }, now), now, "never in the future");
  assert.equal(vehicleReportTime({ ...reported, positionUncertain: true }, now), null);
  assert.equal(vehicleReportTime({ ...reported, timestamp: NaN }, now), null);
  const found = resolveSelection({ key: "trip:t1", vehicleId: "1515", seenAt: 1 }, [reported], keyOf, now);
  assert.equal(found.seenAt, 940_000);
  assert.equal(found.vehicle, reported);
  const unknown = resolveSelection({ key: "trip:t1", vehicleId: "1515", seenAt: 1 }, [{ ...reported, positionUncertain: true }], keyOf, now);
  assert.equal(unknown.seenAt, now, "when the time is not known the last listing stands in");
});

test("while a frame is failing the bar does not say now: with no live frame it says it is waiting", () => {
  assert.equal(statusPill({ ageSeconds: NaN, shown: 3, total: 3 }).text, "Waiting for data…");
});

test("the selected vehicle is drawn even when the options filtered it out (a bus that parked at a garage)", () => {
  const parked = { ...bus("1515", ""), atGarage: true };
  const other = bus("9", "x");
  const visible = [other]; // what visibleVehicles() leaves with the garage option off
  assert.deepEqual(withSelectedVehicle(visible, parked), [other, parked]);
  assert.equal(withSelectedVehicle(visible, null), visible);
  assert.equal(withSelectedVehicle([other, parked], parked).length, 2, "not drawn twice");
});
