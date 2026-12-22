import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The search button under the gear and its panel. The page checks (scripts/webkit-check.mjs) measure it in a
// browser; these guard the markup and the wiring a browser check cannot see (iOS raises the keyboard only for a
// focus() made inside the tap).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const html = readFileSync(path.join(root, "index.html"), "utf8");
const css = readFileSync(path.join(root, "app.css"), "utf8");
const mapJs = readFileSync(path.join(root, "map.js"), "utf8");

const between = (text, from, to) => { const i = text.indexOf(from); assert.ok(i >= 0, from); const j = text.indexOf(to, i + from.length); assert.ok(j > i, to); return text.slice(i, j); };

test("the search button is a labelled magnifying glass after the gear, controlling its own panel", () => {
  const button = /<button[^>]*id="map-find-toggle"[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0];
  assert.ok(button, "button");
  assert.match(button, /aria-label="Find a route or bus"/);
  assert.match(button, /aria-expanded="false"/);
  assert.match(button, /aria-controls="map-find-panel"/);
  assert.match(button, /<svg[^>]*aria-hidden="true"[\s\S]*<circle[\s\S]*<path/, "an inline svg, not an emoji or a font glyph");
  assert.doesNotMatch(button.replace(/<svg[\s\S]*<\/svg>/, ""), /&#\d+;|[\u{1F50D}\u{1F50E}]/u);
  assert.ok(html.indexOf('id="map-find-toggle"') > html.indexOf('id="map-options-toggle"'), "after the gear");
  assert.match(html, /id="map-find-panel"/);
});

test("the box lives in the search panel, not the gear panel, and is labelled without a visible label", () => {
  const gearPanel = between(html, 'id="map-options-panel"', '<div class="map-find-control"');
  assert.doesNotMatch(gearPanel, /map-find/);
  const panel = between(html, 'id="map-find-panel"', "</body>");
  const input = /<input[^>]*id="map-find-input"[^>]*>/.exec(panel)?.[0];
  assert.ok(input, "input in the search panel");
  assert.match(input, /aria-label="Route or bus number"/);
  assert.match(input, /placeholder="[^"]*[Rr]oute[^"]*name[^"]*bus/);
  assert.match(input, /autocorrect="off"/);
  assert.match(input, /enterkeyhint="search"/);
  assert.doesNotMatch(html, /<label[^>]*for="map-find-input"/);
});

test("the gear panel is what it was: no width, height or scroll override on it", () => {
  const rules = [...css.matchAll(/(^|\n)\.map-options-panel\s*\{([^}]*)\}/g)];
  assert.equal(rules.length, 1);
  assert.doesNotMatch(rules[0][2], /max-height|overflow/);
});

test("the box's font is 16px or more, so iOS does not zoom the page", () => {
  const rule = /\.map-find-input\s*\{([^}]*)\}/.exec(css)[1];
  assert.ok(Number(/font-size:\s*(\d+)px/.exec(rule)[1]) >= 16);
});

test("the card starts one edge gap below the button, whose bottom is about 200px", () => {
  const last = [...css.matchAll(/(^|\n)\.vehicle-card\s*\{([^}]*)\}/g)].at(-1)[2];
  assert.match(last, /top:\s*calc\(env\(safe-area-inset-top\)\s*\+\s*210px\)/);
  assert.match(last, /max-height:\s*min\(46vh,/);
});

test("opening focuses the box inside the tap, before the search code is loaded, and puts the gear panel away", () => {
  const body = between(mapJs, "function setFindOpen(open) {", "\nfindToggle.addEventListener");
  assert.match(body, /findInput\.focus\(/);
  assert.ok(body.indexOf("findInput.focus(") < body.indexOf("loadFind()"), "focus first");
  assert.doesNotMatch(body, /await |\.then\(|setTimeout|requestAnimationFrame/, "synchronous in the tap");
  assert.match(body, /optionsPanel\.hidden = true/);
  assert.match(mapJs, /findToggle\.addEventListener\("click", \(\) => setFindOpen\(findPanel\.hidden\)\)/);
  assert.match(mapJs, /optionsToggle\.addEventListener\("click", \(\) => \{ if \(!optionsPanel\.hidden\) setFindOpen\(false\); \}\)/);
  assert.doesNotMatch(mapJs, /optionsToggle\.addEventListener\("click", loadFind\)/);
});

test("the panel is held to the visual viewport, with a fallback, and closes on a tap outside and on Escape", () => {
  const fit = between(mapJs, "function fitFindPanel() {", "\nwindow.visualViewport");
  assert.match(fit, /visualViewport/);
  assert.match(fit, /window\.innerHeight/);
  assert.match(fit, /style\.maxHeight/);
  assert.match(mapJs, /visualViewport\?\.addEventListener\("resize", fitFindPanel\)/);
  assert.match(mapJs, /visualViewport\?\.addEventListener\("scroll", fitFindPanel\)/);
  assert.match(mapJs, /findRoot\.contains\(e\.target\)\) setFindOpen\(false\)/);
  assert.match(between(mapJs, 'findRoot.addEventListener("keydown"', "\n});"), /Escape[\s\S]*stopPropagation[\s\S]*setFindOpen\(false\)/);
});

test("a pick closes the panel and keeps the 600 ms guard against the map click that follows", () => {
  const close = between(mapJs, "closePanel: () => {", "\n  }\n};");
  assert.match(close, /setFindOpen\(false\)/);
  assert.match(close, /ignoreMapClicksUntil = performance\.now\(\) \+ 600/);
});

test("while the search panel is open the left column sits above an open vehicle card", () => {
  assert.match(css, /body:has\(#map-find-panel:not\(\[hidden\]\)\) \.leaflet-top\.leaflet-left\s*\{\s*z-index:\s*1100;/);
});
