// Side-by-side check of our tiles against the OpenStreetMap standard tiles, at three spots and zoom 13-16.
//   node compare.mjs list <tile-list.json>                 the tiles render.mjs must draw (TILE_LIST)
//   node compare.mjs stitch <renderedDir> <outDir>         OSM | ours light | ours dark, one PNG per spot and zoom
// OSM tiles are fetched once each (about 100 requests in all) with an identifying User-Agent, as their tile policy asks.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const SPOTS = [
  { name: "downtown-16th-stout", lat: 39.7480, lng: -104.9955 },
  { name: "union-station", lat: 39.7527, lng: -104.9996 },
  { name: "colfax-broadway", lat: 39.7401, lng: -104.9870 },
  { name: "aurora-metro-center", lat: 39.7086, lng: -104.8182 }
];
const ZOOMS = [13, 14, 15, 16];
const N = 3; // tiles per side
const centreTile = (lat, lng, z) => {
  const r = (lat * Math.PI) / 180;
  return { x: Math.floor(((lng + 180) / 360) * 2 ** z), y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z) };
};
const tilesOf = (spot, z) => {
  const c = centreTile(spot.lat, spot.lng, z), out = [];
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) out.push({ z, x: c.x + i, y: c.y + j });
  return out;
};

const [mode, a, b] = process.argv.slice(2);
if (mode === "list") {
  const list = SPOTS.flatMap((s) => ZOOMS.flatMap((z) => tilesOf(s, z)));
  fs.writeFileSync(a, JSON.stringify(list));
  console.log(`${list.length} tiles`);
} else if (mode === "stitch") {
  fs.mkdirSync(b, { recursive: true });
  const SIZE = 256 * N;
  const sheet = async (z, tiles, fetchTile) => {
    const parts = await Promise.all(tiles.map(async (t, k) => ({ input: await fetchTile(t), left: (k % N) * 256, top: Math.floor(k / N) * 256 })));
    return sharp({ create: { width: SIZE, height: SIZE, channels: 3, background: "#888" } }).composite(parts).png().toBuffer();
  };
  const osm = async (t) => {
    const res = await fetch(`https://tile.openstreetmap.org/${t.z}/${t.x}/${t.y}.png`, { headers: { "user-agent": "rtd-live-map-tile-compare/1 (https://github.com/datapolitical/rtd-live-map)" } });
    if (!res.ok) throw new Error(`osm ${res.status} ${t.z}/${t.x}/${t.y}`);
    await new Promise((r) => setTimeout(r, 250));
    return Buffer.from(await res.arrayBuffer());
  };
  const ours = (style) => async (t) => sharp(fs.readFileSync(path.join(a, style, String(t.z), String(t.x), `${t.y}.webp`))).resize(256, 256).png().toBuffer();
  for (const s of SPOTS) for (const z of ZOOMS) {
    const tiles = tilesOf(s, z);
    const panels = [await sheet(z, tiles, osm), await sheet(z, tiles, ours("light")), await sheet(z, tiles, ours("dark"))];
    const img = await sharp({ create: { width: SIZE * 3 + 8, height: SIZE, channels: 3, background: "#f0f" } })
      .composite(panels.map((input, k) => ({ input, left: k * (SIZE + 4), top: 0 }))).png().toBuffer();
    fs.writeFileSync(path.join(b, `${s.name}-z${z}.png`), img);
    console.log("wrote", `${s.name}-z${z}.png`);
  }
}
