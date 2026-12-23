import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The search button and its panel. The page checks (scripts/webkit-check.mjs) measure it in a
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
  assert.match(button, /aria-label="Find a route, stop or bus"/);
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
  assert.match(input, /aria-label="Route, stop or bus number"/);
  assert.match(input, /placeholder="[^"]*[Rr]oute[^"]*stop[^"]*bus/);
  assert.match(input, /autocorrect="off"/);
  assert.match(input, /enterkeyhint="search"/);
  assert.doesNotMatch(html, /<label[^>]*for="map-find-input"/);
});

test("the search panel opens along the top of the screen, clear of the keyboard, with its own close button", () => {
  const rule = /(?:^|\n)\.map-find-panel\s*\{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /position:\s*fixed/);
  assert.match(rule, /top:\s*calc\(env\(safe-area-inset-top\)/);
  assert.match(html, /id="map-find-close" aria-label="Close search"/);
  assert.match(mapJs, /"map-find-close"\)\.addEventListener\("click", \(\) => setFindOpen\(false\)\)/);
});

test("the box's font is 16px or more, so iOS does not zoom the page", () => {
  const rule = /\.map-find-input\s*\{([^}]*)\}/.exec(css)[1];
  assert.ok(Number(/font-size:\s*(\d+)px/.exec(rule)[1]) >= 16);
});

test("a route and a vehicle share one place along the bottom, one at a time; the stations sit along the top", () => {
  const shared = /(?:^|\n)\.vehicle-card,\n\.map-hub-strip,\n\.map-find-chip\s*\{([^}]*)\}/.exec(css)[1];
  assert.match(shared, /bottom:\s*calc\(env\(safe-area-inset-bottom\)/);
  for (const [, rule] of css.matchAll(/(?:^|\n)\.(?:vehicle-card|map-find-chip)\s*\{([^}]*)\}/g)) if (rule !== shared) assert.doesNotMatch(rule, /(?:^|\n)\s*(?:top|bottom|left|right|width):/, "neither moves itself");
  const strip = /(?:^|\n)\.map-hub-strip\s*\{([^}]*)\}/g;
  const own = [...css.matchAll(strip)].map((m) => m[1]).filter((r) => r !== shared).join("\n");
  assert.match(own, /top:\s*calc\(env\(safe-area-inset-top\) \+ var\(--edge-gap\)\)/, "the station boxes clear the top safe area");
  assert.match(own, /bottom:\s*auto/);
  assert.match(css, /body:has\(\.vehicle-card:not\(\[hidden\]\)\) \.map-find-chip \{/);
  // what hangs below the boxes follows them
  assert.match(css, /\.map-status \{[^}]*top:\s*calc\(env\(safe-area-inset-top\) \+ var\(--edge-gap\) \+ var\(--top-extra, 0px\)\)/);
  assert.match(css, /\.map-find-panel \{[^}]*top:\s*calc\(env\(safe-area-inset-top\) \+ var\(--edge-gap\) \+ var\(--top-extra, 0px\)\)/);
});

test("the folded station names are real buttons at least 44px tall", () => {
  assert.match(mapJs, /<button type="button" class="map-hub-fold" data-hub-fold=[^>]*aria-expanded="false"/);
  assert.match(css, /\.map-hub-fold \{[^}]*min-height:\s*44px/);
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

test("while the search or settings panel is open it sits above an open vehicle card", () => {
  assert.match(css, /body:has\(\.map-find-panel:not\(\[hidden\]\)\) \.leaflet-bottom,\nbody:has\(\.map-options-panel:not\(\[hidden\]\)\) \.leaflet-bottom\s*\{\s*z-index:\s*1001;/);
});
