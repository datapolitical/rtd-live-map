import { test } from "node:test";
import assert from "node:assert/strict";
import { slideBadges, badgesOverlap, SLIDE_CAP_PX, MIN_OVERLAP_PX } from "../public/badge-slide.mjs";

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
