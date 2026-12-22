// Temporary: sample tile lists around a few places and stitched pictures of what the renderer drew (branch-only).
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
const PLACES = { downtown: [39.7527, -104.9995], ave13: [39.7370, -104.9407], park: [39.7480, -104.9500], edge: [39.79271, -104.97162] };
const tx = (lo) => Math.floor(((lo + 180) / 360) * 2 ** 17), ty = (la) => Math.floor(((1 - Math.log(Math.tan((la * Math.PI) / 180) + 1 / Math.cos((la * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 17);
const [cmd, a, b] = process.argv.slice(2);
if (cmd === "list") {
  const have = new Set(JSON.parse(fs.readFileSync(a, "utf8")).map((t) => `${t.x},${t.y}`)); const out = [];
  for (const [, [la, lo]] of Object.entries(PLACES)) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const x = tx(lo) + dx, y = ty(la) + dy; if (have.has(`${x},${y}`)) out.push({ z: 17, x, y }); }
  fs.writeFileSync(b, JSON.stringify(out)); console.log(out.length, "tiles");
} else {
  for (const style of ["dark", "light"]) for (const [name, [la, lo]] of Object.entries(PLACES)) {
    const cx = tx(lo), cy = ty(la), comps = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const f = path.join(a, style, "17", String(cx + dx), `${cy + dy}.webp`); if (fs.existsSync(f)) comps.push({ input: f, left: (dx + 1) * 512, top: (dy + 1) * 512 }); }
    await sharp({ create: { width: 1536, height: 1536, channels: 3, background: "#f0f" } }).composite(comps).png().toFile(path.join(b, `${style}-${name}.png`));
  }
}
