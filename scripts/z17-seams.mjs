// Seam check for zoom 17 text: the same tiles drawn with two block grids (tiles/render.mjs META_OFF=0 and META_OFF=2) must come out
// the same. A name cut at a block seam is whole in one grid and cut in the other, so the two pictures of that tile differ.
// A tile "differs" when more than 0.15 % of its pixels change by more than 64 grey levels. Exits 1 when more than 0.5 % of the
// compared tiles differ (FAIL=1) and writes side-by-side pictures of the worst ones.
// Usage: node scripts/z17-seams.mjs <renderedGridA> <renderedGridB> <outDir>      Needs sharp.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
const [A, B, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const grey = async (f) => (await sharp(f).greyscale().raw().toBuffer({ resolveWithObject: true }));
const report = { styles: {} };
let bad = 0, total = 0;
for (const style of ["dark", "light"]) {
  const root = path.join(A, style, "17");
  if (!fs.existsSync(root)) continue;
  const rows = [];
  for (const x of fs.readdirSync(root)) for (const f of fs.readdirSync(path.join(root, x))) {
    const y = f.replace(".webp", ""), a = path.join(root, x, f), b = path.join(B, style, "17", x, f);
    if (!fs.existsSync(b)) continue;
    const ga = await grey(a), gb = await grey(b);
    let n = 0; for (let i = 0; i < ga.data.length; i++) if (Math.abs(ga.data[i] - gb.data[i]) > 64) n++;
    const share = n / ga.data.length;
    // near a block seam of either grid: the tile touches a block edge (grid A: x % 4 is 0 or 3; grid B shifted by 2: x % 4 is 2 or 1)
    rows.push({ x: +x, y: +y, share, differs: share > 0.0015, atSeam: [0, 3].includes(+x % 4) || [0, 3].includes(+y % 4) || [1, 2].includes(+x % 4) || [1, 2].includes(+y % 4) });
  }
  const differs = rows.filter((r) => r.differs);
  report.styles[style] = { compared: rows.length, differs: differs.length, worst: rows.sort((p, q) => q.share - p.share).slice(0, 8).map((r) => ({ x: r.x, y: r.y, share: +(r.share * 100).toFixed(3) })) };
  bad += differs.length; total += rows.length;
  for (const r of rows.slice(0, 6)) {
    const a = path.join(root, String(r.x), `${r.y}.webp`), b = path.join(B, style, "17", String(r.x), `${r.y}.webp`);
    const pa = await sharp(a).png().toBuffer(), pb = await sharp(b).png().toBuffer();
    await sharp({ create: { width: 1044, height: 512, channels: 3, background: "#f00" } }).composite([{ input: pa, left: 0, top: 0 }, { input: pb, left: 532, top: 0 }]).png().toFile(path.join(outDir, `${style}-${r.x}-${r.y}.png`));
  }
}
report.total = { compared: total, differs: bad, share: total ? bad / total : 0 };
fs.writeFileSync(path.join(outDir, "seams.json"), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report.total), JSON.stringify(report.styles));
if (process.env.FAIL === "1" && (total === 0 || bad / total > 0.005)) { console.log("FAIL: cut or changed text between block grids"); process.exit(1); }
