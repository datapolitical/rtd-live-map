import assert from "node:assert/strict";
import test from "node:test";
import { createArrivalFeed } from "../public/arrival-feed.mjs";

// Closes the way a browser does: the close event comes later, when a new socket may already be open.
class FakeSocket {
  constructor() { this.readyState = 0; this.sent = []; this.on = {}; FakeSocket.all.push(this); }
  addEventListener(type, fn) { (this.on[type] ??= []).push(fn); }
  emit(type, event = {}) { return Promise.all((this.on[type] ?? []).map((fn) => fn(event))); }
  send(text) { this.sent.push(JSON.parse(text)); }
  open() { this.readyState = 1; return this.emit("open"); }
  close() { this.readyState = 2; }
  closed() { this.readyState = 3; return this.emit("close"); }
}
FakeSocket.all = [];
const start = () => {
  FakeSocket.all = [];
  const got = [];
  const feed = createArrivalFeed({ url: "wss://x", parse: async (data) => data, onMessage: (m) => got.push(m), WebSocketImpl: FakeSocket });
  return { feed, got };
};
const answer = (id) => ({ data: { kind: "stops", stops: { [id]: {} } } });

test("watches stops on one socket, and sends a change on it", async () => {
  const { feed, got } = start();
  feed.watch(["1"]);
  const [socket] = FakeSocket.all;
  await socket.open();
  feed.watch(["1"]);
  feed.watch(["2"]);
  assert.deepEqual(socket.sent.map((m) => m.watch), [["1"], ["2"]]);
  await socket.emit("message", answer("2"));
  assert.equal(got.length, 1);
  assert.ok(got[0].receivedAt > 0);
  feed.stop();
});

test("stopped and started again: the old socket's late close and answers are nothing to the new one", async () => {
  const { feed, got } = start();
  feed.watch(["1"]);
  const [old] = FakeSocket.all;
  await old.open();
  feed.stop();
  feed.watch(["2"]);
  assert.equal(FakeSocket.all.length, 2);
  const fresh = FakeSocket.all[1];
  await old.emit("message", answer("1"));
  assert.equal(got.length, 0, "an answer for the stop shown before");
  await old.closed();
  await fresh.open();
  feed.watch(["3"]);
  assert.equal(FakeSocket.all.length, 2, "no third socket");
  assert.deepEqual(fresh.sent.map((m) => m.watch), [["2"], ["3"]]);
  await fresh.emit("message", answer("3"));
  assert.equal(got.length, 1);
  feed.stop();
});
