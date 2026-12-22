// Temporary (branch label-bend): sample tile list and 3x3 mosaics.
import fs from "node:fs"; import path from "node:path"; import sharp from "sharp";
const AREAS = { a13th: [-104.9270, 39.7366], downtown: [-104.9903, 39.7440], boulder: [-105.2705, 40.0150], aurora: [-104.8320, 39.7290], golden: [-105.2300, 39.7300] };
const tile = (lon, lat, z) => [Math.floor(((lon + 180) / 360) * 2 ** z), Math.floor(((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2) * 2 ** z)];
const [mode, a, b] = process.argv.slice(2);
if (mode === "list") {
  const out = [];
  for (const [n, [lo, la]] of Object.entries(AREAS)) for (let z = 12; z <= 16; z++) { const [x, y] = tile(lo, la, z); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push({ z, x: x + i, y: y + j }); }
  fs.writeFileSync(a, JSON.stringify(out));
} else {
  for (const st of ["dark", "light"]) for (const [n, [lo, la]] of Object.entries(AREAS)) for (let z = 12; z <= 16; z++) {
    const [x, y] = tile(lo, la, z); const comp = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const f = path.join(a, st, String(z), String(x + i), `${y + j}.webp`); if (fs.existsSync(f)) comp.push({ input: f, left: (i + 1) * 512, top: (j + 1) * 512 }); }
    fs.mkdirSync(b, { recursive: true });
    await sharp({ create: { width: 1536, height: 1536, channels: 3, background: "#000" } }).composite(comp).png().toFile(path.join(b, `${st}-${n}-z${z}.png`));
  }
}
