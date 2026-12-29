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

test("a state that fails to draw is not alive: the state is dropped and the socket reconnects (with back-off) and recovers", async () => {
  await quiet(async (errors) => {
    FakeSocket.all = [];
    const timers = [];
    const seen = [];
    let alive = 0;
    let faults = 0;
    const connection = [];
    createRelay({
      url: "u", WebSocketImpl: FakeSocket, setTimer: (fn, ms) => timers.push([fn, ms]),
      onState: (s) => { seen.push(s.seq); if (s.seq === 1) throw new Error("boom"); },
      onAlive: () => { alive += 1; }, onFault: () => { faults += 1; }, onConnection: (up) => connection.push(up), onTrip() {}
    });
    let socket = FakeSocket.all[0];
    socket.open();
    socket.push(snapshot(1));
    await settle();
    assert.equal(alive, 0, "a frame that failed to draw never counts as live");
    assert.equal(faults, 1);
    assert.equal(socket.closed, true, "the socket is closed so the normal reconnect fetches a fresh snapshot");
    assert.deepEqual(connection, [true, false]);
    assert.equal(errors.length, 1);
    assert.equal(timers[0][1], 1000);
    // the same failure again and again backs off instead of looping every second
    for (const wait of [2000, 4000]) {
      timers.shift()[0]();
      socket = FakeSocket.all.at(-1);
      socket.open();
      socket.push(snapshot(1));
      await settle();
      assert.equal(timers[0][1], wait);
    }
    // a good state resets the back-off and is alive
    timers.shift()[0]();
    socket = FakeSocket.all.at(-1);
    socket.open();
    socket.push(snapshot(2));
    await settle();
    assert.equal(alive, 1);
    assert.deepEqual(seen.at(-1), 2);
    socket.close();
    assert.equal(timers[0][1], 1000, "back-off starts over after a state was drawn");
  });
});

test("a state message of the supported schema with a bad shape takes the same path; only another version stops for good", async () => {
  await quiet(async () => {
    FakeSocket.all = [];
    const timers = [];
    let faults = 0;
    let incompatible = 0;
    let alive = 0;
    const relay = createRelay({ url: "u", WebSocketImpl: FakeSocket, setTimer: (fn, ms) => timers.push([fn, ms]), onFault: () => { faults += 1; }, onIncompatible: () => { incompatible += 1; }, onAlive: () => { alive += 1; }, onState() {}, onTrip() {} });
    const socket = FakeSocket.all[0];
    socket.open();
    socket.push({ v: 2, kind: "snapshot", seq: 1, at: 5000, vehicles: { at: 1, list: "nope" } });
    await settle();
    assert.equal(faults, 1);
    assert.equal(incompatible, 0);
    assert.equal(alive, 0);
    assert.equal(relay.stopped, false);
    assert.equal(timers.length, 1, "a reconnect is scheduled");
    timers.shift()[0]();
    FakeSocket.all.at(-1).open();
    FakeSocket.all.at(-1).push(snapshot(1));
    await settle();
    assert.equal(alive, 1, "it recovers on the next socket");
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
    assert.deepEqual(states, [1, 2]);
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

// The live relay never answers a close frame that has no status code (what a page's socket.close() sends): the browser's
// "close" event only comes after the browser's own closing timeout (about 20 s in Node, measured on 2026-12-29). A page that
// waits for that event before it reconnects sits on its old picture meanwhile. The relay also hands a page that connects
// after a quiet spell its stored state first, and can send the first poll's update before it (seen live: update seq 13762,
// then snapshot seq 13761). The update has nothing to apply to, so the page must drop that socket for good: the snapshot
// that follows it on the same socket is the old state and must not be drawn.
class UnansweredCloseSocket extends FakeSocket {
  close() { this.readyState = 2; this.closed = true; } // closing: the relay never completes the handshake, no "close" event
}

test("an update that arrives before any snapshot drops that socket at once: its late snapshot is not drawn and the reconnect does not wait for a close event", async () => {
  await quiet(async () => {
    UnansweredCloseSocket.all = [];
    const timers = [];
    const drawn = [];
    const connection = [];
    let faults = 0;
    createRelay({
      url: "u", WebSocketImpl: UnansweredCloseSocket, setTimer: (fn, ms) => timers.push([fn, ms]),
      onState: (s) => drawn.push(s.seq), onFault: () => { faults += 1; }, onConnection: (up) => connection.push(up), onTrip() {}
    });
    const first = UnansweredCloseSocket.all[0];
    first.open();
    first.push({ v: 2, kind: "update", seq: 13762, at: 6000, vehiclesAt: 2000, changed: [row("a")] });
    first.push(snapshot(13761)); // the stored state, sent after the update that follows it
    await settle();
    assert.equal(faults, 1);
    assert.deepEqual(drawn, [], "the old snapshot that trails the update is never drawn");
    assert.deepEqual(connection, [true, false], "the page is told at once that it is reconnecting");
    assert.equal(timers.length, 1, "the reconnect is scheduled without waiting for the socket's close event");
    assert.equal(timers[0][1], 1000);
    timers.shift()[0]();
    assert.equal(UnansweredCloseSocket.all.length, 2);
    first.emit("close", {}); // the old socket's close event, whenever the browser finally sends it, changes nothing
    assert.equal(timers.length, 0, "no second reconnect from the old socket's late close event");
    const fresh = UnansweredCloseSocket.all[1];
    fresh.open();
    fresh.push(snapshot(13762));
    await settle();
    assert.deepEqual(drawn, [13762]);
  });
});
