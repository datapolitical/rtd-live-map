// Sliding the arrival-minutes badges apart so each can be read. Pure functions, no DOM, so Node's tests can run them;
// the page's side (measuring the badges, writing the offsets) is in map.js.
//
// Only buses that carry minutes are passed in, and they only move against each other. When two badges overlap by more than
// MIN_OVERLAP_PX on both axes, both slide apart along the axis with the smaller overlap, half the overlap each, at most
// `cap` px from their true position on each axis. A bus's true position is never changed: the offsets are drawn as a
// transform on an inner element.
//
// Stable: items are put in order by their true position (then key), every run starts again from the true positions, and
// a pair keeps the axis it slid along until the two are clear of each other by more than HOLD_PX, so a bus creeping along
// a road does not make a pair flip between sliding sideways and sliding up and down.

export const SLIDE_CAP_PX = 11; // the farthest a badge is drawn from its true position, per axis (at bus scale 1)
export const MIN_OVERLAP_PX = 1; // overlaps this small are left alone
export const SLIDE_PASSES = 12;
export const HOLD_PX = 4; // a pair keeps its axis until clear of each other by more than this
const EXTRA_PX = 0.3; // a little past touching, so the pair does not end exactly edge to edge

/**
 * `items`: [{ key, x, y, left, right, top, bottom, fixed? }]. x and y are the vehicle's true position; left, right, top
 * and bottom are the badge's box as offsets from it (left and top are negative when the badge is centred on the point).
 * A `fixed` item (the selected bus) does not move; whoever overlaps it moves the whole way.
 * `options.cap`: the limit per axis. `options.axes`: the Map returned by the previous run, for the pairs' axes.
 * Returns { offsets: Map key -> { dx, dy }, axes: Map } with an entry for every item (zero when nothing moves it).
 */
export function slideBadges(items, { cap = SLIDE_CAP_PX, axes = new Map() } = {}) {
  const list = items
    .map((item) => ({ ...item, dx: 0, dy: 0 }))
    .sort((a, b) => a.x - b.x || a.y - b.y || (String(a.key) < String(b.key) ? -1 : String(a.key) > String(b.key) ? 1 : 0));
  const pairKey = (a, b) => (String(a.key) < String(b.key) ? `${a.key}\u0000${b.key}` : `${b.key}\u0000${a.key}`);
  const overlap = (a, b) => ({
    x: Math.min(a.x + a.dx + a.right, b.x + b.dx + b.right) - Math.max(a.x + a.dx + a.left, b.x + b.dx + b.left),
    y: Math.min(a.y + a.dy + a.bottom, b.y + b.dy + b.bottom) - Math.max(a.y + a.dy + a.top, b.y + b.dy + b.top)
  });

  // The axes to remember: a pair that slid before stays on its axis until it is clear at its true positions.
  const held = new Map();
  for (let i = 0; i < list.length; i++) {
    for (let j = 0; j < i; j++) {
      const key = pairKey(list[i], list[j]);
      const axis = axes.get(key);
      if (axis === undefined) continue;
      const home = overlap(list[i], list[j]);
      if (home.x >= -HOLD_PX && home.y >= -HOLD_PX) held.set(key, axis);
    }
  }

  const next = new Map(held);
  for (let pass = 0; pass < SLIDE_PASSES; pass++) {
    let moved = false;
    for (let i = 0; i < list.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = list[i];
        const b = list[j];
        if (a.fixed && b.fixed) continue;
        const o = overlap(a, b);
        if (o.x <= MIN_OVERLAP_PX || o.y <= MIN_OVERLAP_PX) continue;
        const key = pairKey(a, b);
        const axis = next.has(key) ? next.get(key) : o.y <= o.x ? 1 : 0; // 1: up and down, 0: sideways
        next.set(key, axis);
        const along = axis === 1 ? o.y : o.x;
        const prop = axis === 1 ? "dy" : "dx";
        const home = axis === 1 ? "y" : "x";
        const sign = a[home] >= b[home] ? 1 : -1; // of the two, the one further along the axis (the later one, on a tie) goes the positive way
        const share = a.fixed || b.fixed ? along + 2 * EXTRA_PX : along / 2 + EXTRA_PX;
        if (!a.fixed) a[prop] += sign * share;
        if (!b.fixed) b[prop] -= sign * share;
        moved = true;
      }
    }
    for (const item of list) {
      item.dx = Math.min(Math.max(item.dx, -cap), cap);
      item.dy = Math.min(Math.max(item.dy, -cap), cap);
    }
    if (!moved) break;
  }

  const offsets = new Map();
  const round = (n) => (Math.round(n * 10) / 10 || 0); // 0.1 px steps; never -0
  for (const item of list) offsets.set(item.key, { dx: round(item.dx), dy: round(item.dy) });
  return { offsets, axes: next };
}

/** The boxes of two badges (as slideBadges takes them, with their offsets applied) overlap by more than the small margin. */
export function badgesOverlap(a, b, offsetA = { dx: 0, dy: 0 }, offsetB = { dx: 0, dy: 0 }) {
  const ox = Math.min(a.x + offsetA.dx + a.right, b.x + offsetB.dx + b.right) - Math.max(a.x + offsetA.dx + a.left, b.x + offsetB.dx + b.left);
  const oy = Math.min(a.y + offsetA.dy + a.bottom, b.y + offsetB.dy + b.bottom) - Math.max(a.y + offsetA.dy + a.top, b.y + offsetB.dy + b.top);
  return ox > MIN_OVERLAP_PX && oy > MIN_OVERLAP_PX;
}

export const POINTER_MIN_PX = 1; // a pointer counts as landing on a badge when it reaches into it by more than this, across and up and down

/**
 * The order in which badges carrying minutes are drawn, from `slideBadges`' offsets. `items`: as for slideBadges, each with the
 * `seconds` until the bus arrives and, if it has one, its heading pointer's `tip` box ({ left, right, top, bottom }, offsets from the
 * true point like the badge's own). Returns Map key -> place, 0 for the badge drawn on top.
 *   - Where two badges still overlap each other, the one arriving sooner is on top.
 *   - Where they do not, but one's pointer lands on the other's badge, the badge being pointed at is on top, so the pointer tucks
 *     under it and never covers a number or the minutes. If each points at the other, the sooner is on top.
 *   - Everything else is left to the order of arrival, sooner on top.
 * Places follow these rules through a chain of pointers; a ring of them (nothing could satisfy all) gives way at the sooner bus.
 * Same input, same answer, in any order of the items.
 */
export function stackOrder(items, offsets = new Map()) {
  const keyOf = (item) => String(item.key);
  const sooner = (a, b) => a.seconds - b.seconds || (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);
  const list = [...items].sort(sooner);
  const moved = (item) => offsets.get(item.key) ?? { dx: 0, dy: 0 };
  const boxOf = (item, box) => {
    const o = moved(item);
    return { l: item.x + o.dx + box.left, r: item.x + o.dx + box.right, t: item.y + o.dy + box.top, b: item.y + o.dy + box.bottom };
  };
  const lands = (from, onto) => {
    if (!from.tip) return false;
    const p = boxOf(from, from.tip);
    const q = boxOf(onto, onto);
    return Math.min(p.r, q.r) - Math.max(p.l, q.l) > POINTER_MIN_PX && Math.min(p.b, q.b) - Math.max(p.t, q.t) > POINTER_MIN_PX;
  };

  // above.get(k): the badges that must be drawn above k.
  const above = new Map(list.map((item) => [item.key, new Set()]));
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]; // arrives sooner
      const b = list[j];
      let top = a;
      if (!badgesOverlap(a, b, moved(a), moved(b))) {
        const aOnB = lands(a, b);
        const bOnA = lands(b, a);
        if (aOnB && !bOnA) top = b;
        else if (!aOnB && !bOnA) continue;
      }
      above.get(top === a ? b.key : a.key).add(top.key);
    }
  }

  // The top place goes to the sooner of the badges with nothing that must be above them; round a ring, to the sooner of all left.
  const placed = new Map();
  const left = [...list];
  while (left.length) {
    let pick = left.findIndex((item) => [...above.get(item.key)].every((k) => placed.has(k)));
    if (pick < 0) pick = 0;
    placed.set(left[pick].key, placed.size);
    left.splice(pick, 1);
  }
  return placed;
}
