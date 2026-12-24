// The browser checks run in Playwright's own image, so a job must ask for the image and the npm package of the same version:
// a package newer than the image finds no browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("every job in Playwright's image installs the same version of the package, and downloads no browser", () => {
  const jobs = read(".github/workflows/ci.yml").split(/^(?= {2}[a-z-]+:\n)/m).filter((job) => /^ {4}container:/m.test(job));
  assert.ok(jobs.length >= 9, `${jobs.length} jobs in the image`);
  const action = /playwright@(\d+\.\d+\.\d+)/.exec(read(".github/actions/browser-checks/action.yml"))[1];
  const images = new Set();
  for (const job of jobs) {
    const name = job.split(":")[0].trim();
    const [, image, version] = /image: (mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-\S+@sha256:[0-9a-f]{64})/.exec(job) ?? [];
    assert.ok(image, `${name}: the image is named by version and digest`);
    images.add(image);
    assert.equal(/playwright@(\S+)/.exec(job.replace(/^\s*#.*$/gm, ""))?.[1] ?? action, version, `${name}: package and image`);
    assert.doesNotMatch(job, /playwright install/, `${name}: the browsers are in the image`);
  }
  assert.equal(images.size, 1, "one image for all");
});
