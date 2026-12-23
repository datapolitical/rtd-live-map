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
