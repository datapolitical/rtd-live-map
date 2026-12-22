// Run after scripts/fetch-tiles.sh: adds a low-priority preload link for each style's zoom 16 index (a hashed,
// immutable file) to dist/index.html, so the index is fetched with the first page load, after the critical files.
// public/early-map.js picks the link for the style in use (data-tile-index).
// Usage: node scripts/inject-tile-index.mjs [distDir]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const dist = path.resolve(process.argv[2] || "dist");
const indexPath = path.join(dist, "index.html");
const links = [];
for (const style of ["light", "dark"]) {
  const manifest = path.join(dist, "tiles", "manifest", `${style}.json`);
  if (!existsSync(manifest)) continue;
  const m = JSON.parse(readFileSync(manifest, "utf8"));
  if (!m.index) continue;
  const media = style === "dark" ? "(prefers-color-scheme: dark)" : "(prefers-color-scheme: light), (prefers-color-scheme: no-preference)";
  links.push(`<link rel="preload" as="fetch" crossorigin href="/tiles/pm/${style}/${m.index}" media="${media}" fetchpriority="low" data-tile-index="${style}" />`);
}
// The tile version (scripts/fetch-tiles.sh): the page reads it to build /tiles/img/<version>/... addresses.
const versionFile = path.join(dist, "tiles", "version.txt");
if (existsSync(versionFile)) writeFileSync(path.join(dist, "tile-version.txt"), readFileSync(versionFile, "utf8").trim()); // read by the page to find the current set (never cached)
if (existsSync(versionFile)) links.unshift(`<meta name="tile-version" content="${readFileSync(versionFile, "utf8").trim()}" />`);
// The wider set of zoom 9 and 10 (tiles/make-wide.mjs, the optional release asset tiles-wide.tar): its coverage rides in the
// page, so the map knows which of those tiles exist before it asks. Without the file nothing is added.
const wideFile = path.join(dist, "tiles", "wide.json");
if (existsSync(wideFile)) {
  const wide = JSON.parse(readFileSync(wideFile, "utf8"));
  if (!wide.zooms || !wide.zooms["9"] || !wide.zooms["10"]) throw new Error("tiles/wide.json has no zoom 9 and 10 coverage");
  const content = JSON.stringify({ zooms: wide.zooms }).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  links.push(`<meta name="tile-wide" content="${content}" />`);
}
if (!links.length) { console.log("no tile index: nothing injected"); process.exit(0); }
const headersPath = path.join(dist, "_headers");
if (existsSync(headersPath) && !readFileSync(headersPath, "utf8").includes("/tile-version.txt")) writeFileSync(headersPath, readFileSync(headersPath, "utf8") + "\n/tile-version.txt\n  Cache-Control: no-cache\n");
const html = readFileSync(indexPath, "utf8");
if (html.includes("tile-version") || html.includes("data-tile-index") || html.includes("tile-wide")) { console.log("already injected"); process.exit(0); }
if (!html.includes("</head>")) throw new Error("index.html has no </head>");
writeFileSync(indexPath, html.replace("</head>", `    ${links.join("\n    ")}\n  </head>`));
console.log(`injected ${links.length} tile index preload link(s) into ${indexPath}`);
