import test from "node:test";
import assert from "node:assert/strict";
import { decide, parseBuildInfo } from "../scripts/deploy-gate.mjs";

const SHA = "a".repeat(40);
const ok = { event: "push", ref: "refs/heads/main", skipChecks: false, secretsPresent: true, checkUrl: "https://x.pages.dev", sha: SHA, latestMain: SHA,
  results: { test: "success", build: "success", stage: "success", verify: "success" } };
const withResults = (r, extra = {}) => ({ ...ok, ...extra, results: { ...ok.results, ...r } });

test("all green on the newest commit deploys", () => {
  assert.deepEqual(decide(ok), { deploy: true, fail: false, reason: "tests and browser checks passed on the staged build" });
});
test("browser check fails: no deploy, job red", () => {
  const r = decide(withResults({ verify: "failure" }));
  assert.equal(r.deploy, false); assert.equal(r.fail, true);
});
test("browser check skipped: no deploy, job red", () => {
  const r = decide(withResults({ verify: "skipped" }));
  assert.equal(r.deploy, false); assert.equal(r.fail, true);
});
test("browser check missing result: no deploy", () => {
  assert.equal(decide(withResults({ verify: undefined })).deploy, false);
});
test("staging deploy fails: no deploy, red", () => {
  const r = decide(withResults({ stage: "failure", verify: "skipped" }));
  assert.equal(r.deploy, false); assert.equal(r.fail, true);
});
test("no check URL: no deploy even if verify says success", () => {
  const r = decide({ ...ok, checkUrl: "" });
  assert.equal(r.deploy, false); assert.equal(r.fail, true);
});
test("cancelled checks: no deploy", () => {
  assert.equal(decide(withResults({ verify: "cancelled" })).deploy, false);
  assert.equal(decide(withResults({ test: "cancelled" })).deploy, false);
});
test("unit tests fail: no deploy, even on the emergency path", () => {
  assert.equal(decide(withResults({ test: "failure" })).deploy, false);
  assert.equal(decide(withResults({ test: "failure" }, { event: "workflow_dispatch", skipChecks: true })).deploy, false);
});
test("build fails: no deploy", () => {
  assert.equal(decide(withResults({ build: "failure" })).deploy, false);
});
test("older run behind a newer commit: no deploy, not red", () => {
  const r = decide({ ...ok, latestMain: "b".repeat(40) });
  assert.equal(r.deploy, false); assert.equal(r.fail, false); assert.match(r.reason, /superseded/);
});
test("cannot read the head of main: no deploy, red", () => {
  const r = decide({ ...ok, latestMain: "" });
  assert.equal(r.deploy, false); assert.equal(r.fail, true);
});
test("emergency path: skipped checks still deploy once tests pass", () => {
  const r = decide(withResults({ stage: "skipped", verify: "skipped" }, { event: "workflow_dispatch", skipChecks: true, checkUrl: "" }));
  assert.equal(r.deploy, true); assert.match(r.reason, /emergency/);
});
test("manual run with skip=false still needs the checks", () => {
  const r = decide(withResults({ verify: "skipped" }, { event: "workflow_dispatch", skipChecks: false }));
  assert.equal(r.deploy, false); assert.equal(r.fail, true);
});
test("the skip input is ignored on a push", () => {
  assert.equal(decide(withResults({ verify: "skipped" }, { skipChecks: true })).deploy, false);
});
test("emergency path on a superseded commit still does not deploy", () => {
  assert.equal(decide({ ...ok, event: "workflow_dispatch", skipChecks: true, latestMain: "c".repeat(40) }).deploy, false);
});
test("no secrets: nothing deployed, job stays green", () => {
  const r = decide({ ...ok, secretsPresent: false });
  assert.equal(r.deploy, false); assert.equal(r.fail, false);
});
test("pull requests and other branches never deploy", () => {
  assert.equal(decide({ ...ok, event: "pull_request" }).deploy, false);
  assert.equal(decide({ ...ok, ref: "refs/heads/feature", event: "workflow_dispatch", skipChecks: true }).deploy, false);
  assert.equal(decide({ ...ok, ref: "refs/pull/1/merge" }).fail, false);
});
test("parseBuildInfo reads the commit and time", () => {
  assert.deepEqual(parseBuildInfo('<meta name="build-info" content="abc123;2026-01-02T03:04:05Z" />'), { commit: "abc123", builtAt: "2026-01-02T03:04:05Z" });
  assert.equal(parseBuildInfo('<meta name="build-info" content="dev;" />').commit, "dev");
  assert.equal(parseBuildInfo("<html></html>"), null);
});
