// Lays out the tiles for deploy. Zoom 10-15 stay loose files (<out>/img/<style>/<z>/<x>/<y>.webp).
// Zoom 16 is packed into PMTiles archives, split into size-balanced quadrants (splitBySize, taken from the
// system map's packer) so every archive stays well under Cloudflare Pages' 25 MiB file limit:
// <out>/pm/<style>/z16-<area>-<hash>.pmtiles plus <out>/manifest/<style>.json (file, refZoom, bounds).
// Usage: node pack.mjs <renderedDir> <outDir>
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { buildPMTiles, zxyToTileId } from "./pmtiles-writer.mjs";

const [renderedDir, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
const SPLIT_BYTES = 20 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 22 * 1024 * 1024;
// PACK_ZOOM=17: pack only the zoom 17 tiles (tiles-17.tar): <out>/pm/<style>/z17-*.pmtiles, index17-<hash>.json, manifest/<style>-17.json,
// pack-report-17.json. Without it: zoom 16 and up packed, below loose, as always.
const PACK_ONLY = process.env.PACK_ZOOM ? +process.env.PACK_ZOOM : null;
const SFX = PACK_ONLY ? `-${PACK_ONLY}` : "";
const PACK_FROM = PACK_ONLY ?? 16;
const WEBP = 4;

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
for (const style of fs.readdirSync(renderedDir)) {
  const sdir = path.join(renderedDir, style);
  if (!fs.statSync(sdir).isDirectory()) continue;
  const packed = [];
  let loose = 0, looseBytes = 0;
  for (const z of fs.readdirSync(sdir)) for (const x of fs.readdirSync(path.join(sdir, z))) for (const f of fs.readdirSync(path.join(sdir, z, x))) {
    const from = path.join(sdir, z, x, f);
    if (PACK_ONLY && +z !== PACK_ONLY) continue;
    if (+z >= PACK_FROM) { packed.push({ z: +z, x: +x, y: +f.split(".")[0], data: fs.readFileSync(from) }); continue; }
    const to = path.join(outDir, "img", style, z, x, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    loose++; looseBytes += fs.statSync(from).size;
  }
  const dest = path.join(outDir, "pm", style);
  fs.mkdirSync(dest, { recursive: true });
  const archives = [];
  const indexArchives = [];
  for (const area of splitBySize(packed, SPLIT_BYTES, MAX_ARCHIVE_BYTES)) {
    const layout = {};
    const buf = buildPMTiles(area.tiles, { tileType: WEBP, rawTiles: true, layout });
    const byId = new Map(layout.tiles.map((t) => [t.tileId, t]));
    const file = `z${PACK_FROM}${area.suffix}-${createHash("sha256").update(buf).digest("hex").slice(0, 12)}.pmtiles`;
    fs.writeFileSync(path.join(dest, file), buf);
    // Columns for the direct index: tile x and y (deltas), byte offset (delta from the end of the previous tile), length.
    const cols = { x: [], y: [], o: [], l: [] };
    let px = 0, py = 0, pend = 0;
    for (const t of [...area.tiles].sort((a, b) => zxyToTileId(a.z, a.x, a.y) - zxyToTileId(b.z, b.x, b.y))) {
      const e = byId.get(zxyToTileId(t.z, t.x, t.y));
      cols.x.push(t.x - px); cols.y.push(t.y - py); cols.o.push(e.offset - pend); cols.l.push(e.length);
      px = t.x; py = t.y; pend = e.offset + e.length;
    }
    indexArchives.push({ file, ...cols });
    archives.push({
      file, minZoom: Math.min(...area.tiles.map((t) => t.z)), maxZoom: Math.max(...area.tiles.map((t) => t.z)),
      ...(area.bounds ? { refZoom: area.refZoom, bounds: area.bounds } : {}), _bytes: buf.length
    });
  }
  // One small hashed file holds every archive's tile positions, so the page reads a tile with one range request.
  const indexJson = JSON.stringify({ version: 1, archives: indexArchives });
  const indexFile = `index${PACK_ONLY ?? ""}-${createHash("sha256").update(indexJson).digest("hex").slice(0, 12)}.json`;
  fs.writeFileSync(path.join(dest, indexFile), indexJson);
  fs.mkdirSync(path.join(outDir, "manifest"), { recursive: true });
  fs.writeFileSync(path.join(outDir, "manifest", `${style}${SFX}.json`), JSON.stringify({ version: 2, ext: "webp", index: indexFile, archives: archives.map(({ _bytes, ...a }) => a) }) + "\n");
  report[style] = {
    looseFiles: loose, looseMB: +(looseBytes / 1048576).toFixed(1), packedTiles: packed.length,
    indexKB: +(Buffer.byteLength(indexJson) / 1024).toFixed(1), indexGzipKB: +(zlib.gzipSync(indexJson).length / 1024).toFixed(1), indexBrotliKB: +(zlib.brotliCompressSync(indexJson).length / 1024).toFixed(1),
    archives: archives.length, archiveMB: archives.map((a) => +(a._bytes / 1048576).toFixed(1))
  };
}
fs.writeFileSync(path.join(outDir, `pack-report${SFX}.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
