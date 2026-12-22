import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");

// ---- /sw.js: kept only for phones that still hold the old helper ----
function runWorker(cacheNames) {
  const listeners = {};
  const calls = { skipWaiting: 0, deleted: [], unregistered: 0 };
  const sandbox = {
    self: {
      addEventListener: (type, fn) => { listeners[type] = fn; },
      skipWaiting: () => { calls.skipWaiting++; },
      registration: { unregister: async () => { calls.unregistered++; } },
    },
    caches: { keys: async () => cacheNames, delete: async (n) => { calls.deleted.push(n); return true; } },
  };
  vm.runInNewContext(read("public/sw.js"), sandbox);
  return { listeners, calls };
}

test("sw.js has no fetch handler: it never touches a request", () => {
  const { listeners } = runWorker([]);
  assert.deepEqual(Object.keys(listeners).sort(), ["activate", "install"]);
  assert.doesNotMatch(read("public/sw.js"), /addEventListener\(\s*["']fetch["']|respondWith|addRoutes/);
});

test("sw.js takes over at install, deletes the old caches and unregisters itself at activation", async () => {
  const { listeners, calls } = runWorker(["assets", "tiles", "pages-abc"]);
  listeners.install();
  assert.equal(calls.skipWaiting, 1);
  let work;
  listeners.activate({ waitUntil: (p) => { work = p; } });
  await work;
  assert.deepEqual(calls.deleted, ["assets", "tiles", "pages-abc"]);
  assert.equal(calls.unregistered, 1);
});

test("sw.js says in a comment why it must stay", () => {
  assert.match(read("public/sw.js"), /DO NOT DELETE/);
});

// ---- the page: it removes a leftover helper quietly ----
async function withBrowserGlobals(setup, run) {
  const saved = ["navigator", "caches", "localStorage", "sessionStorage", "performance"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try { setup(); return await run(await import(`../public/offline.mjs?t=${Math.random()}`)); }
  finally { for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
}
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

test("the page unregisters a leftover worker and deletes only the old helper's caches", async () => {
  const state = { unregistered: 0, deleted: [], keys: ["assets", "tiles", "pages-1", "something-else"], store: new Map([["rtd-sw-on", "1"], ["rtd-sw-off", "1"]]) };
  await withBrowserGlobals(() => {
    define("navigator", { serviceWorker: { controller: {}, getRegistrations: async () => [{ unregister: async () => { state.unregistered++; } }] } });
    define("caches", { keys: async () => state.keys, delete: async (n) => { state.deleted.push(n); return true; } });
    define("localStorage", { removeItem: (k) => state.store.delete(k) });
  }, async ({ retireOldWorker, offlineHelperState }) => {
    await retireOldWorker();
    assert.equal(state.unregistered, 1);
    assert.deepEqual(state.deleted, ["assets", "tiles", "pages-1"]);
    assert.equal(state.store.size, 0, "the old switch settings are cleared");
    assert.equal(offlineHelperState(), "none");
    await retireOldWorker(); // once only
    assert.equal(state.unregistered, 1);
  });
});

test("the page does nothing, and does not throw, when there is no helper or the browser refuses", async () => {
  const state = { deleted: [] };
  await withBrowserGlobals(() => {
    define("navigator", { serviceWorker: { getRegistrations: async () => [] } });
    define("caches", { keys: async () => ["unrelated"], delete: async (n) => { state.deleted.push(n); } });
  }, async ({ retireOldWorker }) => { await retireOldWorker(); assert.deepEqual(state.deleted, []); });
  await withBrowserGlobals(() => {
    define("navigator", { serviceWorker: { getRegistrations: async () => { throw new Error("refused"); } } });
    define("caches", { keys: async () => [] });
  }, async ({ retireOldWorker }) => { await retireOldWorker(); });
  await withBrowserGlobals(() => define("navigator", {}), async ({ retireOldWorker }) => { await retireOldWorker(); });
});

test("the page no longer registers a worker or offers the saved-copy switch", () => {
  for (const f of ["public/map.js", "public/offline.mjs", "public/early-map.js"]) assert.doesNotMatch(read(f), /serviceWorker\.register|\.register\(\s*["']\/sw\.js/, f);
  assert.doesNotMatch(read("public/index.html"), /opt-save-map|Keep a copy on this device|Opens faster/);
  assert.doesNotMatch(read("public/map.js"), /setOffline|startOffline|opt-save-map/);
  assert.match(read("public/map.js"), /retireOldWorkerWhenIdle\(\)/);
  assert.match(read("public/map.js"), /offline helper: \$\{offlineHelperState\(\)\}/);
});
