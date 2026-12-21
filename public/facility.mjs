// Garage and facility geometry, shared by the server (src/lib.mjs, which flags
// parked vehicles) and the web map (cloudflare/viewer), so both decide "at the
// yard" the same way. Pure functions, no DOM and no Node APIs.

// The ordinary facilities use this as a GPS-noise margin: a bus parked right
// at a facility's edge, digitized to within a few metres by OSM, can report a
// fix a handful of metres outside the exact outline and flip
// flagged/unflagged between polls otherwise. 20m is generous for consumer GPS
// (typically 5-15m) without coming close to reaching a public street a
// deadhead could plausibly be waiting on. Platte overrides this per-facility
// because its mapped polygons omit a wider stretch of the surrounding RTD
// property where the live feed consistently stages buses.
export const GARAGE_EDGE_BUFFER_M = 20;

// Standard ray-casting point-in-polygon: count how many times a ray from the
// point (cast east, toward increasing longitude) crosses the ring's edges.
// Odd means inside. Works on [lat, lon] pairs directly — lon stands in for x,
// lat for y — since ray-casting only needs a consistent 2D coordinate system,
// not a true equal-area projection, and these rings each span under 300m.
export function pointInRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [latI, lonI] = ring[i];
    const [latJ, lonJ] = ring[j];
    const crosses = latI > lat !== latJ > lat;
    if (crosses && lon < ((lonJ - lonI) * (lat - latI)) / (latJ - latI) + lonI) {
      inside = !inside;
    }
  }
  return inside;
}

// Shortest distance from a point to a ring's boundary, in metres — used only
// for the small edge buffer above (a point already inside doesn't need it).
// Projects to a locally-flat metre grid first: exact point-to-segment
// distance doesn't have a clean closed form directly in lat/lon, and these
// rings are small enough (under 300m across) that flat-earth error here is
// millimetres, irrelevant next to a 20m buffer.
function distanceToRing(lat, lon, ring) {
  const R = 6371000;
  const lat0 = (lat * Math.PI) / 180;
  const toXY = ([rLat, rLon]) => [
    ((rLon - lon) * Math.PI * R * Math.cos(lat0)) / 180,
    ((rLat - lat) * Math.PI * R) / 180
  ];
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = toXY(ring[j]);
    const [x2, y2] = toXY(ring[i]);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / lenSq));
    const px = x1 + t * dx;
    const py = y1 + t * dy;
    best = Math.min(best, Math.hypot(px, py));
  }
  return best;
}

export function isAtFacility(lat, lon, facility) {
  const edgeBufferM = facility.garageBufferM ?? GARAGE_EDGE_BUFFER_M;
  for (const ring of facility.rings) {
    if (pointInRing(lat, lon, ring)) return true;
    if (distanceToRing(lat, lon, ring) <= edgeBufferM) return true;
  }
  return false;
}

