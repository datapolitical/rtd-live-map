import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

// What the iPhone app says to a rider about importing rides must not name a tool or a web page: the import takes a file in
// a listed format from anywhere. Code and comments may say where the file shape comes from; the words on screen may not.
// This reads every string literal in the app's Swift (comments left out) and every string in Info.plist.
// ios/RTDLiveMapTests/MyRideImportTests.swift checks the same on the strings the screens build at run time.

const app = fileURLToPath(new URL("../ios/RTDLiveMap/", import.meta.url));
const banned = /myride|web ?page|masabi/i;

function swiftFiles(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...swiftFiles(path));
    else if (name.endsWith(".swift")) found.push(path);
  }
  return found;
}

// The text inside each string literal on one line of Swift, stopping at a comment.
function literals(line) {
  const found = [];
  let inString = false;
  let current = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inString) {
      if (c === "\\") {
        current += c + (line[i + 1] ?? "");
        i++;
      } else if (c === '"') {
        found.push(current);
        current = "";
        inString = false;
      } else {
        current += c;
      }
    } else if (c === '"') {
      inString = true;
    } else if (c === "/" && line[i + 1] === "/") {
      break;
    }
  }
  return found;
}

test("no string in the iPhone app names MyRide, Masabi or a web page", () => {
  let count = 0;
  const hits = [];
  for (const file of swiftFiles(app)) {
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
      for (const text of literals(line)) {
        count++;
        if (banned.test(text)) hits.push(`${file.slice(app.length)}:${index + 1}: ${text}`);
      }
    });
  }
  assert.ok(count > 500, `the scan found only ${count} string literals, so it is probably broken`);
  assert.deepEqual(hits, []);
});

test("no string in Info.plist names MyRide, and the CSV document type is called Ride list", () => {
  const plist = readFileSync(join(app, "Info.plist"), "utf8");
  const strings = [...plist.matchAll(/<string>([^<]*)<\/string>/g)].map(match => match[1]);
  assert.ok(strings.length > 5);
  assert.deepEqual(strings.filter(text => banned.test(text)), []);
  assert.ok(strings.includes("Ride list"));
  assert.match(plist, /<key>LSSupportsOpeningDocumentsInPlace<\/key>\s*<false\/>/);
});
