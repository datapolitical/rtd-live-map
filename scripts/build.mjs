// Builds dist/ from public/ for deploy: every JS module, stylesheet and font gets a name
// carrying a hash of its contents (map.js -> map.1a2b3c4d.js), every reference to it is
// rewritten, and dist/_headers marks those files immutable while index.html and anything
// else unhashed is revalidated every time. The commit and build time go into index.html.
// Usage: node scripts/build.mjs [srcDir] [distDir]   (COMMIT_SHA / BUILD_TIME override git and the clock)
// public/ stays runnable as it is; only dist/ is deployed.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HASHED = /\.(m?js|css|woff2)$/;
const TEXT = /\.(m?js|css|html)$/;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

// Every place a file can name another: module specifiers, url(...) and @import in CSS, href/src in HTML.
const REFERENCE_PATTERNS = {
  js: [/(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"'\n]+)\2/g],
  css: [/(url\(\s*)(["']?)([^"')\s]+)\2/g, /(@import\s*)(["'])([^"'\n]+)\2/g],
  html: [/(\b(?:href|src)\s*=\s*)(["'])([^"'\n]+)\2/g]
};
const kindOf = (file) => (/\.m?js$/.test(file) ? "js" : file.endsWith(".css") ? "css" : file.endsWith(".html") ? "html" : null);

// The offline helper keeps its own name (the browser looks for exactly that file) and changes with every deploy.
const UNHASHED = new Set(["sw.js"]);

// Static imports only (the ?perf overlay is a dynamic import, fetched only on request).
const STATIC_IMPORT = /(?:\bimport|\bexport)\s*(?:[^"'`;()]*?\sfrom\s*)?(["'])([^"'\n]+)\1/g;

export function build({ src, dist, commit, builtAt }) {
  rmSync(dist, { recursive: true, force: true });
  cpSync(src, dist, { recursive: true });
  // The dark map tuner page draws the map in the browser with the very code that draws the tiles: those modules (and no
  // copy of them) are put under /tile-style/ before the files are named, so they are fingerprinted like the rest.
  const tilesSrc = path.resolve(src, "..", "tiles");
  if (existsSync(path.join(src, "dark-tuner.js")) && existsSync(path.join(tilesSrc, "style.mjs"))) {
    mkdirSync(path.join(dist, "tile-style"), { recursive: true });
    for (const name of ["style.mjs", "color.mjs", "tuner.mjs"]) cpSync(path.join(tilesSrc, name), path.join(dist, "tile-style", name));
  }
  const posix = (file) => path.relative(dist, file).split(path.sep).join("/");
  const files = walk(dist);
  const hashable = new Set(files.filter((f) => HASHED.test(f)).map(posix).filter((rel) => !UNHASHED.has(rel)));
  const finalName = new Map(); // old relative path -> hashed relative path

  const resolveRef = (fromRel, spec) => {
    if (!/^(\/|\.\.?\/)/.test(spec) || spec.startsWith("//")) return null;
    const clean = spec.split(/[?#]/)[0];
    const target = clean.startsWith("/") ? clean.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), clean));
    return hashable.has(target) ? target : null;
  };

  const rewrite = (rel, text) => {
    const kind = kindOf(rel);
    if (!kind) return text;
    let out = text;
    for (const pattern of REFERENCE_PATTERNS[kind]) {
      out = out.replace(pattern, (whole, lead, quote, spec) => {
        const target = resolveRef(rel, spec);
        if (!target) return whole;
        const hashed = hashedPath(target, [rel]);
        const base = path.posix.basename(hashed);
        const clean = spec.split(/[?#]/)[0];
        const replacement = (spec.startsWith("/") ? "/" + hashed : clean.slice(0, clean.lastIndexOf("/") + 1) + base) + spec.slice(clean.length);
        return `${lead}${quote}${replacement}${quote}`;
      });
    }
    return out;
  };

  // A file's name depends on its contents after its own references are rewritten, so dependencies are named first.
  const inProgress = new Set();
  function hashedPath(rel, chain = []) {
    if (finalName.has(rel)) return finalName.get(rel);
    if (inProgress.has(rel)) throw new Error(`import cycle through ${[...chain, rel].join(" -> ")}`);
    inProgress.add(rel);
    const abs = path.join(dist, rel);
    let content;
    if (TEXT.test(rel)) {
      content = Buffer.from(rewrite(rel, readFileSync(abs, "utf8")));
    } else content = readFileSync(abs);
    const hash = createHash("sha256").update(content).digest("hex").slice(0, 8);
    const ext = path.posix.extname(rel);
    const hashed = `${rel.slice(0, rel.length - ext.length)}.${hash}${ext}`;
    writeFileSync(abs, content);
    renameSync(abs, path.join(dist, hashed));
    inProgress.delete(rel);
    finalName.set(rel, hashed);
    return hashed;
  }
  for (const rel of [...hashable]) hashedPath(rel);

  // Unhashed text files that can refer to hashed ones (the page).
  const indexPath = path.join(dist, "index.html");
  let html = rewrite("index.html", readFileSync(indexPath, "utf8"));
  html = html.replace(/(<meta name="build-info" content=")[^"]*(")/, `$1${commit};${builtAt}$2`);
  // Every module map.js needs, however deep, announced in the head under its fingerprinted name, so the browser
  // fetches them all in one round instead of finding each one only when its importer arrives. Worked out
  // from the files, so it cannot drift from the code.
  const preload = moduleGraph(src, "map.js", resolveRef).map((rel) => `<link rel="modulepreload" href="/${finalName.get(rel)}" />`);
  html = html.replace("<!--modulepreload-->", preload.join("\n    "));
  writeFileSync(indexPath, html);
  // The base map options page (/styles.html) names its scripts and stylesheets the same way.
  const stylesPath = path.join(dist, "styles.html");
  if (existsSync(stylesPath)) writeFileSync(stylesPath, rewrite("styles.html", readFileSync(stylesPath, "utf8")));

  // The dark map options page (/dark-options.html) likewise.
  const darkOptionsPath = path.join(dist, "dark-options.html");
  if (existsSync(darkOptionsPath)) writeFileSync(darkOptionsPath, rewrite("dark-options.html", readFileSync(darkOptionsPath, "utf8")));

  // The dark map tuner page (/dark-tuner.html) likewise.
  const darkTunerPath = path.join(dist, "dark-tuner.html");
  if (existsSync(darkTunerPath)) writeFileSync(darkTunerPath, rewrite("dark-tuner.html", readFileSync(darkTunerPath, "utf8")));

  // The offline helper: this deploy's commit and every fingerprinted file it should keep.
  const swPath = path.join(dist, "sw.js");
  const sw = readFileSync(swPath, "utf8");
  const swFiles = [...finalName.values()].map((rel) => "/" + rel).sort();
  const swOut = sw.replace(/^const BUILD = .*; \/\/ @build$/m, `const BUILD = ${JSON.stringify({ commit, files: swFiles })}; // @build`);
  if (swOut === sw && commit !== "dev") throw new Error("sw.js has no @build line");
  writeFileSync(swPath, swOut);

  // Headers: security headers everywhere; Cache-Control per file, never stacked from two rules.
  const base = readFileSync(path.join(src, "_headers"), "utf8");
  const common = base.split(/\n\s*\n/)[0].split("\n").filter((line) => !/^\s*Cache-Control:/i.test(line)).join("\n");
  const revalidate = ["/", "/index.html", "/styles.html", "/dark-options.html", "/dark-tuner.html", "/404.html", "/tile-version.txt", "/sw.js", "/sw-off", "/manifest.json", "/icons/*", "/vendor/leaflet/images/*"];
  const rules = [common];
  for (const p of revalidate) rules.push(`${p}\n  Cache-Control: no-cache`);
  // The map tiles (fetched into dist/tiles after this build, see tiles/ and ci.yml): the loose images for a week,
  // the zoom 16 archives (their names carry a hash of their contents) for good, the list that names them not at all.
  rules.push("/tiles/img/*\n  Cache-Control: public, max-age=31536000, immutable");
  rules.push("/tiles/pm/*\n  Cache-Control: public, max-age=31536000, immutable");
  rules.push("/tiles/manifest/*\n  Cache-Control: no-cache");
  rules.push("/tiles/variants/*\n  Cache-Control: no-cache");
  // The tuner page's map library, vector data and fonts (fetched into dist/tuner-data after this build): revalidated, never fingerprinted.
  rules.push("/tuner-data/*\n  Cache-Control: no-cache");
  for (const hashed of [...finalName.values()].sort()) rules.push(`/${hashed}\n  Cache-Control: public, max-age=31536000, immutable`);
  writeFileSync(path.join(dist, "_headers"), rules.join("\n\n") + "\n");
  return { files: Object.fromEntries(finalName), commit, builtAt };
}

/** map.js and everything it imports, in the order found (original names under src). */
export function moduleGraph(src, entry, resolveRef) {
  const seen = [];
  const visit = (rel) => {
    if (seen.includes(rel)) return;
    seen.push(rel);
    const text = readFileSync(path.join(src, rel), "utf8");
    for (const match of text.matchAll(STATIC_IMPORT)) {
      const target = resolveRef(rel, match[2]);
      if (target && /\.m?js$/.test(target)) visit(target);
    }
  };
  visit(entry);
  return seen;
}

function gitCommit(root) {
  if (process.env.COMMIT_SHA) return process.env.COMMIT_SHA.trim();
  try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(); } catch { return "dev"; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const src = path.resolve(process.argv[2] || path.join(root, "public"));
  const dist = path.resolve(process.argv[3] || path.join(root, "dist"));
  const result = build({ src, dist, commit: gitCommit(root), builtAt: process.env.BUILD_TIME || new Date().toISOString() });
  console.log(`built ${dist}: ${Object.keys(result.files).length} fingerprinted files, commit ${result.commit.slice(0, 7)}, ${result.builtAt}`);
}
