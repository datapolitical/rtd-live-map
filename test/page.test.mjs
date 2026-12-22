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
  // The same moment, the same origin: the snapshot over plain HTTP, drawn if it beats the socket.
  assert.match(early, /fetch\("\/live\/snapshot\?all=1"/);
  assert.match(early, /snapshot-http-start/);
  assert.match(early, /snapshot-http-done/);
  assert.ok(early.indexOf("snapshot-http-start") < early.indexOf("new WebSocket(u)") || early.indexOf("fetch(") < early.indexOf("new WebSocket(u)"));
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

test("the page declares its own light and dark versions, so Safari's Adaptive Dark Mode leaves its colours alone", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../public/app.css", import.meta.url), "utf8");
  if (!/<meta name="color-scheme" content="light dark"/.test(html)) throw new Error("index.html has no color-scheme meta tag");
  if (!/^:root \{\s*color-scheme: light dark;/.test(css)) throw new Error("app.css does not set color-scheme on :root");
});
