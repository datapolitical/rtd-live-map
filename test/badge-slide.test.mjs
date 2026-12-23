import { test } from "node:test";
import assert from "node:assert/strict";
import { slideBadges, stackOrder, badgesOverlap, SLIDE_CAP_PX, MIN_OVERLAP_PX } from "../public/badge-slide.mjs";

// A badge with minutes: 22 high, about 45 wide, centred on its number, so the box reaches further right than left.
const bus = (key, x, y, extra = {}) => ({ key, x, y, left: -14, right: 31, top: -11, bottom: 11, ...extra });
const gap = (a, b, offsets) => badgesOverlap(a, b, offsets.get(a.key), offsets.get(b.key));
const total = (o) => Math.hypot(o.dx, o.dy);

test("two badges that overlap slide apart along the axis with the smaller overlap, half each", () => {
  // Side by side, 30 px apart: the boxes overlap by 15 across and 22 up and down, so they slide sideways.
  const a = bus("a", 0, 0);
  const b = bus("b", 30, 0);
  const { offsets } = slideBadges([a, b]);
  const oa = offsets.get("a");
  const ob = offsets.get("b");
  assert.equal(oa.dy, 0);
  assert.equal(ob.dy, 0);
  assert.ok(oa.dx < 0 && ob.dx > 0, "the left one goes left, the right one goes right");
  assert.ok(Math.abs(oa.dx + ob.dx) <= 0.1, "half each");
  assert.ok(!gap(a, b, offsets), "no longer overlapping");
  assert.ok(Math.abs(oa.dx) <= SLIDE_CAP_PX && Math.abs(ob.dx) <= SLIDE_CAP_PX);
});

test("two badges stacked closer up and down than sideways slide up and down", () => {
  const a = bus("a", 0, 0);
  const b = bus("b", 5, 12); // overlap 40 across, 10 up and down
  const { offsets } = slideBadges([a, b]);
  assert.equal(offsets.get("a").dx, 0);
  assert.equal(offsets.get("b").dx, 0);
  assert.ok(offsets.get("a").dy < 0 && offsets.get("b").dy > 0, "the upper one goes up, the lower one down");
  assert.ok(!gap(a, b, offsets));
});

test("three in a pile are all clear of each other, none further than the cap on either axis", () => {
  const items = [bus("a", 0, 0), bus("b", 3, 12), bus("c", 6, 24)]; // one above the next, each 12 px lower: the pile fits in the cap
  const { offsets } = slideBadges(items);
  for (let i = 0; i < items.length; i++) {
    for (let j = 0; j < i; j++) assert.ok(!gap(items[i], items[j], offsets), `${items[i].key} and ${items[j].key} still overlap`);
  }
  for (const { dx, dy } of offsets.values()) assert.ok(Math.abs(dx) <= SLIDE_CAP_PX && Math.abs(dy) <= SLIDE_CAP_PX);
  assert.ok([...offsets.values()].some((o) => total(o) > 0));
});

test("no badge is ever drawn more than the cap from its true position on either axis", () => {
  // Four on top of each other cannot be cleared within 11 px: they get as far as the cap and stop there.
  const items = [bus("a", 0, 0), bus("b", 1, 0), bus("c", 0, 1), bus("d", 1, 1)];
  const { offsets } = slideBadges(items);
  for (const { dx, dy } of offsets.values()) assert.ok(Math.abs(dx) <= 11 && Math.abs(dy) <= 11, `${dx}, ${dy}`);
  assert.ok([...offsets.values()].some((o) => Math.abs(o.dx) === 11 || Math.abs(o.dy) === 11), "somebody reached the limit");
  const small = slideBadges(items, { cap: 4 }).offsets;
  for (const { dx, dy } of small.values()) assert.ok(Math.abs(dx) <= 4 && Math.abs(dy) <= 4);
});

test("running it again gives the same answer, with or without the axes it returned", () => {
  const items = [bus("a", 0, 0), bus("b", 20, 6), bus("c", 34, -3), bus("d", 10, 18)];
  const first = slideBadges(items);
  assert.deepEqual([...slideBadges(items).offsets], [...first.offsets]);
  assert.deepEqual([...slideBadges(items, { axes: first.axes }).offsets], [...first.offsets]);
  // The order the buses come in does not matter.
  assert.deepEqual([...slideBadges([...items].reverse()).offsets].sort(), [...first.offsets].sort());
});

test("badges that are clear, or overlap by no more than the small margin, do not move", () => {
  const apart = [bus("a", 0, 0), bus("b", 80, 0), bus("c", 0, 40)];
  for (const { dx, dy } of slideBadges(apart).offsets.values()) assert.deepEqual([dx, dy], [0, 0]);
  const touching = [bus("a", 0, 0), bus("b", 45 - MIN_OVERLAP_PX, 0)]; // overlap of exactly the margin across
  for (const { dx, dy } of slideBadges(touching).offsets.values()) assert.deepEqual([dx, dy], [0, 0]);
  assert.equal(slideBadges([]).offsets.size, 0);
  assert.deepEqual(slideBadges([bus("a", 3, 3)]).offsets.get("a"), { dx: 0, dy: 0 });
});

test("the selected bus does not move; the one overlapping it goes the whole way", () => {
  const a = bus("a", 0, 0, { fixed: true });
  const b = bus("b", 36, 0); // overlap of 9 across
  const { offsets } = slideBadges([a, b]);
  assert.deepEqual(offsets.get("a"), { dx: 0, dy: 0 });
  assert.ok(offsets.get("b").dx >= 9 && offsets.get("b").dx <= 11, `b moved ${offsets.get("b").dx}`);
  assert.equal(offsets.get("b").dy, 0);
  assert.ok(!gap(a, b, offsets));
});

test("a pair keeps its axis until it is clear of each other", () => {
  // At first they overlap more across than up and down, so they slide up and down...
  const first = slideBadges([bus("a", 0, 0), bus("b", 8, 10)]);
  assert.equal(first.offsets.get("a").dx, 0);
  assert.ok(first.offsets.get("a").dy !== 0);
  // ...then b creeps so that sideways is the smaller overlap. With the axes remembered they still slide up and down.
  const moved = [bus("a", 0, 0), bus("b", 35, 8)]; // overlap 10 across, 14 up and down
  const loose = slideBadges(moved);
  assert.equal(loose.offsets.get("a").dy, 0, "without memory the axis flips");
  const held = slideBadges(moved, { axes: first.axes });
  assert.equal(held.offsets.get("a").dx, 0, "with memory it stays up and down");
  assert.ok(held.offsets.get("a").dy !== 0);
  // Once they are well clear the pair is forgotten, and a later overlap picks its axis afresh.
  const clear = slideBadges([bus("a", 0, 0), bus("b", 100, 0)], { axes: first.axes });
  assert.equal(clear.axes.size, 0);
});

test("offsets are rounded to a tenth of a pixel and never negative zero", () => {
  const { offsets } = slideBadges([bus("a", 0, 0), bus("b", 30, 0)]);
  for (const { dx, dy } of offsets.values()) {
    assert.equal(dx, Math.round(dx * 10) / 10);
    assert.ok(!Object.is(dy, -0));
  }
});

// Draw order: stackOrder. A pointer is a small box beside the badge; `tip` is its box as offsets from the true point.
const down = { left: -9, right: 9, top: 11, bottom: 20 }; // pointing down, under the number
const up = { left: -9, right: 9, top: -20, bottom: -11 };
const order = (items, offsets) => stackOrder(items, offsets);

test("a pointer that lands on another badge goes under it, even when the pointing bus arrives sooner", () => {
  // g (3 min) points down onto a (5 min), 24 px lower: the badges do not overlap, the pointer reaches 7 px into a's top.
  const g = bus("g", 0, 0, { seconds: 180, tip: down });
  const a = bus("a", 0, 24, { seconds: 300 });
  assert.ok(!badgesOverlap(g, a));
  const m = order([g, a]);
  assert.ok(m.get("a") < m.get("g"), "a (pointed at) is on top");
});

test("two in a column, both pointing up: the lower one's pointer goes under the upper badge", () => {
  const upper = bus("upper", 0, 0, { seconds: 300, tip: up });
  const lower = bus("lower", 0, 24, { seconds: 120, tip: up });
  const m = order([upper, lower]);
  assert.ok(m.get("upper") < m.get("lower"));
});

test("two that point at each other: the sooner is on top", () => {
  const m = order([bus("a", 0, 0, { seconds: 200, tip: down }), bus("b", 0, 24, { seconds: 100, tip: up })]);
  assert.ok(m.get("b") < m.get("a"));
  const m2 = order([bus("a", 0, 0, { seconds: 100, tip: down }), bus("b", 0, 24, { seconds: 200, tip: up })]);
  assert.ok(m2.get("a") < m2.get("b"));
});

test("where the badges still overlap, the sooner is on top whatever the pointers do", () => {
  const a = bus("a", 0, 0, { seconds: 100, tip: down });
  const b = bus("b", 0, 10, { seconds: 200 });
  assert.ok(badgesOverlap(a, b));
  const m = order([a, b]);
  assert.ok(m.get("a") < m.get("b"));
});

test("a chain: each pointer goes under the next badge", () => {
  // x points down onto y, y points down onto z: z on top, then y, then x, though x arrives soonest.
  const x = bus("x", 0, 0, { seconds: 60, tip: down });
  const y = bus("y", 0, 24, { seconds: 120, tip: down });
  const z = bus("z", 0, 48, { seconds: 240 });
  const m = order([x, y, z]);
  assert.ok(m.get("z") < m.get("y") && m.get("y") < m.get("x"));
});

test("a ring of pointers still gives every badge its own place, the sooner bus first", () => {
  // a points at b, b at c, c back at a: nothing satisfies all three.
  const a = bus("a", 0, 0, { seconds: 100, tip: { left: 90, right: 100, top: -9, bottom: 9 } });
  const b = bus("b", 100, 0, { seconds: 200, tip: { left: 95, right: 110, top: -9, bottom: 9 } });
  const c = bus("c", 200, 0, { seconds: 300, tip: { left: -210, right: -190, top: -9, bottom: 9 } });
  const m = order([c, b, a]);
  assert.deepEqual([...m.values()].sort(), [0, 1, 2]);
  assert.equal(m.get("a"), 0);
  assert.deepEqual([...order([a, b, c]).entries()].sort(), [...m.entries()].sort());
});

test("nothing pointing, nothing overlapping: the order of arrival; the same answer twice and in any order", () => {
  const items = [bus("c", 0, 0, { seconds: 300 }), bus("a", 100, 0, { seconds: 100 }), bus("b", 200, 0, { seconds: 100 })];
  const m = order(items);
  assert.deepEqual([...m.entries()].sort(), [["a", 0], ["b", 1], ["c", 2]], "ties by key");
  assert.deepEqual([...order(items).entries()], [...m.entries()]);
  assert.deepEqual([...order([...items].reverse()).entries()], [...m.entries()]);
  const pair = [bus("g", 0, 0, { seconds: 180, tip: down }), bus("a", 0, 24, { seconds: 300 })];
  assert.deepEqual([...order(pair).entries()].sort(), [...order([...pair].reverse()).entries()].sort());
});

test("the offsets from sliding are taken into account", () => {
  // Overlapping at their true positions, so the sooner (a) is on top; slid 3 px apart they only touch, a's pointer is on b, so b is on top.
  const a = bus("a", 0, 10, { seconds: 100, tip: down });
  const b = bus("b", 0, 26, { seconds: 200 });
  assert.ok(badgesOverlap(a, b));
  assert.ok(order([a, b]).get("a") < order([a, b]).get("b"));
  const slid = new Map([["a", { dx: 0, dy: -3 }], ["b", { dx: 0, dy: 3 }]]);
  assert.ok(!badgesOverlap(a, b, slid.get("a"), slid.get("b")));
  const m = order([a, b], slid);
  assert.ok(m.get("b") < m.get("a"));
});
