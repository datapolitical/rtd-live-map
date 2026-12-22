// A name map.js uses from one of the page's own modules but never imports is a ReferenceError the first time
// that line runs, which `node --check` does not see. This finds it before a preview is published.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../public/", import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), "utf8");

function missingImports(source, exportedNames) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  return exportedNames.filter((name) => {
    if (!new RegExp(`(?<![.\\w$])${name}\\s*\\(`).test(code)) return false; // not called here
    const imported = [...code.matchAll(/import\s*\{([^}]*)\}\s*from/g)].some((m) => m[1].split(",").some((part) => part.trim().split(/\s+as\s+/).pop() === name));
    const declared = new RegExp(`(?:function|const|let|var|class)\\s+${name}\\b`).test(code);
    return !imported && !declared;
  });
}

test("map.js imports every function it calls from the page's own modules", () => {
  const exported = new Set();
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".mjs"))) {
    for (const m of read(file).matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+([\w$]+)/gm)) exported.add(m[1]);
  }
  assert.ok(exported.has("isUnrouted"), "the export scan works");
  assert.deepEqual(missingImports(read("map.js"), [...exported]), []);
});

test("the import check sees a call with no import", () => {
  assert.deepEqual(missingImports('import { a } from "/x.mjs";\na(); b();', ["a", "b"]), ["b"]);
});
