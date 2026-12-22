// Temporary (branch label-bend): screen pictures of the wide set at the district's edge, and a seam check.
// Usage: node wide-pics.mjs <rendered dir> <ordinary img dir> <out dir>
import fs from "node:fs"; import path from "node:path"; import sharp from "sharp";
import { readCoverage, lonToX, latToY } from "./make-wide.mjs";
const [rendered, ordinary, out] = process.argv.slice(2);
const cov = readCoverage();
fs.mkdirSync(out, { recursive: true });
const rows = cov[11].map(([y, runs]) => [y, runs]).sort((a, b) => a[0] - b[0]);
// district edge points (zoom 11 tile units): the middle of the northern edge, and the eastern edge
const north = { x: (rows[0][1][0][0] + rows[0][1].at(-1)[1]) / 2 + 0.5, y: rows[0][0] };
const east = (() => { const r = rows[Math.floor(rows.length / 2)]; return { x: r[1].at(-1)[1] + 1, y: r[0] + 0.5 }; })();
const find = (style, z, x, y) => { for (const d of [rendered, ordinary]) { const f = path.join(d, style, String(z), String(x), `${y}.webp`); if (fs.existsSync(f)) return { f, wide: d === rendered }; } return null; };
const GROUND = { dark: "#222326", light: "#f2efe9" };
async function shot(style, z, c, w, h, name) {
  const k = 2 ** (z - 11), cx = c.x * k, cy = c.y * k, comp = [];
  for (let x = Math.floor(cx - w / 512); x <= Math.ceil(cx + w / 512); x++) for (let y = Math.floor(cy - h / 512); y <= Math.ceil(cy + h / 512); y++) {
    const t = find(style, z, x, y); if (!t) continue;
    comp.push({ input: await sharp(t.f).resize(256, 256).png().toBuffer(), left: Math.round((x - cx) * 256 + w / 2), top: Math.round((y - cy) * 256 + h / 2) });
  }
  // composite wants non-negative offsets inside the canvas: crop each tile to the canvas
  const fixed = [];
  for (const t of comp) {
    const l = Math.max(0, -t.left), tp = Math.max(0, -t.top), r = Math.min(256, w - t.left), b = Math.min(256, h - t.top);
    if (r <= l || b <= tp) continue;
    fixed.push({ input: await sharp(t.input).extract({ left: l, top: tp, width: r - l, height: b - tp }).toBuffer(), left: t.left + l, top: t.top + tp });
  }
  await sharp({ create: { width: w, height: h, channels: 3, background: GROUND[style] } }).composite(fixed).png().toFile(path.join(out, name));
}
for (const style of ["dark", "light"]) for (const z of [10, 11, 12]) {
  const k = 2 ** (z - 11);
  for (const [pt, c] of [["north", north], ["east", east]]) {
    await shot(style, z, c, 1440, 900, `${style}-desktop-${pt}-z${z}.png`);
    await shot(style, z, c, 430, 932, `${style}-phone-${pt}-z${z}.png`);
  }
}
// seam check at zoom 11: land colour (the commonest colour) of each new tile against its ordinary neighbours
const modal = async (f) => { const { data } = await sharp(f).resize(64, 64).raw().toBuffer({ resolveWithObject: true }); const m = new Map(); for (let i = 0; i < data.length; i += 3) { const key = `${data[i]},${data[i + 1]},${data[i + 2]}`; m.set(key, (m.get(key) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]; };
const seam = {};
for (const style of ["dark", "light"]) {
  const newDir = path.join(rendered, style, "11"); const mods = new Set();
  for (const xd of fs.readdirSync(newDir)) for (const yf of fs.readdirSync(path.join(newDir, xd))) mods.add(await modal(path.join(newDir, xd, yf)));
  const ord = new Set(); const od = path.join(ordinary, style, "11");
  for (const xd of fs.readdirSync(od)) for (const yf of fs.readdirSync(path.join(od, xd))) ord.add(await modal(path.join(od, xd, yf)));
  seam[style] = { newTileLandColours: [...mods].slice(0, 8), ordinaryTileLandColours: [...ord].slice(0, 8) };
}
fs.writeFileSync(path.join(out, "seam.json"), JSON.stringify({ north, east, seam }, null, 1));
