// The zoom 17 tile list: the four children of every zoom 16 tile that the map draws (public/tile-coverage.js), so a sharp zoom 17
// tile never sits beside a stretched zoom 16 one (no label is cut between two sizes). Writes [{z:17,x,y}].
// Usage: node make-list17.mjs <out.json>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const text = fs.readFileSync(path.join(here, "../public/tile-coverage.js"), "utf8");
const coverage = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
const out = [];
for (const [y, runs] of coverage.zooms["16"]) for (const [x0, x1] of runs) for (let x = x0; x <= x1; x++) for (const dy of [0, 1]) for (const dx of [0, 1]) out.push({ z: 17, x: x * 2 + dx, y: y * 2 + dy });
fs.writeFileSync(path.resolve(process.argv[2]), JSON.stringify(out));
console.log(out.length, "zoom 17 tiles");
