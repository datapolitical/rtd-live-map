// Checks and measures the wide set after tiles/render.mjs has drawn it.
//   - every tile of wide-list.json exists for both styles (else exit 1)
//   - files and bytes per style and zoom
//   - with an ORDINARY directory (the zoom 10 tiles of the release's tiles.tar, laid out img/<style>/10/<x>/<y>.webp):
//     which tiles replace an ordinary one and which are new, and how far each replaced tile moved
//     (mean absolute difference of the pixels, 0-255, and the share of pixels differing by more than 8)
// Usage: node wide-report.mjs <renderedDir> <wide-list.json> <ordinaryDir|-> <out.json>
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const [renderedDir, listFile, ordinaryArg, outFile] = process.argv.slice(2);
const ordinaryDir = ordinaryArg && ordinaryArg !== "-" ? ordinaryArg : null;
const list = JSON.parse(fs.readFileSync(listFile, "utf8"));
const report = { styles: {}, missing: [] };

for (const style of ["light", "dark"]) {
  const s = { files: 0, bytes: 0, perZoom: {}, replaced: 0, added: 0, flat: [], replacedDiff: [] };
  for (const t of list) {
    const file = path.join(renderedDir, style, String(t.z), String(t.x), `${t.y}.webp`);
    if (!fs.existsSync(file)) { report.missing.push(`${style}/${t.z}/${t.x}/${t.y}`); continue; }
    const bytes = fs.statSync(file).size;
    s.files++; s.bytes += bytes;
    const z = (s.perZoom[t.z] ||= { files: 0, bytes: 0, replaced: 0, added: 0 });
    z.files++; z.bytes += bytes;
    const stats = await sharp(file).stats();
    if (stats.channels.every((c) => c.stdev < 1)) s.flat.push(`${t.z}/${t.x}/${t.y}`);
    const old = ordinaryDir && t.z === 10 ? path.join(ordinaryDir, "img", style, "10", String(t.x), `${t.y}.webp`) : null;
    if (old && fs.existsSync(old)) {
      s.replaced++; z.replaced++;
      const a = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const b = await sharp(old).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (a.info.width !== b.info.width || a.info.height !== b.info.height) { s.replacedDiff.push({ tile: `10/${t.x}/${t.y}`, error: "size differs" }); continue; }
      let sum = 0, over = 0;
      for (let i = 0; i < a.data.length; i += 3) {
        const d = (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2])) / 3;
        sum += d; if (d > 8) over++;
      }
      const px = a.data.length / 3;
      s.replacedDiff.push({ tile: `10/${t.x}/${t.y}`, meanDiff: +(sum / px).toFixed(3), overPct: +((over / px) * 100).toFixed(2) });
    } else { s.added++; z.added++; }
  }
  // Every zoom 10 tile of the release's tiles.tar must be replaced, or a patch of old tile would sit among the new ones.
  if (ordinaryDir) {
    const dir = path.join(ordinaryDir, "img", style, "10");
    const inTar = fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((x) => fs.readdirSync(path.join(dir, x)).map((f) => `10/${x}/${f.replace(/\.webp$/, "")}`)) : [];
    const listed = new Set(list.filter((t) => t.z === 10).map((t) => `10/${t.x}/${t.y}`));
    s.ordinaryZoom10 = inTar.length;
    s.ordinaryZoom10NotReplaced = inTar.filter((k) => !listed.has(k));
    if (s.ordinaryZoom10NotReplaced.length) report.missing.push(...s.ordinaryZoom10NotReplaced.map((k) => `${style}/${k} (in tiles.tar, not in the wide set)`));
  }
  s.mb = +(s.bytes / 1048576).toFixed(2);
  for (const z of Object.values(s.perZoom)) z.avgKB = +(z.bytes / z.files / 1024).toFixed(1);
  report.styles[style] = s;
}
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
const line = (style) => { const s = report.styles[style]; return `${style}: ${s.files} files, ${s.mb} MB; replaced ${s.replaced}, added ${s.added}; flat tiles ${s.flat.length}`; };
console.log(line("light")); console.log(line("dark"));
if (report.missing.length) { console.error(`missing ${report.missing.length} tiles, e.g. ${report.missing.slice(0, 5).join(", ")}`); process.exit(1); }
