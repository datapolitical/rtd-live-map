// BRANCH ONLY (wide-tiles). Numbers for the report: the site before and after the wide tiles (file count, largest file,
// size), the tiles the wide set adds and replaces per style, and the zoom 11 estimate from the real size of today's zoom 11.
// Usage: node stats.mjs <distBase> <distWide> <wide-report.json> <wide-plan.json> <out.json>   (prints markdown)
import fs from "node:fs";
import path from "node:path";

const [baseDir, wideDir, reportFile, planFile, outFile] = process.argv.slice(2);
const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));

function walk(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) out.push(...walk(full)); else out.push({ file: full, size: st.size });
  }
  return out;
}
function site(dir) {
  const files = walk(dir);
  const biggest = files.reduce((a, b) => (b.size > a.size ? b : a));
  return { files: files.length, mb: +(files.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(1), largest: { path: path.relative(dir, biggest.file), mb: +(biggest.size / 1048576).toFixed(2) }, all: files };
}
const base = site(baseDir), wide = site(wideDir);
// today's tiles by style and zoom: files and mean bytes
function perZoom(dir) {
  const res = { light: {}, dark: {} };
  for (const f of walk(path.join(dir, "tiles", "img"))) {
    const m = /\/img\/[^/]+\/(light|dark)\/(\d+)\//.exec(f.file.split(path.sep).join("/"));
    if (!m) continue;
    const z = (res[m[1]][m[2]] ||= { files: 0, bytes: 0 });
    z.files++; z.bytes += f.size;
  }
  return res;
}
const today = perZoom(baseDir);
const z11 = {};
for (const style of ["light", "dark"]) {
  const t = today[style][11];
  const avg = t.bytes / t.files;
  z11[style] = { todayFiles: t.files, avgKB: +(avg / 1024).toFixed(1), tiles: plan.zoom11.tiles, added: plan.zoom11.added, replaced: plan.zoom11.alreadyInTheOrdinarySet, assetMB: +((plan.zoom11.tiles * avg) / 1048576).toFixed(1), addedMB: +((plan.zoom11.added * avg) / 1048576).toFixed(1) };
}
const out = {
  before: { files: base.files, mb: base.mb, largest: base.largest }, after: { files: wide.files, mb: wide.mb, largest: wide.largest },
  addedFiles: wide.files - base.files,
  wide: Object.fromEntries(["light", "dark"].map((s) => [s, { files: report.styles[s].files, mb: report.styles[s].mb, replaced: report.styles[s].replaced, added: report.styles[s].added, perZoom: report.styles[s].perZoom }])),
  today10: { light: today.light[10], dark: today.dark[10] }, zoom11: z11
};
fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
const md = [];
md.push("### Site size");
md.push(`| | files | MB | largest file |`, `|---|---|---|---|`);
md.push(`| today's tiles | ${out.before.files} | ${out.before.mb} | ${out.before.largest.path} (${out.before.largest.mb} MB) |`);
md.push(`| with the wide tiles | ${out.after.files} | ${out.after.mb} | ${out.after.largest.path} (${out.after.largest.mb} MB) |`);
md.push("", "### Wide tiles per style", `| style | files | MB | replaced (zoom 10) | added |`, `|---|---|---|---|---|`);
for (const s of ["light", "dark"]) md.push(`| ${s} | ${out.wide[s].files} | ${out.wide[s].mb} | ${out.wide[s].replaced} | ${out.wide[s].added} |`);
md.push("", "### Zoom 11 (not built)", `| style | tiles | added | replaced | mean KB of today's zoom 11 | asset MB | of which new MB |`, `|---|---|---|---|---|---|---|`);
for (const s of ["light", "dark"]) md.push(`| ${s} | ${z11[s].tiles} | ${z11[s].added} | ${z11[s].replaced} | ${z11[s].avgKB} | ${z11[s].assetMB} | ${z11[s].addedMB} |`);
console.log(md.join("\n"));
