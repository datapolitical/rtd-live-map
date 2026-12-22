import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "../scripts/build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TIME = "2026-01-02T03:04:05.000Z";

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

function buildOnce() {
  const dist = path.join(mkdtempSync(path.join(tmpdir(), "rtd-dist-")), "dist");
  const result = build({ src: path.join(root, "public"), dist, commit: COMMIT, builtAt: TIME });
  return { dist, result };
}

const refs = (text) => [...text.matchAll(/(?:href|src)\s*=\s*"([^"]+)"|\bfrom\s*"([^"]+)"|url\(\s*["']?([^"')\s]+)/g)].map((m) => m[1] || m[2] || m[3]);

test("every local reference in dist exists and none names an unhashed script or stylesheet", () => {
  const { dist } = buildOnce();
  const hashedName = /\.[0-9a-f]{8}\.(m?js|css|woff2)$/;
  let checked = 0;
  for (const file of walk(dist)) {
    if (!/\.(html|m?js|css)$/.test(file) || /leaflet\.[0-9a-f]{8}\.js$/.test(file)) continue;
    const rel = path.relative(dist, file);
    for (const ref of refs(readFileSync(file, "utf8"))) {
      if (!/^(\/(?!\/)|\.\.?\/)/.test(ref)) continue;
      if (ref.startsWith("/tuner-data/")) { assert.equal(rel, "dark-tuner.html", `${rel} may not use /tuner-data/ (only the tuner page loads the map library)`); continue; } // fetched into dist after the build, on the tuner page only
      const target = ref.startsWith("/") ? path.join(dist, ref) : path.join(path.dirname(file), ref);
      assert.ok(existsSync(target), `${rel} references ${ref}, which is not in dist`);
      checked++;
      if (/\.(m?js|css|woff2)$/.test(ref)) assert.match(ref, hashedName, `${rel} references the unhashed ${ref}`);
    }
  }
  assert.ok(checked > 15, `only ${checked} references checked`);
  const unhashed = walk(dist).filter((f) => /\.(m?js|css)$/.test(f) && !hashedName.test(f) && path.basename(f) !== "sw.js"); // the offline helper keeps its name
  assert.deepEqual(unhashed, [], "scripts or stylesheets left without a hash in their name");
});

test("a file's hash follows its contents, and an unchanged file keeps its name", () => {
  const a = buildOnce();
  const b = buildOnce();
  assert.deepEqual(a.result.files, b.result.files);
  for (const [old, hashed] of Object.entries(a.result.files)) {
    if (!/\.woff2$/.test(old)) continue;
    const hash = createHash("sha256").update(readFileSync(path.join(a.dist, hashed))).digest("hex").slice(0, 8);
    assert.ok(hashed.includes(`.${hash}.`), `${hashed} is not named for its contents`);
  }
});

test("the early script is byte for byte what _headers hashes, and the build info is in index.html", () => {
  const { dist } = buildOnce();
  const html = readFileSync(path.join(dist, "index.html"), "utf8");
  const early = /<script id="early">([\s\S]*?)<\/script>/.exec(html)[1];
  const hash = createHash("sha256").update(early).digest("base64");
  assert.ok(readFileSync(path.join(dist, "_headers"), "utf8").includes(`'sha256-${hash}'`));
  assert.ok(html.includes(`<meta name="build-info" content="${COMMIT};${TIME}" />`));
});

test("dist/_headers: hashed files immutable, the page and the rest revalidated, no stacked Cache-Control", () => {
  const { dist, result } = buildOnce();
  const text = readFileSync(path.join(dist, "_headers"), "utf8");
  const blocks = new Map(text.split(/\n\s*\n/).map((b) => { const [rule, ...rest] = b.trim().split("\n"); return [rule, rest.join("\n")]; }));
  assert.doesNotMatch(blocks.get("/*"), /Cache-Control/i);
  assert.match(blocks.get("/index.html"), /no-cache/);
  assert.match(blocks.get("/"), /no-cache/);
  assert.match(blocks.get("/manifest.json"), /no-cache/);
  for (const hashed of Object.values(result.files)) assert.match(blocks.get(`/${hashed}`), /public, max-age=31536000, immutable/);
});

test("the head preloads map.js and every module it imports, however deep, under the fingerprinted names", () => {
  const { dist, result } = buildOnce();
  const html = readFileSync(path.join(dist, "index.html"), "utf8");
  const preloaded = new Set([...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]));
  // Walk the built files from the built map.js: every static import must be preloaded.
  const seen = new Set();
  const visit = (href) => {
    if (seen.has(href)) return;
    seen.add(href);
    const text = readFileSync(path.join(dist, href), "utf8");
    for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;'"]*?\bfrom\s*"(\/[^"]+)"|(?:^|\n)\s*import\s*"(\/[^"]+)"/g)) visit((m[1] || m[2]).slice(1));
  };
  visit(`${result.files["map.js"]}`);
  assert.ok(seen.size >= 8, `only ${seen.size} modules found`);
  for (const href of seen) assert.ok(preloaded.has(`/${href}`), `${href} is imported but not preloaded`);
  assert.ok(!html.includes("perf."), "the ?perf overlay is dynamic and must not be preloaded");
});

test("the head order: relay socket first, above every stylesheet; Leaflet and the map builder next", () => {
  const { dist } = buildOnce();
  const html = readFileSync(path.join(dist, "index.html"), "utf8");
  const at = (needle) => { const i = html.indexOf(needle); assert.ok(i >= 0, needle); return i; };
  assert.ok(at('id="early"') < at('rel="stylesheet"'));
  assert.ok(at('id="early"') < at("leaflet."));
  assert.ok(at("leaflet.") < at("early-map.") && at("early-map.") < at('rel="modulepreload"'));
  assert.match(html, /leaflet\.[0-9a-f]{8}\.js" fetchpriority="high"/);
  assert.ok(at('rel="modulepreload"') < at('rel="stylesheet"'));
});

test("sw.js is not fingerprinted, is revalidated, and lists this deploy's files and commit", () => {
  const { dist, result } = buildOnce();
  const sw = readFileSync(path.join(dist, "sw.js"), "utf8");
  const build = JSON.parse(/^const BUILD = (.*); \/\/ @build$/m.exec(sw)[1]);
  assert.equal(build.commit, COMMIT);
  assert.deepEqual(build.files, Object.values(result.files).map((f) => "/" + f).sort());
  const text = readFileSync(path.join(dist, "_headers"), "utf8");
  assert.match(text, /\/sw\.js\n\s+Cache-Control: no-cache/);
  // Our own tiles are same-origin. The one outside host is OSM's, for the /styles page to measure it beside ours (fetch only: no img-src).
  assert.doesNotMatch(text, /img-src[^;]*openstreetmap/);
  assert.match(text, /connect-src[^;]*https:\/\/tile\.openstreetmap\.org/);
  assert.match(text, /img-src[^;]*blob:/);
  assert.match(text, /\/tiles\/img\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  assert.match(text, /\/tiles\/pm\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  assert.match(text, /\/tiles\/manifest\/\*\n\s+Cache-Control: no-cache/);
});

test("the search loads after the first vehicles: map.js reaches it by its fingerprinted name, the head does not preload it, and the offline file list has it", () => {
  const { dist, result } = buildOnce();
  const html = readFileSync(path.join(dist, "index.html"), "utf8");
  const ui = result.files["find-ui.mjs"];
  const find = result.files["find.mjs"];
  assert.match(ui, /^find-ui\.[0-9a-f]{8}\.mjs$/);
  const map = readFileSync(path.join(dist, result.files["map.js"]), "utf8");
  assert.ok(map.includes(`import("/${ui}")`), "map.js should import the built search file by its fingerprinted name");
  assert.ok(!/^\s*import\b[^;]*find-ui/m.test(map), "map.js must not import the search statically");
  assert.ok(!html.includes(ui) && !html.includes(find), "the head must not preload the search");
  assert.ok(readFileSync(path.join(dist, ui), "utf8").includes(`"./${find}"`), "find-ui.mjs should import find.mjs by its fingerprinted name");
  const sw = readFileSync(path.join(dist, "sw.js"), "utf8");
  const files = JSON.parse(/^const BUILD = (.*); \/\/ @build$/m.exec(sw)[1]).files;
  assert.ok(files.includes(`/${ui}`) && files.includes(`/${find}`), "the offline helper should cache the search files");
});
