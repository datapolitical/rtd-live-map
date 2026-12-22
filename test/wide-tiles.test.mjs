// The wider set of zoom 9 and 10 tiles: the area it covers, how the page learns about it, and how a deploy overlays it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { reachesPastExtract, plan, readCoverage, inCoverage, lonToX, latToY, districtBox, PHONE, DESKTOP, DOWNTOWN } from "../tiles/make-wide.mjs";

const root = new URL("..", import.meta.url).pathname;
const coverage = readCoverage();
const { zooms, list, plan: p } = plan(coverage);
const TILE = 256;

// Every tile a screen of w x h CSS pixels centred at tile position (cx, cy) of zoom z touches.
function tilesShown(cx, cy, z, w, h) {
  const out = [];
  for (let x = Math.floor(cx - w / 2 / TILE); x <= Math.ceil(cx + w / 2 / TILE) - 1; x++) for (let y = Math.floor(cy - h / 2 / TILE); y <= Math.ceil(cy + h / 2 / TILE) - 1; y++) out.push([x, y]);
  return out;
}

test("a phone centred anywhere in the district sees no missing tile at zoom 9 and 10, held either way", () => {
  for (const z of [9, 10]) {
    const d = districtBox(coverage, z);
    for (let cx = d.x0; cx <= d.x1; cx += 0.125) for (let cy = d.y0; cy <= d.y1; cy += 0.125) {
      for (const [w, h] of [[PHONE.w, PHONE.h], [PHONE.h, PHONE.w]]) for (const [x, y] of tilesShown(cx, cy, z, w, h)) assert.ok(inCoverage(zooms[z], x, y), `zoom ${z}: tile ${x}/${y} missing for a ${w}x${h} screen centred at ${cx},${cy}`);
    }
  }
});

test("a 1920x1080 window centred on downtown Denver sees no missing tile at zoom 9 and 10", () => {
  for (const z of [9, 10]) for (const [x, y] of tilesShown(lonToX(DOWNTOWN.lng, z), latToY(DOWNTOWN.lat, z), z, DESKTOP.w, DESKTOP.h)) assert.ok(inCoverage(zooms[z], x, y), `zoom ${z}: tile ${x}/${y}`);
});

test("the wide set holds every ordinary zoom 10 tile (they are redrawn, none is lost), and zoom 9 is all new", () => {
  for (const [y, runs] of coverage[10]) for (const [a, b] of runs) for (let x = a; x <= b; x++) assert.ok(inCoverage(zooms[10], x, y), `10/${x}/${y}`);
  assert.equal(coverage[9], undefined);
  assert.equal(list.length, p.perZoom[9].tiles + p.perZoom[10].tiles);
  assert.equal(p.perZoom[10].alreadyInTheOrdinarySet + p.perZoom[10].added, p.perZoom[10].tiles);
  assert.ok(list.every((t) => t.z === 9 || t.z === 10));
});

test("the extract box holds every metatile the renderer draws, with room for its padding", () => {
  const [w, s, e, n] = p.extractBbox.split(",").map(Number);
  for (const t of list) {
    const x0 = (t.x / 2 ** t.z) * 360 - 180, x1 = ((t.x + 1) / 2 ** t.z) * 360 - 180;
    assert.ok(x0 > w && x1 < e, `tile ${t.z}/${t.x}/${t.y} is east-west outside ${p.extractBbox}`);
    const lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** t.z))) * 180) / Math.PI;
    assert.ok(lat(t.y + 1) > s && lat(t.y) < n, `tile ${t.z}/${t.x}/${t.y} is north-south outside ${p.extractBbox}`);
  }
});

// ---- the page's side: public/early-map.js in a stub browser ----
function earlyMap(metaContent) {
  const L = {
    TileLayer: {
      prototype: { createTile() { return { real: true }; } },
      extend(proto) { function Layer(url, options) { this.options = options; } Layer.prototype = { ...proto, on() { return this; }, addTo() { return this; }, redraw() {} }; return Layer; }
    }
  };
  const sandbox = {
    RTD_TILE_COVERAGE: { zooms: Object.fromEntries(Object.entries(coverage).filter(([z]) => +z <= 13)) },
    document: {
      querySelector: (sel) => (sel === 'meta[name="tile-wide"]' && metaContent != null ? { content: metaContent } : null),
      querySelectorAll: () => [],
      createElement: () => ({ blank: true, setAttribute() {} })
    },
    location: { hostname: "live.example", search: "" }, performance: { mark() {} }, localStorage: { getItem: () => null },
    setTimeout: () => 0, matchMedia: () => ({ matches: false, addEventListener() {} }), fetch: () => Promise.reject(new Error("offline")), Promise
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "public/early-map.js"), "utf8"), sandbox);
  const layer = sandbox.__rtdTiles(L, {});
  return { options: layer.options, exists: (z, x, y) => layer.createTile({ z, x, y }, () => {}).real === true };
}

const wideMeta = JSON.stringify({ zooms });

test("without the tag the tiles are what they were: zoom 10 is the lowest native zoom, zoom 9 has none, the district's edge is the edge", () => {
  const page = earlyMap(null);
  assert.equal(page.options.minNativeZoom, 10);
  assert.ok(page.exists(10, 212, 388));
  assert.ok(!page.exists(10, 209, 384));
  assert.ok(!page.exists(9, 106, 193));
});

test("with the tag zoom 9 is drawn from its own tiles and zoom 10 reaches past the district", () => {
  const page = earlyMap(wideMeta);
  assert.equal(page.options.minNativeZoom, 9);
  assert.ok(page.exists(9, 106, 193));
  assert.ok(page.exists(10, 209, 384));
  assert.ok(page.exists(10, 212, 388));
  assert.ok(!page.exists(10, 200, 384));
  assert.ok(page.exists(11, 424, 777), "the district's own zoom 11 tiles are still there");
  assert.ok(page.exists(11, 420, 771), "zoom 11 reaches past the district too");
  assert.ok(!page.exists(11, 410, 771));
  assert.ok(!earlyMap(null).exists(11, 420, 771), "without the tag zoom 11 is the district only");
});

test("a tag that cannot be read leaves the ordinary tiles", () => {
  for (const bad of ["{", "null", '{"zooms":{"10":[]}}']) assert.equal(earlyMap(bad).options.minNativeZoom, 10, bad);
});

// ---- the deploy's side: scripts/fetch-tiles.sh and scripts/inject-tile-index.mjs ----
function deploy({ withWide }) {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "wide-"));
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(t, file)), { recursive: true }); fs.writeFileSync(path.join(t, file), text); };
  put("src/img/light/10/211/386.webp", "old"); put("src/img/dark/10/211/386.webp", "old");
  put("wsrc/img/light/10/211/386.webp", "new"); put("wsrc/img/light/9/105/193.webp", "nine"); put("wsrc/img/dark/10/211/386.webp", "new"); put("wsrc/img/dark/9/105/193.webp", "nine");
  put("wsrc/wide.json", JSON.stringify({ version: 1, zooms }));
  put("rel/tiles.tar", ""); put("rel/tiles-wide.tar", "");
  execFileSync("tar", ["-cf", path.join(t, "rel/tiles.tar"), "-C", path.join(t, "src"), "."]);
  execFileSync("tar", ["-cf", path.join(t, "rel/tiles-wide.tar"), "-C", path.join(t, "wsrc"), "."]);
  // gh stand-in: copies the asset named by --pattern from rel/, fails when there is none (as gh does for a missing asset)
  put("bin/gh", `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in --pattern) p=$2; shift;; --dir) d=$2; shift;; esac; shift; done\n${withWide ? "" : '[ "$p" = tiles-wide.tar ] && exit 1\n'}[ -f "${t}/rel/$p" ] && cp "${t}/rel/$p" "$d/" || exit 1\n`);
  fs.chmodSync(path.join(t, "bin/gh"), 0o755);
  fs.mkdirSync(path.join(t, "dist"));
  fs.copyFileSync(path.join(root, "public/index.html"), path.join(t, "dist/index.html"));
  const env = { ...process.env, PATH: `${path.join(t, "bin")}:${process.env.PATH}` };
  execFileSync("sh", [path.join(root, "scripts/fetch-tiles.sh"), path.join(t, "dist")], { env, stdio: "pipe" });
  execFileSync("node", [path.join(root, "scripts/inject-tile-index.mjs"), path.join(t, "dist")], { env, stdio: "pipe" });
  const version = fs.readFileSync(path.join(t, "dist/tiles/version.txt"), "utf8");
  const sha = (...files) => execFileSync("sh", ["-c", `cat ${files.map((f) => path.join(t, "rel", f)).join(" ")} | sha256sum | cut -c1-10`]).toString().trim();
  return { t, version, sha, html: fs.readFileSync(path.join(t, "dist/index.html"), "utf8"), read: (f) => fs.readFileSync(path.join(t, "dist/tiles", f), "utf8") };
}

test("a deploy without the wide asset is exactly what it was: same version, no zoom 9, no tag", () => {
  const d = deploy({ withWide: false });
  assert.equal(d.version, d.sha("tiles.tar"));
  assert.equal(d.read(`img/${d.version}/light/10/211/386.webp`), "old");
  assert.ok(!fs.existsSync(path.join(d.t, "dist/tiles/img", d.version, "light/9")));
  assert.ok(!fs.existsSync(path.join(d.t, "dist/tiles/wide.json")));
  assert.doesNotMatch(d.html, /tile-wide/);
});

test("a deploy with the wide asset overlays it, takes a new version from both tars and names the coverage in the page", () => {
  const d = deploy({ withWide: true });
  assert.equal(d.version, d.sha("tiles.tar", "tiles-wide.tar"));
  assert.notEqual(d.version, d.sha("tiles.tar"));
  assert.equal(d.read(`img/${d.version}/light/10/211/386.webp`), "new", "the district's own zoom 10 tile is replaced by the redrawn one");
  assert.equal(d.read(`img/${d.version}/dark/9/105/193.webp`), "nine");
  const tag = /<meta name="tile-wide" content="([^"]*)" \/>/.exec(d.html);
  assert.ok(tag, "the page names the wide coverage");
  assert.deepEqual(JSON.parse(tag[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&amp;/g, "&")), { zooms });
  assert.match(d.html, new RegExp(`<meta name="tile-version" content="${d.version}"`));
});

// ---- the dark wide tiles' land colour ----
import { PALETTES, makeStyle, LAND } from "../tiles/style.mjs";
import { wideDarkPalette, WIDE_DARK_LAND, WIDE_DARK_DEFAULT } from "../tiles/make-wide.mjs";

const styleOf = (name, palette) => makeStyle(name, { palette, tilesUrl: "x/{z}/{x}/{y}", glyphsUrl: "g/{fontstack}/{range}", stopsUrl: "s" });

test("the dark wide tiles are on dark gray land (#131416) by default and the shared dark palette is untouched", () => {
  assert.equal(WIDE_DARK_DEFAULT, "soft");
  assert.equal(WIDE_DARK_LAND.soft, "#131416");
  assert.equal(PALETTES.dark.land, "#000000");
  assert.equal(LAND.dark, "#000000");
  assert.equal(wideDarkPalette().land, "#131416");
  assert.equal(wideDarkPalette(undefined, [9, 10]).land, "#131416");
});

test("only the land colour differs: the wide dark palette and style equal the shared dark ones except the background", () => {
  const { land: wideLand, ...wideRest } = wideDarkPalette();
  const { land: baseLand, ...baseRest } = PALETTES.dark;
  assert.deepEqual(wideRest, baseRest);
  const base = styleOf("dark"), wide = styleOf("dark", wideDarkPalette());
  assert.equal(base.layers[0].id, "background");
  assert.equal(base.layers[0].paint["background-color"], "#000000");
  assert.equal(wide.layers[0].paint["background-color"], "#131416");
  assert.deepEqual(wide.layers.slice(1), base.layers.slice(1));
  assert.deepEqual({ ...wide, layers: null }, { ...base, layers: null });
});

test("the default dark style, and the light style, are what they were: black land, #f2efe9 land", () => {
  assert.equal(styleOf("dark").layers[0].paint["background-color"], "#000000");
  assert.equal(styleOf("light").layers[0].paint["background-color"], "#f2efe9");
  wideDarkPalette();
  assert.equal(PALETTES.dark.land, "#000000");
});

test("the dark land is for zoom 10 and below only: render.mjs asks for it with the zooms it draws, and zoom 11 is refused", () => {
  assert.doesNotThrow(() => wideDarkPalette(undefined, [9, 10]));
  assert.throws(() => wideDarkPalette(undefined, [10, 11]), /zoom 10 and below/);
  assert.throws(() => wideDarkPalette("nope"), /unknown/);
  const render = fs.readFileSync(path.join(root, "tiles/render.mjs"), "utf8");
  assert.match(render, /wideDarkPalette\(WIDE_VARIANTS\[process\.env\.WIDE_DARK\] \? process\.env\.WIDE_DARK : undefined, \[\.\.\.new Set\(wanted\.map/);
  // the ordinary tiles workflow draws with no WIDE_DARK, so its dark tiles keep the black land
  const tilesYml = fs.readFileSync(path.join(root, ".github/workflows/tiles.yml"), "utf8");
  assert.doesNotMatch(tilesYml, /WIDE_DARK/);
  // the wide workflow draws the dark tiles on the default
  const wideYml = fs.readFileSync(path.join(root, ".github/workflows/tiles-wide.yml"), "utf8");
  assert.match(wideYml, /WIDE_DARK: soft/);
});

// ---- zoom 11 outside the district ----
test("zoom 11: the area holds every ordinary zoom 11 tile, only the missing tiles are drawn, and a screen at the district's edge sees none missing", () => {
  const { outerList } = plan(coverage);
  assert.ok(outerList.length > 0 && outerList.every((t) => t.z === 11));
  for (const [y, runs] of coverage[11]) for (const [a, b] of runs) for (let x = a; x <= b; x++) assert.ok(inCoverage(zooms[11], x, y), `11/${x}/${y}`);
  // drawn: the tiles the ordinary set lacks, and the ordinary ones that reach past its extract (black where the data ran out)
  for (const t of outerList) { assert.ok(inCoverage(zooms[11], t.x, t.y)); if (inCoverage(coverage[11], t.x, t.y)) assert.ok(reachesPastExtract(11, t.x, t.y), `11/${t.x}/${t.y} is ordinary and well inside the extract`); }
  assert.equal(outerList.length, p.zoom11.added + p.zoom11.redrawnAtTheEdge);
  for (const [y, runs] of coverage[11]) for (const [a, b] of runs) for (let x = a; x <= b; x++) if (!reachesPastExtract(11, x, y)) assert.ok(!outerList.some((t) => t.x === x && t.y === y), `11/${x}/${y} must stay as it is`);
  const d = districtBox(coverage, 11);
  for (let cx = d.x0; cx <= d.x1; cx += 0.25) for (let cy = d.y0; cy <= d.y1; cy += 0.25) for (const [w, h] of [[PHONE.w, PHONE.h], [PHONE.h, PHONE.w]]) for (const [x, y] of tilesShown(cx, cy, 11, w, h)) assert.ok(inCoverage(zooms[11], x, y), `zoom 11: tile ${x}/${y} missing for a ${w}x${h} screen centred at ${cx},${cy}`);
});

test("zoom 11 stays in the dark palette of the ordinary tiles (the wide land colour is for zoom 10 and below), and the monthly run redraws and publishes the wide set", () => {
  const wideYml = fs.readFileSync(path.join(root, ".github/workflows/tiles-wide.yml"), "utf8");
  assert.match(wideYml, /TILE_LIST: \.\.\/wide-out\/wide-list-11\.json\n\s+run:/);
  const tilesYml = fs.readFileSync(path.join(root, ".github/workflows/tiles.yml"), "utf8");
  assert.match(tilesYml, /uses: \.\/\.github\/workflows\/tiles-wide\.yml/);
  assert.match(tilesYml, /gh release upload tiles wide-artifact\/tiles-wide\.tar --clobber/);
});
