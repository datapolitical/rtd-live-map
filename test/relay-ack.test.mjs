import assert from "node:assert/strict";
import test from "node:test";
import { createRelay } from "../public/relay.mjs";

// The relay's optional fleet acknowledgements (rtd-system-map DESIGN.md, "Live data"): the page confirms each state
// it applied with {"type":"ack","v":2,"seq":N}, and asks for a repair on the same socket with {"type":"sync","v":2,"seq":N}
// (N null: "send me a whole snapshot") when it missed an update or could not apply one. A repair that never arrives
// falls back to a new socket.

// A socket that records what is sent. Like a browser's, it throws when asked to send while it is not open.
class FakeSocket {
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.handlers = {}; this.closed = false; FakeSocket.all.push(this); }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  send(text) { if (this.readyState !== 1) throw new Error("InvalidStateError: the socket is not open"); this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; this.closed = true; this.emit("close", {}); }
  open() { this.readyState = 1; this.emit("open", {}); }
  emit(type, event) { for (const fn of this.handlers[type] ?? []) fn(event); }
  push(message) { this.emit("message", { data: JSON.stringify(message) }); }
}
FakeSocket.all = [];
const settle = () => new Promise((resolve) => setImmediate(resolve));
const row = (id) => [id, "15", `trip-${id}`, null, -104.99, 39.74, 90, 1000, 1, "s", null, 4, "Union Station"];
const snapshot = (seq, list = [row("a")]) => ({ v: 2, kind: "snapshot", seq, at: 5000, vehicles: { at: 1000, list } });
const update = (seq, vehiclesAt = 1010) => ({ v: 2, kind: "update", seq, at: 6000, vehiclesAt, changed: [], seen: [] });
const tick = (seq) => ({ v: 2, kind: "tick", seq, at: 6000 });
const ack = (seq) => ({ type: "ack", v: 2, seq });
const sync = (seq) => ({ type: "sync", v: 2, seq });
const NOW = 1_030_000; // 30 s after the vehicle time (1000 s) the snapshots above carry

async function quiet(fn) {
  const original = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = original; }
}

// One relay on one open socket, with everything the page is told recorded.
function start({ onState = () => {}, clock = { ms: NOW }, early = null, open = true } = {}) {
  FakeSocket.all = [];
  const seen = { drawn: [], alive: 0, faults: 0, connection: [], timers: [], holds: [], http: 0 };
  const relay = createRelay({
    now: () => clock.ms, url: "u", early, WebSocketImpl: FakeSocket,
    setTimer: (fn, ms) => seen.timers.push({ fn, ms, fired: false }),
    onState: (s) => { seen.drawn.push(s.seq); onState(s); },
    onAlive: () => { seen.alive += 1; }, onFault: () => { seen.faults += 1; }, onConnection: (up) => seen.connection.push(up),
    onHold: (held) => seen.holds.push(held), onHttpSnapshot: () => { seen.http += 1; }, onTrip() {}
  });
  const socket = early ? early.ws : FakeSocket.all[0];
  if (open && !early) socket.open();
  const fire = (ms) => { const t = seen.timers.find((x) => x.ms === ms && !x.fired); assert.ok(t, `no timer of ${ms} ms is waiting`); t.fired = true; t.fn(); };
  const waiting = () => seen.timers.filter((x) => x.ms === 5000 && !x.fired).length;
  return { relay, socket, seen, fire, waiting, clock };
}

test("ack: a snapshot and then an update, each confirmed with its own number on the same socket", async () => {
  const { socket, seen } = start();
  socket.push(snapshot(5));
  await settle();
  assert.deepEqual(socket.sent, [ack(5)]);
  socket.push(update(6));
  socket.push(update(7));
  await settle();
  assert.deepEqual(socket.sent, [ack(5), ack(6), ack(7)], "every applied change is confirmed, not only the first");
  assert.deepEqual(seen.drawn, [5, 6, 7]);
  assert.equal(JSON.stringify(socket.sent[0]), '{"type":"ack","v":2,"seq":5}', "the exact wire text the relay reads");
});

test("ack: only after the state was drawn, and not for a tick, a junk frame or a trip reply", async () => {
  const order = [];
  let current = null;
  const { socket } = start({ onState: (s) => order.push(`draw ${s.seq} (sent so far: ${current.sent.length})`) });
  current = socket;
  socket.push(tick(1));
  socket.push({ hello: true });
  socket.push({ type: "trip", tripId: "t", stops: [] });
  socket.emit("message", { data: "not json" });
  await settle();
  assert.deepEqual(socket.sent, [], "nothing to confirm yet");
  socket.push(snapshot(1));
  await settle();
  assert.deepEqual(order, ["draw 1 (sent so far: 0)"], "the draw came first");
  assert.deepEqual(socket.sent, [ack(1)]);
});

test("ack: a held first snapshot, and the updates that keep it held, are confirmed; the drawing update too", async () => {
  const { relay, socket, seen } = start();
  socket.push({ ...snapshot(7), vehicles: { at: 100, list: [row("a")] } }); // 930 s old: kept, not drawn
  await settle();
  assert.equal(relay.held, true);
  assert.deepEqual(seen.drawn, []);
  assert.deepEqual(socket.sent, [ack(7)], "the relay holds changes until the last one is confirmed, held or not");
  socket.push(update(8, 110)); // still old
  await settle();
  assert.equal(relay.held, true);
  assert.deepEqual(socket.sent, [ack(7), ack(8)]);
  socket.push(update(9, 1020)); // current: drawn
  await settle();
  assert.equal(relay.held, false);
  assert.deepEqual(seen.drawn, [9]);
  assert.deepEqual(socket.sent, [ack(7), ack(8), ack(9)]);
});

test("ack: frames that arrived before the module loaded are confirmed on that socket once the page takes it over", async () => {
  FakeSocket.all = [];
  const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [JSON.stringify(snapshot(1)), JSON.stringify(update(2))], sink: null };
  early.ws.readyState = 1;
  const { socket, seen } = start({ early });
  await settle();
  assert.deepEqual(seen.drawn, [1, 2]);
  assert.deepEqual(socket.sent, [ack(1), ack(2)]);
  early.sink(JSON.stringify(update(3)));
  await settle();
  assert.deepEqual(socket.sent, [ack(1), ack(2), ack(3)]);
});

test("ack: the HTTP snapshot is not confirmed, nor is an update laid on it; the socket's own snapshot is", async () => {
  FakeSocket.all = [];
  const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: null, snapSink: null };
  const { socket, seen } = start({ early });
  socket.readyState = 1;
  early.snapSink(JSON.stringify({ ...snapshot(5), vehicles: { at: NOW / 1000 - 2, list: [row("a")] } }));
  await settle();
  assert.equal(seen.http, 1, "the HTTP snapshot was drawn");
  assert.deepEqual(socket.sent, [], "nothing was applied on this socket, so nothing is confirmed");
  early.sink(JSON.stringify(update(6, NOW / 1000 - 1)));
  await settle();
  assert.deepEqual(seen.drawn, [5, 6], "an update that fits is applied as before");
  assert.deepEqual(socket.sent, [], "it rests on a baseline the socket never delivered");
  early.sink(JSON.stringify({ ...snapshot(7), vehicles: { at: NOW / 1000, list: [row("a")] } }));
  await settle();
  assert.deepEqual(socket.sent, [ack(7)]);
});

test("ack: a late frame from a replaced socket is not confirmed, on either socket", async () => {
  const { relay, socket: old, seen } = start();
  old.push(snapshot(1)); // queued behind its own decoding...
  relay.restart(); // ...and the socket is replaced before it is handled
  const fresh = FakeSocket.all.at(-1);
  fresh.open();
  await settle();
  assert.deepEqual(old.sent, [], "a stale generation never acks");
  assert.deepEqual(fresh.sent, []);
  assert.deepEqual(seen.drawn, []);
  old.push(snapshot(2));
  await settle();
  assert.deepEqual([old.sent, fresh.sent, seen.drawn], [[], [], []]);
  fresh.push(snapshot(3));
  await settle();
  assert.deepEqual(fresh.sent, [ack(3)]);
});

test("ack: a state whose drawing threw is not confirmed", async () => {
  await quiet(async () => {
    const { socket, seen } = start({ onState: (s) => { if (s.seq === 2) throw new Error("boom"); } });
    socket.push(snapshot(1));
    socket.push(update(2));
    await settle();
    assert.deepEqual(seen.drawn, [1, 2]);
    assert.ok(!socket.sent.some((m) => m.type === "ack" && m.seq === 2), "revision 2 was never drawn");
    assert.deepEqual(socket.sent[0], ack(1));
    const first = start({ onState: () => { throw new Error("boom"); } });
    first.socket.push(snapshot(1));
    await settle();
    assert.deepEqual(first.socket.sent, [], "a first snapshot that cannot be drawn is not confirmed either");
  });
});

test("gap: the page keeps its vehicles, asks for a repair on the same socket, and does not reconnect", async () => {
  const { relay, socket, seen, waiting } = start();
  socket.push(snapshot(1));
  await settle();
  const aliveBefore = seen.alive;
  socket.push(update(9)); // revisions 2 to 8 never arrived
  await settle();
  assert.deepEqual(socket.sent, [ack(1), sync(1)], "the number is the last fully applied revision");
  assert.equal(JSON.stringify(socket.sent[1]), '{"type":"sync","v":2,"seq":1}');
  assert.equal(seen.faults, 0);
  assert.equal(socket.closed, false);
  assert.equal(FakeSocket.all.length, 1);
  assert.deepEqual(seen.connection, [true], "the page is not told the connection dropped");
  assert.equal(relay.state.seq, 1, "the vehicles stay on screen and the state is what is on screen");
  assert.equal(relay.state.vehicles.list.length, 1);
  assert.equal(seen.alive, aliveBefore, "a message that could not be applied does not make old positions look fresh");
  assert.equal(waiting(), 1);
  assert.equal(seen.timers.find((t) => t.ms === 5000).ms, 5000, "a repair that does not come is given about 5 seconds");
});

test("gap: while the repair is awaited, further updates that do not fit are ignored and no second sync goes out", async () => {
  const { socket, seen } = start();
  socket.push(snapshot(1));
  for (let seq = 9; seq < 16; seq++) socket.push(update(seq));
  socket.push({ v: 2, kind: "update", seq: 20, at: 6000, vehiclesAt: 1, changed: "nope" }); // a malformed update waits too
  await settle();
  assert.deepEqual(socket.sent.filter((m) => m.type === "sync"), [sync(1)], "one sync for the whole burst (the relay ignores a second within 2 s)");
  assert.deepEqual(seen.drawn, [1]);
  assert.equal(seen.faults, 0);
  assert.equal(socket.closed, false);
});

test("gap: the repair arrives as a snapshot on the same socket, is drawn and confirmed, and later updates apply", async () => {
  const { relay, socket, seen, fire } = start();
  socket.push(snapshot(1));
  socket.push(update(9));
  await settle();
  const aliveBefore = seen.alive;
  socket.push(snapshot(10, [row("a"), row("b")]));
  await settle();
  assert.deepEqual(seen.drawn, [1, 10]);
  assert.equal(relay.state.vehicles.list.length, 2);
  assert.deepEqual(socket.sent.at(-1), ack(10), "the replacement is confirmed");
  assert.equal(seen.alive, aliveBefore + 1, "a repaired state is a live one");
  socket.push(update(11));
  await settle();
  assert.deepEqual(seen.drawn, [1, 10, 11], "updates apply to the repaired state");
  assert.deepEqual(socket.sent.at(-1), ack(11));
  fire(5000); // the fallback timer, long since answered
  await settle();
  assert.equal(seen.faults, 0);
  assert.equal(FakeSocket.all.length, 1, "an answered repair never reconnects");
  assert.equal(socket.closed, false);
});

test("gap: a repair that the relay answers with a tick (the numbers matched) ends the wait", async () => {
  const { socket, seen, fire } = start();
  socket.push(snapshot(1));
  socket.push(update(9));
  await settle();
  const aliveBefore = seen.alive;
  socket.push(tick(1));
  await settle();
  assert.equal(seen.alive, aliveBefore + 1, "the relay confirmed what the page holds: that is a live relay");
  assert.deepEqual(socket.sent, [ack(1), sync(1)], "a tick needs no answer");
  fire(5000);
  await settle();
  assert.equal(FakeSocket.all.length, 1);
  assert.equal(seen.faults, 0);
  socket.push(update(2));
  await settle();
  assert.deepEqual(seen.drawn, [1, 2]);
});

test("gap: before this socket has delivered a snapshot there is nothing to repair, so it still reconnects at once", async () => {
  FakeSocket.all = [];
  const early = { ws: new FakeSocket("wss://x/live/stream"), buf: [], sink: null, snap: null, snapSink: null };
  const { socket, seen } = start({ early });
  socket.readyState = 1;
  early.snapSink(JSON.stringify({ ...snapshot(5), vehicles: { at: NOW / 1000 - 2, list: [row("a")] } }));
  await settle();
  early.sink(JSON.stringify(update(9))); // a gap over the HTTP baseline
  await settle();
  assert.deepEqual(socket.sent, [], "no sync: the relay has no baseline for this socket");
  assert.equal(seen.faults, 1);
  assert.equal(seen.timers.at(-1).ms, 1000);
});

test("tick: a tick with the page's own number is a live relay; one with another number means a missed update", async () => {
  const { relay, socket, seen } = start();
  socket.push(snapshot(4));
  socket.push(tick(4));
  await settle();
  assert.equal(seen.alive, 2);
  assert.deepEqual(socket.sent, [ack(4)], "a matching tick asks for nothing and is not confirmed");
  socket.push({ v: 2, kind: "tick", at: 6000 }); // no number: as before
  await settle();
  assert.equal(seen.alive, 3);
  assert.deepEqual(socket.sent, [ack(4)]);
  socket.push(tick(6)); // 5 and 6 were never seen
  await settle();
  assert.deepEqual(socket.sent, [ack(4), sync(4)]);
  assert.equal(seen.alive, 3, "the tick that revealed a mismatch does not refresh the age of the old positions");
  assert.equal(relay.state.seq, 4, "the vehicles stay");
  socket.push(tick(6));
  socket.push(tick(6));
  await settle();
  assert.deepEqual(socket.sent.filter((m) => m.type === "sync"), [sync(4)], "one sync, however many ticks follow");
  assert.equal(seen.alive, 3);
  socket.push(snapshot(6));
  await settle();
  assert.deepEqual(socket.sent.at(-1), ack(6));
  assert.equal(seen.alive, 4);
  assert.equal(seen.faults, 0);
});

test("tick: a tick before any snapshot is only a live relay, as before", async () => {
  const { socket, seen } = start();
  socket.push(tick(3));
  await settle();
  assert.equal(seen.alive, 1);
  assert.deepEqual(socket.sent, []);
  assert.equal(seen.faults, 0);
});

test("failure: an update that cannot be drawn asks for a whole snapshot, drops the state, and recovers on the same socket", async () => {
  await quiet(async () => {
    const { relay, socket, seen } = start({ onState: (s) => { if (s.seq === 2) throw new Error("boom"); } });
    socket.push(snapshot(1));
    await settle();
    const aliveBefore = seen.alive;
    socket.push(update(2));
    await settle();
    assert.deepEqual(socket.sent, [ack(1), sync(null)], "no number: the relay sends a snapshot whatever it thinks the page holds");
    assert.equal(JSON.stringify(socket.sent[1]), '{"type":"sync","v":2,"seq":null}');
    assert.equal(relay.state, null, "the half-applied state must not be the base of the next update");
    assert.equal(seen.faults, 1, "the bar must not say the data is fresh");
    assert.equal(seen.alive, aliveBefore, "a frame that failed is not alive");
    assert.equal(socket.closed, false);
    assert.deepEqual(seen.connection, [true]);
    socket.push(update(3)); // would have fitted the half-applied state
    socket.push(update(4));
    await settle();
    assert.deepEqual(seen.drawn, [1, 2], "nothing is applied while the repair is awaited");
    assert.deepEqual(socket.sent.filter((m) => m.type === "sync"), [sync(null)], "and nothing more is asked");
    socket.push(snapshot(5));
    await settle();
    assert.deepEqual(seen.drawn, [1, 2, 5]);
    assert.deepEqual(socket.sent.at(-1), ack(5));
    assert.equal(seen.alive, aliveBefore + 1);
    assert.equal(relay.state.seq, 5);
    socket.push(update(6));
    await settle();
    assert.deepEqual(seen.drawn, [1, 2, 5, 6]);
    assert.equal(FakeSocket.all.length, 1);
  });
});

test("failure: a message of the supported schema with a bad shape asks for a whole snapshot too", async () => {
  await quiet(async () => {
    const { relay, socket, seen } = start();
    socket.push(snapshot(1));
    socket.push({ v: 2, kind: "update", seq: 2, at: 6000, vehiclesAt: 1, changed: "nope" });
    await settle();
    assert.deepEqual(socket.sent, [ack(1), sync(null)]);
    assert.equal(relay.state, null);
    assert.equal(seen.faults, 1);
    assert.equal(socket.closed, false);
    socket.push({ v: 2, kind: "update", seq: 3, at: "x" }); // malformed again while waiting: nothing more
    await settle();
    assert.deepEqual(socket.sent.filter((m) => m.type === "sync").length, 1);
    socket.push(snapshot(4));
    await settle();
    assert.deepEqual(seen.drawn, [1, 4]);
  });
});

test("failure: a repair that cannot be drawn reconnects at once instead of asking again", async () => {
  await quiet(async () => {
    const { socket, seen, fire } = start({ onState: (s) => { if (s.seq >= 2) throw new Error("boom"); } });
    socket.push(snapshot(1));
    socket.push(update(2));
    await settle();
    assert.deepEqual(socket.sent.filter((m) => m.type === "sync"), [sync(null)]);
    socket.push(snapshot(3)); // the repair, and it fails too
    await settle();
    assert.equal(socket.closed, true, "the existing path: a new socket, with back-off");
    assert.deepEqual(socket.sent.filter((m) => m.type === "sync"), [sync(null)], "no second sync");
    assert.equal(seen.timers.at(-1).ms, 1000);
    assert.deepEqual(seen.connection, [true, false]);
    fire(5000); // the old fallback timer must not fire a second reconnect
    await settle();
    assert.equal(seen.timers.filter((t) => t.ms >= 1000 && t.ms !== 5000).length, 1);
  });
});

test("fallback: a repair that is not answered in time takes the old path, a new socket with back-off", async () => {
  const { socket, seen, fire } = start();
  socket.push(snapshot(1));
  socket.push(update(9));
  await settle();
  assert.equal(socket.closed, false);
  fire(5000);
  assert.equal(socket.closed, true);
  assert.equal(seen.faults, 1);
  assert.deepEqual(seen.connection, [true, false]);
  const reconnect = seen.timers.at(-1);
  assert.equal(reconnect.ms, 1000);
  reconnect.fn();
  assert.equal(FakeSocket.all.length, 2);
  const fresh = FakeSocket.all[1];
  fresh.open();
  fresh.push(snapshot(30));
  await settle();
  assert.deepEqual(fresh.sent, [ack(30)], "the new socket starts as any new one does");
  assert.equal(seen.drawn.at(-1), 30);
});

test("fallback: a timer left over from a replaced socket, or from close(), does nothing", async () => {
  const a = start();
  a.socket.push(snapshot(1));
  a.socket.push(update(9));
  await settle();
  a.relay.restart(); // the watchdog, or the page coming back
  const sockets = FakeSocket.all.length;
  const timersBefore = a.seen.timers.length;
  a.fire(5000);
  await settle();
  assert.equal(FakeSocket.all.length, sockets, "no extra socket");
  assert.equal(a.seen.timers.length, timersBefore, "no extra reconnect scheduled");
  assert.equal(a.seen.faults, 0);
  const b = start();
  b.socket.push(snapshot(1));
  b.socket.push(update(9));
  await settle();
  b.relay.close();
  const before = b.seen.timers.length;
  b.fire(5000);
  assert.equal(b.seen.timers.length, before, "a page that closed the connection is not reconnected by an old timer");
});

test("loop guard: a second repair needed straight after a repair reconnects instead of asking again", async () => {
  const { socket, seen } = start();
  socket.push(snapshot(1));
  socket.push(update(9));
  await settle();
  socket.push(snapshot(10)); // repaired
  socket.push(update(20)); // and at once another gap, before anything normal was applied
  await settle();
  assert.equal(socket.sent.filter((m) => m.type === "sync").length, 1, "never an endless run of syncs");
  assert.equal(socket.closed, true);
  assert.equal(seen.faults, 1);
  assert.equal(seen.timers.at(-1).ms, 1000);
});

test("loop guard: once an ordinary update has been applied after a repair, a later gap may ask again", async () => {
  const { socket, seen } = start();
  socket.push(snapshot(1));
  socket.push(update(9));
  await settle();
  socket.push(snapshot(10));
  socket.push(update(11));
  await settle();
  socket.push(update(20));
  await settle();
  assert.deepEqual(socket.sent.filter((m) => m.type === "sync"), [sync(1), sync(11)]);
  assert.equal(socket.closed, false);
  assert.equal(seen.faults, 0);
});

test("old relay: one that ignores ack and sync keeps working, and a gap costs the old reconnect after the wait", async () => {
  const { relay, socket, seen, fire } = start(); // this fake relay never answers anything it is sent
  for (let seq = 1; seq <= 5; seq++) socket.push(seq === 1 ? snapshot(1) : update(seq));
  socket.push(tick(5));
  await settle();
  assert.deepEqual(seen.drawn, [1, 2, 3, 4, 5]);
  assert.equal(seen.alive, 6);
  assert.equal(seen.faults, 0);
  assert.equal(seen.timers.length, 0, "no timers while everything fits");
  assert.equal(relay.state.seq, 5);
  socket.push(update(8));
  await settle();
  assert.equal(socket.closed, false);
  fire(5000);
  assert.equal(socket.closed, true);
  assert.equal(seen.faults, 1);
  assert.equal(seen.timers.at(-1).ms, 1000);
});

test("sending: a socket that is not open is never written to, and nothing throws", async () => {
  const a = start();
  a.socket.push(snapshot(1));
  a.socket.readyState = 2; // closing: the frame already in hand is still handled
  await settle();
  assert.deepEqual(a.socket.sent, []);
  assert.deepEqual(a.seen.drawn, [1]);
  assert.equal(a.seen.alive, 1);
  // a gap on a socket that is closing cannot be repaired there: the old path
  const b = start();
  b.socket.push(snapshot(1));
  await settle();
  b.socket.readyState = 2;
  b.socket.push(update(9));
  await settle();
  assert.deepEqual(b.socket.sent, [ack(1)]);
  assert.equal(b.seen.faults, 1);
  assert.equal(b.seen.timers.at(-1).ms, 1000);
  // a trip request on a closed socket
  const c = start();
  c.socket.readyState = 3;
  assert.doesNotThrow(() => c.relay.requestTrip("t1"));
  // a socket whose send throws even while it says it is open
  const d = start();
  d.socket.send = () => { throw new Error("gone"); };
  d.socket.push(snapshot(1));
  d.socket.push(update(9));
  await settle();
  assert.equal(d.seen.drawn.length, 1);
  assert.equal(d.seen.faults, 1, "a sync that cannot be sent falls back at once");
});

test("trips: a trip request still goes out as before, between acks", async () => {
  const { relay, socket } = start();
  socket.push(snapshot(1));
  await settle();
  relay.requestTrip("t1");
  socket.push(update(2));
  await settle();
  assert.deepEqual(socket.sent, [ack(1), { type: "trip", tripId: "t1" }, ack(2)]);
});

test("honest freshness: an ack, a sync or a mismatching tick never calls onAlive, so a stale picture is never called fresh", async () => {
  const { socket, seen } = start();
  socket.push(snapshot(1));
  await settle();
  assert.equal(seen.alive, 1);
  socket.push(tick(3)); // mismatch: sync goes out
  socket.push(update(9));
  socket.push(tick(3));
  await settle();
  assert.equal(seen.alive, 1, "three messages and a sync later the picture is as old as it was");
  assert.deepEqual(socket.sent, [ack(1), sync(1)]);
});
