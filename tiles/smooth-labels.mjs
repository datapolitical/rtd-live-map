// Adds the layers roads_labels and water_labels to a vector tile: the named lines of "roads" and "water" with their
// geometry smoothed, so a street name is not laid across a small jog in the road (a name bends with the line it sits on,
// and MapLibre's text-max-angle only looks at a window less than one letter wide, so a jog of two 45 degree corners a few
// pixels apart passes it and twists a letter). The drawn roads are not touched.
// Gaussian smoothing of the line resampled every 4 CSS pixels, ends held in place (the line is extended past each end by
// reflecting it through the end point), so a line meets its neighbour at the tile edge where it did.
import Pbf from "pbf";
import { VectorTile } from "@mapbox/vector-tile";
import vtpbf from "vt-pbf";

const STEP = 32; // tile units (4 CSS pixels)

function resample(pts, step) {
  const out = [pts[0]]; let carry = step;
  for (let i = 1; i < pts.length; i++) {
    let [x0, y0] = [pts[i - 1].x, pts[i - 1].y]; const [x1, y1] = [pts[i].x, pts[i].y];
    let len = Math.hypot(x1 - x0, y1 - y0);
    while (len >= carry) { const t = carry / len; x0 += (x1 - x0) * t; y0 += (y1 - y0) * t; out.push({ x: x0, y: y0 }); len -= carry; carry = step; }
    carry -= len;
  }
  const last = pts[pts.length - 1], o = out[out.length - 1];
  if (Math.hypot(last.x - o.x, last.y - o.y) > step * 0.25) out.push(last); else out[out.length - 1] = last;
  return out;
}

export function smoothLine(pts, sigma) {
  if (pts.length < 3 || sigma <= 0) return pts;
  const p = resample(pts, STEP), n = p.length;
  if (n < 3) return p;
  const k = Math.ceil((3 * sigma) / STEP), w = [];
  for (let j = -k; j <= k; j++) w.push(Math.exp(-((j * STEP) ** 2) / (2 * sigma * sigma)));
  const at = (i) => { // point i, reflected through the end point when outside the line
    if (i < 0) return { x: 2 * p[0].x - p[Math.min(-i, n - 1)].x, y: 2 * p[0].y - p[Math.min(-i, n - 1)].y };
    if (i > n - 1) { const e = p[n - 1], q = p[Math.max(2 * (n - 1) - i, 0)]; return { x: 2 * e.x - q.x, y: 2 * e.y - q.y }; }
    return p[i];
  };
  const out = [p[0]];
  for (let i = 1; i < n - 1; i++) {
    let sx = 0, sy = 0, sw = 0;
    for (let j = -k; j <= k; j++) { const q = at(i + j); sx += q.x * w[j + k]; sy += q.y * w[j + k]; sw += w[j + k]; }
    out.push({ x: sx / sw, y: sy / sw });
  }
  out.push(p[n - 1]);
  return out;
}

// body: an uncompressed vector tile; sigma: smoothing in tile units. Returns the tile with the two layers appended.
export function addLabelLayers(body, sigma) {
  const tile = new VectorTile(new Pbf(body));
  const extra = {};
  for (const [src, dst, keep] of [["roads", "roads_labels", (f) => f.properties.name || f.properties.ref], ["water", "water_labels", (f) => f.properties.name]]) {
    const layer = tile.layers[src];
    if (!layer) continue;
    const features = [];
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 2 || !keep(f)) continue;
      const geom = f.loadGeometry().map((line) => smoothLine(line, sigma).map((q) => ({ x: Math.round(q.x), y: Math.round(q.y) })));
      features.push({ type: 2, properties: f.properties, geometry: geom.map((l) => l.map((q) => [q.x, q.y])) });
    }
    if (features.length) extra[dst] = { version: 2, extent: layer.extent, name: dst, length: features.length, feature: (i) => ({ type: 2, extent: layer.extent, properties: features[i].properties, loadGeometry: () => features[i].geometry.map((l) => l.map(([x, y]) => ({ x, y }))) }) };
  }
  if (!Object.keys(extra).length) return body;
  return Buffer.concat([body, Buffer.from(vtpbf.fromVectorTileJs({ layers: extra }))]);
}
