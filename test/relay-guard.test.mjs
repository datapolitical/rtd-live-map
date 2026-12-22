import assert from "node:assert/strict";
import test from "node:test";
import { createRelay, tripStopsFrom } from "../public/relay.mjs";

class FakeSocket {
  constructor(url) { this.url = url; this.readyState = 0; this.handlers = {}; this.closed = false; FakeSocket.all.push(this); }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  send() {}
  close() { this.readyState = 3; this.closed = true; this.emit("close", {}); }
  open() { this.readyState = 1; this.emit("open", {}); }
  emit(type, event) { for (const fn of this.handlers[type] ?? []) fn(event); }
  push(message) { this.emit("message", { data: JSON.stringify(message) }); }
}
FakeSocket.all = [];
const settle = () => new Promise((resolve) => setImmediate(resolve));
const row = (id) => [id, "15", `trip-${id}`, null, -104.99, 39.74, 90, 1000, 1, "s", null, 4, "Union Station"];
const snapshot = (seq, list = [row("a")]) => ({ v: 2, kind: "snapshot", seq, at: 5000, vehicles: { at: 1000, list } });
const tick = (seq) => ({ v: 2, kind: "tick", seq, at: 6000 });

function quiet(fn) {
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args);
  return fn(errors).finally(() => { console.error = original; });
}

test("a callback that throws costs only that frame: later frames still arrive, and the failure is reported", async () => {
  await quiet(async (errors) => {
    FakeSocket.all = [];
    const seen = [];
    createRelay({
      url: "u", WebSocketImpl: FakeSocket,
      onState: (s) => { seen.push(s.seq); if (s.seq === 1) throw new Error("boom"); },
      onTrip() {}
    });
    const socket = FakeSocket.all[0];
    socket.open();
    socket.push(snapshot(1));
    await settle();
    socket.push(snapshot(2));
    await settle();
    assert.deepEqual(seen, [1, 2], "the frame after the failed one was not skipped");
    assert.equal(errors.length, 1);
  });
});

test("a throw in onAlive or onTrip does not stop the chain either", async () => {
  await quiet(async () => {
    FakeSocket.all = [];
    let alive = 0;
    const states = [];
    createRelay({ url: "u", WebSocketImpl: FakeSocket, onAlive: () => { alive += 1; if (alive === 1) throw new Error("x"); }, onState: (s) => states.push(s.seq), onTrip() { throw new Error("t"); } });
    const socket = FakeSocket.all[0];
    socket.open();
    socket.push(snapshot(1));
    socket.push({ type: "trip", tripId: "t", stops: [] });
    socket.push(snapshot(2));
    await settle();
    assert.deepEqual(states, [2]);
  });
});

test("a trip reply whose stops is not an array gives no stops instead of throwing", () => {
  assert.deepEqual(tripStopsFrom({ type: "trip", stops: "nope" }), []);
  assert.deepEqual(tripStopsFrom({ type: "trip", stops: { 0: 1 } }), []);
  assert.deepEqual(tripStopsFrom({ type: "trip", stops: [null, { stopSequence: 1 }] }).map((s) => s.stopSequence), [1]);
});

test("a message with another schema version is not 'alive' and stops the reconnecting", async () => {
  FakeSocket.all = [];
  let alive = 0;
  let incompatible = 0;
  const timers = [];
  createRelay({ url: "u", WebSocketImpl: FakeSocket, setTimer: (fn) => timers.push(fn), onAlive: () => { alive += 1; }, onIncompatible: () => { incompatible += 1; }, onState() {}, onTrip() {} });
  const socket = FakeSocket.all[0];
  socket.open();
  socket.push({ v: 3, kind: "snapshot", seq: 1, at: 1 });
  await settle();
  assert.equal(alive, 0, "an unsupported schema does not count as live");
  assert.equal(incompatible, 1);
  assert.equal(timers.length, 0, "no reconnect is scheduled: the same answer would come back");
  assert.equal(FakeSocket.all.length, 1);
});

test("junk, unknown kinds and malformed rows are not alive; valid state and ticks are", async () => {
  FakeSocket.all = [];
  let alive = 0;
  createRelay({ url: "u", WebSocketImpl: FakeSocket, onAlive: () => { alive += 1; }, onState() {}, onTrip() {}, onIncompatible() {} });
  const socket = FakeSocket.all[0];
  socket.open();
  socket.emit("message", { data: "not json" });
  socket.push({ v: 2, kind: "mystery", at: 1 });
  socket.push({ hello: true });
  await settle();
  assert.equal(alive, 0);
  socket.push(snapshot(1));
  socket.push(tick(1));
  await settle();
  assert.equal(alive, 2);
});

test("restart replaces a socket that never delivered, and the old socket's late events are ignored", async () => {
  FakeSocket.all = [];
  const states = [];
  const connection = [];
  const relay = createRelay({ url: "u", WebSocketImpl: FakeSocket, onState: (s) => states.push(s.seq), onTrip() {}, onConnection: (up) => connection.push(up) });
  const stuck = FakeSocket.all[0]; // still connecting
  relay.restart();
  assert.equal(FakeSocket.all.length, 2);
  assert.equal(stuck.closed, true);
  const fresh = FakeSocket.all[1];
  assert.deepEqual(connection, [false], "the page is told the connection is down while the new one opens");
  stuck.open(); // a late event from the replaced socket
  stuck.push(snapshot(9));
  stuck.emit("close", {});
  await settle();
  assert.deepEqual(connection, [false], "late open/close from the old socket are ignored");
  assert.deepEqual(states, []);
  fresh.open();
  fresh.push(snapshot(1));
  await settle();
  assert.deepEqual(connection, [false, true]);
  assert.deepEqual(states, [1]);
});

test("restart on an open socket works, and not after an unsupported schema", async () => {
  FakeSocket.all = [];
  const relay = createRelay({ url: "u", WebSocketImpl: FakeSocket, onState() {}, onTrip() {}, onIncompatible() {} });
  FakeSocket.all[0].open();
  relay.restart();
  assert.equal(FakeSocket.all.length, 2);
  FakeSocket.all[1].open();
  FakeSocket.all[1].push({ v: 9, kind: "snapshot", at: 1 });
  await settle();
  relay.restart();
  relay.reopen();
  assert.equal(FakeSocket.all.length, 2, "no new socket once the page needs a reload");
  assert.equal(relay.stopped, true);
});
