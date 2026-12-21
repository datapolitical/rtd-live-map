// Write a PMTiles v3 archive from an array of { z, x, y, data } tiles.
// The pmtiles npm package is a reader only; this writes the binary format described in
// https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
//
// Taken from the system map's packer and extended for raster tiles (options.tileType, options.rawTiles).
// Only what this project needs: gzip tile compression by default,
// gzip internal compression, clustered (tiles ordered by Hilbert tile ID),
// with automatic leaf directories when the root directory exceeds 16 KiB.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { zxyToTileId } from 'pmtiles';

export { zxyToTileId };

const HEADER_SIZE = 127;
const INITIAL_READ = 16384; // pmtiles FetchSource reads bytes 0..16383 for header + root directory
const MAX_ROOT_DIR = INITIAL_READ - HEADER_SIZE;

function writeVarint(buf, pos, val) {
  while (val > 0x7f) {
    buf[pos++] = (val & 0x7f) | 0x80;
    val = Math.floor(val / 128);
  }
  buf[pos++] = val & 0x7f;
  return pos;
}

function varintSize(val) {
  let size = 1;
  while (val > 0x7f) { size++; val = Math.floor(val / 128); }
  return size;
}

/** Serialize a directory (array of { tileId, offset, length, runLength }) to bytes. */
function serializeDirectory(entries) {
  const n = entries.length;
  let maxSize = varintSize(n);
  for (const e of entries) {
    maxSize += varintSize(e.tileId) + varintSize(e.runLength) + varintSize(e.length) + varintSize(e.offset + 1) + 4;
  }
  const buf = new Uint8Array(maxSize);
  let pos = 0;

  pos = writeVarint(buf, pos, n);

  let lastId = 0;
  for (const e of entries) {
    pos = writeVarint(buf, pos, e.tileId - lastId);
    lastId = e.tileId;
  }

  for (const e of entries) pos = writeVarint(buf, pos, e.runLength);
  for (const e of entries) pos = writeVarint(buf, pos, e.length);

  let lastOffset = 0;
  let lastLength = 0;
  for (let i = 0; i < n; i++) {
    const e = entries[i];
    if (i > 0 && e.offset === lastOffset + lastLength) {
      pos = writeVarint(buf, pos, 0);
    } else {
      pos = writeVarint(buf, pos, e.offset + 1);
    }
    lastOffset = e.offset;
    lastLength = e.length;
  }

  return buf.subarray(0, pos);
}

function writeUint64LE(view, offset, val) {
  view.setUint32(offset, val % 0x100000000, true);
  view.setUint32(offset + 4, Math.floor(val / 0x100000000), true);
}

/** Split entries into root + leaf directories so header + root always fits in INITIAL_READ bytes. */
function buildDirectories(entries, maxRootDir = MAX_ROOT_DIR) {
  const direct = gzipSync(serializeDirectory(entries), { level: 9 });
  if (direct.length <= maxRootDir) {
    return { root: direct, leaves: Buffer.alloc(0) };
  }
  let leafSize = Math.max(32, Math.ceil(entries.length / 64));
  while (true) {
    const rootEntries = [];
    const leafParts = [];
    let leafOffset = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const chunk = entries.slice(i, i + leafSize);
      const compressed = gzipSync(serializeDirectory(chunk), { level: 9 });
      rootEntries.push({ tileId: chunk[0].tileId, offset: leafOffset, length: compressed.length, runLength: 0 });
      leafParts.push(compressed);
      leafOffset += compressed.length;
    }
    const root = gzipSync(serializeDirectory(rootEntries), { level: 9 });
    if (root.length <= maxRootDir || leafSize >= entries.length) {
      return { root, leaves: Buffer.concat(leafParts) };
    }
    leafSize *= 2;
  }
}

/**
 * Build a PMTiles v3 archive from tiles.
 * @param {Array<{z: number, x: number, y: number, data: Buffer|Uint8Array, gzipped?: Buffer}>} tiles
 * @param {{ bounds?: [number,number,number,number], minZoom?: number, maxZoom?: number }} options
 * @returns {Buffer} The complete PMTiles archive
 */
export function buildPMTiles(tiles, options = {}) {
  if (!tiles.length) throw new Error('Cannot build an empty PMTiles archive');
  const indexed = tiles.map((t) => ({
    tileId: zxyToTileId(t.z, t.x, t.y),
    data: t.data,
    gzipped: t.gzipped,
    z: t.z, x: t.x, y: t.y,
  }));
  indexed.sort((a, b) => a.tileId - b.tileId);

  const dataMap = new Map();
  const tileDataParts = [];
  let dataOffset = 0;

  const entryList = [];
  for (const tile of indexed) {
    if (entryList.length && tile.tileId === entryList.at(-1).tileId) {
      throw new Error(`Duplicate tile coordinate ${tile.z}/${tile.x}/${tile.y} in archive`);
    }
    const hash = createHash('sha256').update(tile.data).digest('hex');
    let ref = dataMap.get(hash);
    if (!ref) {
      const compressed = options.rawTiles ? Buffer.from(tile.data) : (tile.gzipped ?? gzipSync(tile.data, { level: 9 }));
      ref = { offset: dataOffset, length: compressed.length };
      dataMap.set(hash, ref);
      tileDataParts.push(compressed);
      dataOffset += compressed.length;
    }
    entryList.push({
      tileId: tile.tileId,
      offset: ref.offset,
      length: ref.length,
      runLength: 1,
    });
  }

  const merged = [];
  for (const e of entryList) {
    const prev = merged.at(-1);
    if (prev && e.tileId === prev.tileId + prev.runLength && e.offset === prev.offset && e.length === prev.length) {
      prev.runLength++;
    } else {
      merged.push({ ...e });
    }
  }

  const { root: compressedRoot, leaves: compressedLeaves } = buildDirectories(merged, options.maxRootDir);
  const compressedMeta = gzipSync(Buffer.from('{}'), { level: 9 });

  let [minZ, maxZ] = [Infinity, -Infinity];
  let [minLon, minLat, maxLon, maxLat] = [180, 90, -180, -90];
  for (const t of indexed) {
    minZ = Math.min(minZ, t.z);
    maxZ = Math.max(maxZ, t.z);
    const n = 2 ** t.z;
    const w = (t.x / n) * 360 - 180;
    const e = ((t.x + 1) / n) * 360 - 180;
    const nLat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * t.y) / n))) * 180) / Math.PI;
    const sLat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (t.y + 1)) / n))) * 180) / Math.PI;
    minLon = Math.min(minLon, w);
    maxLon = Math.max(maxLon, e);
    minLat = Math.min(minLat, sLat);
    maxLat = Math.max(maxLat, nLat);
  }
  if (options.bounds) [minLon, minLat, maxLon, maxLat] = options.bounds;
  if (options.minZoom !== undefined) minZ = options.minZoom;
  if (options.maxZoom !== undefined) maxZ = options.maxZoom;
  const centerLon = (minLon + maxLon) / 2;
  const centerLat = (minLat + maxLat) / 2;
  const centerZoom = minZ;

  // Layout: [header 127] [root dir] [metadata] [leaf dirs] [tile data]
  const rootDirOffset = HEADER_SIZE;
  const rootDirLength = compressedRoot.length;
  const metaOffset = rootDirOffset + rootDirLength;
  const metaLength = compressedMeta.length;
  const leafDirOffset = metaOffset + metaLength;
  const leafDirLength = compressedLeaves.length;
  const tileDataOffset = leafDirOffset + leafDirLength;
  const tileDataLength = dataOffset;

  const buf = Buffer.alloc(tileDataOffset + tileDataLength);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Magic: "PMTiles" (7 bytes), spec version: 3
  buf.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, 3], 0);
  writeUint64LE(view, 8, rootDirOffset);
  writeUint64LE(view, 16, rootDirLength);
  writeUint64LE(view, 24, metaOffset);
  writeUint64LE(view, 32, metaLength);
  writeUint64LE(view, 40, leafDirOffset);
  writeUint64LE(view, 48, leafDirLength);
  writeUint64LE(view, 56, tileDataOffset);
  writeUint64LE(view, 64, tileDataLength);
  writeUint64LE(view, 72, indexed.length);
  writeUint64LE(view, 80, merged.length);
  writeUint64LE(view, 88, dataMap.size);
  buf[96] = 1; // clustered
  buf[97] = 2; // internalCompression = gzip
  buf[98] = options.rawTiles ? 1 : 2; // tileCompression: none for images, gzip otherwise
  buf[99] = options.tileType ?? 1; // tileType: 1 MVT, 2 PNG, 4 WebP
  buf[100] = minZ;
  buf[101] = maxZ;
  view.setInt32(102, Math.round(minLon * 1e7), true);
  view.setInt32(106, Math.round(minLat * 1e7), true);
  view.setInt32(110, Math.round(maxLon * 1e7), true);
  view.setInt32(114, Math.round(maxLat * 1e7), true);
  buf[118] = centerZoom;
  view.setInt32(119, Math.round(centerLon * 1e7), true);
  view.setInt32(123, Math.round(centerLat * 1e7), true);

  // For a direct index: where each tile's bytes sit in the file (tileDataOffset + the tile's offset in the data).
  if (options.layout) {
    options.layout.tiles = entryList.map((e) => ({ tileId: e.tileId, offset: tileDataOffset + e.offset, length: e.length }));
  }

  compressedRoot.copy(buf, rootDirOffset);
  compressedMeta.copy(buf, metaOffset);
  if (compressedLeaves.length) compressedLeaves.copy(buf, leafDirOffset);
  let offset = tileDataOffset;
  for (const part of tileDataParts) {
    part.copy(buf, offset);
    offset += part.length;
  }

  return buf;
}
