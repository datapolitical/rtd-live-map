import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

test("the head script's hash in _headers matches the script in index.html", () => {
  const early = /<script id="early">([\s\S]*?)<\/script>/.exec(read("public/index.html"))[1];
  const hash = createHash("sha256").update(early).digest("base64");
  assert.ok(read("public/_headers").includes(`'sha256-${hash}'`), "run the hash step: _headers is out of date");
});

test("the head script opens the relay socket before map.js, asking for gzip and the no-trip buses", () => {
  const html = read("public/index.html");
  const early = /<script id="early">([\s\S]*?)<\/script>/.exec(html)[1];
  assert.match(early, /new WebSocket/);
  assert.match(early, /"gz"/);
  assert.match(early, /"all"/);
  assert.ok(html.indexOf('id="early"') < html.indexOf('src="/map.js"'));
  // Nothing the browser must wait for sits above it: no stylesheet before the socket opens.
  assert.ok(html.indexOf('id="early"') < html.indexOf('rel="stylesheet"'));
  assert.ok(html.indexOf('id="early"') < html.indexOf("leaflet.js"));
});

test("the page is named RTD Live Map, short name Live, and never says Next Ride", () => {
  const manifest = JSON.parse(read("public/manifest.json"));
  assert.equal(manifest.name, "RTD Live Map");
  assert.equal(manifest.short_name, "Live");
  assert.match(read("public/index.html"), /<title>RTD Live Map<\/title>/);
  for (const file of ["public/index.html", "public/manifest.json", "public/map.js", "public/display.mjs", "README.md"]) {
    assert.doesNotMatch(read(file), /next ?ride/i, file);
  }
});

test("nothing private is in the tree", () => {
  // Written in pieces so this file does not itself contain the words it forbids.
  const word = (...parts) => new RegExp(parts.join(""), "i");
  const banned = [word("ts\\.", "net"), word("gira", "ffe"), /\b100\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, word("/s", "rv/"), word("/ho", "me/"), word("board", "\\.json"), word("pres", "ence"), word("\\bpu", "lse\\b"), word("home ?assi", "stant")];
  const skip = new Set([".git", "node_modules", "vendor", "icons", ".wrangler"]);
  const files = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      if (skip.has(name)) continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(m?js|json|jsonc|html|css|md|ya?ml)$/.test(name) && name !== "page.test.mjs") files.push(full);
    }
  })(root);
  assert.ok(files.length > 10);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of banned) {
      assert.doesNotMatch(text, pattern, `${path.relative(root, file)} matches ${pattern}`);
    }
  }
});

test("coveredBottomPx: the part of a screen-tall map hidden by the toolbar, never negative", async () => {
  const { coveredBottomPx } = await import("../public/map-core.mjs");
  assert.equal(coveredBottomPx(874, 800), 74);
  assert.equal(coveredBottomPx(800, 800), 0);
  assert.equal(coveredBottomPx(700, 800), 0);
  assert.equal(coveredBottomPx(NaN, 800), 0);
  assert.equal(coveredBottomPx(874, 0), 0);
});

test("ios-layout.js: only iOS browsers get the class and screen height; Home Screen mode and others keep the plain layout", async () => {
  const { default: vm } = await import("node:vm");
  const code = read("public/ios-layout.js");
  const run = ({ touchCallout, standalone = false, outerHeight = 874 }) => {
    const classes = new Set(), props = {}, listeners = {};
    const window = {
      CSS: { supports: (p) => touchCallout && p === "-webkit-touch-callout" }, outerHeight, innerWidth: 402, innerHeight: 654,
      addEventListener: (n, f) => { listeners[n] = f; }, scrollY: 0, scrollX: 0, scrollTo() {}, matchMedia: () => ({ matches: standalone })
    };
    const document = { documentElement: { classList: { add: (c) => classes.add(c) }, style: { setProperty: (k, v) => { props[k] = v; } } }, activeElement: null };
    vm.runInNewContext(code, { window, document, CSS: window.CSS, navigator: { standalone }, matchMedia: window.matchMedia, screen: { width: 402, height: 874 } });
    return { classes, props, listeners };
  };
  const ios = run({ touchCallout: true });
  assert.ok(ios.classes.has("ios-webkit"));
  assert.equal(ios.props["--ios-screen-height"], "874px");
  assert.ok(ios.listeners.resize && ios.listeners.scroll);
  // an outerHeight no taller than the page must not shrink the page below the screen
  assert.equal(run({ touchCallout: true, outerHeight: 654 }).props["--ios-screen-height"], "874px");
  assert.equal(run({ touchCallout: false }).classes.size, 0);
  assert.equal(run({ touchCallout: true, standalone: true }).classes.size, 0);
});

test("ios-layout.js is a plain blocking script after the relay socket and before Leaflet (the CSP needs no new hash)", () => {
  const html = read("public/index.html");
  assert.match(html, /<script src="\/ios-layout\.js"><\/script>/);
  assert.ok(html.indexOf('id="early"') < html.indexOf("ios-layout.js"));
  assert.ok(html.indexOf("ios-layout.js") < html.indexOf("leaflet.js"));
});
