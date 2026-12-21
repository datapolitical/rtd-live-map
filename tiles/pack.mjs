// Packs the loose own tiles into PMTiles archives the way the system map packs its ground:
// one archive per zoom band (overview, mid, street), the street band split into size-balanced
// quadrants (splitBySize, taken from the system map's packer) so every file stays far below the
// 25 MiB Pages limit. Each (style, resolution, format) directory gets its own archives.json.
// Usage: node pack.mjs <looseDir> <outDir>
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { buildPMTiles } from "./pmtiles-writer.mjs";

const [looseDir, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
const SPLIT_BYTES = 6 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const BANDS = [
  { name: "overview", min: 0, max: 11 },
  { name: "mid", min: 12, max: 13 },
  { name: "street", min: 14, max: Infinity }
];
const TYPES = { png: 2, webp: 4 };

const projectCoord = (coord, z, refZoom) => {
  const shift = z - refZoom;
  return shift >= 0 ? Math.floor(coord / 2 ** shift) : coord * 2 ** (-shift);
};

/** Find a split coordinate along axis ('rx' or 'ry') that balances compressed bytes. */
function medianCut(items, axis, minVal, maxExcl) {
  if (maxExcl - minVal < 2) return null;
  const byCoord = new Map();
  let total = 0;
  for (const item of items) {
    const c = item[axis];
    byCoord.set(c, (byCoord.get(c) ?? 0) + item.bytes);
    total += item.bytes;
  }
  const coords = [...byCoord.keys()].sort((a, b) => a - b);
  let acc = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    acc += byCoord.get(coords[i]);
    if (acc >= total / 2) return coords[i] + 1;
  }
  return coords.at(-1);
}

/**
 * Split a group of tiles into size-balanced areas along exact tile edges at `refZoom`.
 * Returns [{ suffix, refZoom, bounds: [minX, minY, maxXExcl, maxYExcl], tiles }].
 */
export function splitBySize(tiles, splitBytes = SPLIT_BYTES, maxBytes = MAX_ARCHIVE_BYTES) {
  const totalBytes = tiles.reduce((sum, t) => sum + t.data.length, 0);
  if (totalBytes <= splitBytes || tiles.length < 2) {
    return [{ suffix: '', refZoom: null, bounds: null, tiles }];
  }
  const refZoom = Math.min(...tiles.map((t) => t.z));
  const items = tiles.map((t) => ({
    tile: t,
    rx: projectCoord(t.x, t.z, refZoom),
    ry: projectCoord(t.y, t.z, refZoom),
    bytes: t.data.length,
  }));
  const xs = items.map((i) => i.rx);
  const ys = items.map((i) => i.ry);
  const rootBox = [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1];

  const splitQuad = (subset, box, prefix) => {
    const [minX, minY, maxX, maxY] = box;
    const cutX = medianCut(subset, 'rx', minX, maxX);
    if (cutX === null) {
      const cutY = medianCut(subset, 'ry', minY, maxY);
      if (cutY === null) return [{ suffix: prefix, refZoom, bounds: box, tiles: subset.map((i) => i.tile) }];
      const north = subset.filter((i) => i.ry < cutY);
      const south = subset.filter((i) => i.ry >= cutY);
      return [
        ...(north.length ? [{ suffix: `${prefix}-n`, refZoom, bounds: [minX, minY, maxX, cutY], tiles: north.map((i) => i.tile) }] : []),
        ...(south.length ? [{ suffix: `${prefix}-s`, refZoom, bounds: [minX, cutY, maxX, maxY], tiles: south.map((i) => i.tile) }] : []),
      ];
    }
    const west = subset.filter((i) => i.rx < cutX);
    const east = subset.filter((i) => i.rx >= cutX);
    const halves = [
      { label: 'w', items: west, box: [minX, minY, cutX, maxY] },
      { label: 'e', items: east, box: [cutX, minY, maxX, maxY] },
    ];
    const out = [];
    for (const h of halves) {
      if (!h.items.length) continue;
      const [hx0, hy0, hx1, hy1] = h.box;
      const cutY = medianCut(h.items, 'ry', hy0, hy1);
      if (cutY === null) {
        out.push({ suffix: `${prefix}-${h.label}`, refZoom, bounds: h.box, tiles: h.items.map((i) => i.tile) });
        continue;
      }
      const north = h.items.filter((i) => i.ry < cutY);
      const south = h.items.filter((i) => i.ry >= cutY);
      if (north.length) out.push({ suffix: `${prefix}-n${h.label}`, refZoom, bounds: [hx0, hy0, hx1, cutY], tiles: north.map((i) => i.tile) });
      if (south.length) out.push({ suffix: `${prefix}-s${h.label}`, refZoom, bounds: [hx0, cutY, hx1, hy1], tiles: south.map((i) => i.tile) });
    }
    return out;
  };

  let parts = splitQuad(items, rootBox, '');
  // Recursively subdivide any piece still larger than maxBytes.
  const final = [];
  const queue = parts.map((p) => ({ ...p, items: items.filter((i) => p.tiles.includes(i.tile)) }));
  while (queue.length) {
    const part = queue.shift();
    const bytes = part.items.reduce((s, i) => s + i.bytes, 0);
    if (bytes > maxBytes && part.items.length >= 2) {
      const sub = splitQuad(part.items, part.bounds, part.suffix);
      if (sub.length > 1) {
        for (const s of sub) queue.push({ ...s, items: part.items.filter((i) => s.tiles.includes(i.tile)) });
        continue;
      }
    }
    final.push({ suffix: part.suffix, refZoom: part.refZoom, bounds: part.bounds, tiles: part.tiles });
  }
  return final;
}


const report = {};
for (const style of fs.readdirSync(looseDir)) {
  const sdir = path.join(looseDir, style);
  if (!fs.statSync(sdir).isDirectory()) continue;
  for (const res of fs.readdirSync(sdir)) for (const fmt of fs.readdirSync(path.join(sdir, res))) {
    const dir = path.join(sdir, res, fmt);
    const tiles = [];
    let ext = null;
    for (const z of fs.readdirSync(dir)) for (const x of fs.readdirSync(path.join(dir, z))) for (const f of fs.readdirSync(path.join(dir, z, x))) {
      ext = f.split(".").pop();
      tiles.push({ z: +z, x: +x, y: +f.split(".")[0], data: fs.readFileSync(path.join(dir, z, x, f)) });
    }
    const dest = path.join(outDir, style, res, fmt);
    fs.mkdirSync(dest, { recursive: true });
    const archives = [];
    for (const band of BANDS) {
      const inBand = tiles.filter((t) => t.z >= band.min && t.z <= band.max);
      if (!inBand.length) continue;
      for (const area of splitBySize(inBand)) {
        const buf = buildPMTiles(area.tiles, { tileType: TYPES[ext], rawTiles: true });
        const file = `${band.name}${area.suffix}-${createHash("sha256").update(buf).digest("hex").slice(0, 12)}.pmtiles`;
        fs.writeFileSync(path.join(dest, file), buf);
        archives.push({
          file, band: band.name,
          minZoom: Math.min(...area.tiles.map((t) => t.z)), maxZoom: Math.max(...area.tiles.map((t) => t.z)),
          ...(area.bounds ? { refZoom: area.refZoom, bounds: area.bounds } : {}),
          _bytes: buf.length, _tiles: area.tiles.length
        });
      }
    }
    fs.writeFileSync(path.join(dest, "archives.json"), JSON.stringify({ version: 1, ext, archives: archives.map(({ _bytes, _tiles, ...a }) => a) }) + "\n");
    report[`${style}/${res}/${fmt}`] = { archives: archives.length, kb: Math.round(archives.reduce((n, a) => n + a._bytes, 0) / 1024), biggestKb: Math.round(Math.max(...archives.map((a) => a._bytes)) / 1024) };
  }
}
fs.writeFileSync(path.join(outDir, "pack-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
