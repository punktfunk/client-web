import assert from "node:assert/strict";
import { test } from "node:test";
import { PadKeys, type PadSample, REPEAT_AFTER_MS, REPEAT_EVERY_MS } from "./pad.ts";

const A = 0;
const B = 1;
const SELECT = 8;
const UP = 12;
const DOWN = 13;
const RIGHT = 15;

const pad = (held: number[] = [], x = 0, y = 0): PadSample => ({
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: held.includes(i) })),
  axes: [x, y, 0, 0],
});

/** A controller read at times the test names. Presses read `+Key`, repeats `*Key`, releases `-Key`. */
function clocked() {
  const keys = new PadKeys();
  return {
    keys,
    at: (now: number, ...pads: PadSample[]) =>
      keys.step(now, pads).map((p) => `${p.down ? (p.repeat ? "*" : "+") : "-"}${p.key.replace("Arrow", "")}`),
  };
}

test("a press is one key down and one up", () => {
  const { at } = clocked();
  assert.deepEqual(at(0, pad([A])), ["+Enter"]);
  assert.deepEqual(at(5000, pad([A])), []);
  assert.deepEqual(at(5016, pad()), ["-Enter"]);
  assert.deepEqual(at(5032, pad([B])), ["+Escape"]);
});

test("a held direction repeats after a wait, then steadily", () => {
  const { at } = clocked();
  assert.deepEqual(at(0, pad([DOWN])), ["+Down"]);
  assert.deepEqual(at(REPEAT_AFTER_MS - 1, pad([DOWN])), []);
  assert.deepEqual(at(REPEAT_AFTER_MS, pad([DOWN])), ["*Down"]);
  assert.deepEqual(at(REPEAT_AFTER_MS + REPEAT_EVERY_MS - 1, pad([DOWN])), []);
  assert.deepEqual(at(REPEAT_AFTER_MS + REPEAT_EVERY_MS, pad([DOWN])), ["*Down"]);
  // A page that stalled does not send what it missed all at once.
  assert.deepEqual(at(9000, pad([DOWN])), ["*Down"]);
  assert.deepEqual(at(9016, pad([DOWN])), []);
  assert.deepEqual(at(9032, pad()), ["-Down"]);
});

test("a new direction waits again before it repeats", () => {
  const { at } = clocked();
  at(0, pad([DOWN]));
  assert.deepEqual(at(390, pad([RIGHT])), ["-Down", "+Right"]);
  assert.deepEqual(at(410, pad([RIGHT])), []);
  assert.deepEqual(at(790, pad([RIGHT])), ["*Right"]);
});

test("one direction at a time: a second one waits for the first to lift", () => {
  const { at } = clocked();
  assert.deepEqual(at(0, pad([DOWN])), ["+Down"]);
  assert.deepEqual(at(16, pad([UP, DOWN, RIGHT])), []);
  assert.deepEqual(at(32, pad([RIGHT])), ["-Down", "+Right"]);
});

test("the stick has a dead zone and keeps its direction until it comes back", () => {
  const { at } = clocked();
  assert.deepEqual(at(0, pad([], 0.45, -0.3)), []);
  assert.deepEqual(at(16, pad([], 0.6, 0.55)), ["+Right"]);
  // Past the diagonal, but still right.
  assert.deepEqual(at(32, pad([], 0.55, 0.7)), []);
  assert.deepEqual(at(48, pad([], 0.45, 0.7)), []);
  assert.deepEqual(at(64, pad([], 0.3, 0.7)), ["-Right", "+Down"]);
  assert.deepEqual(at(80, pad([], 0, 0.2)), ["-Down"]);
  assert.deepEqual(at(96, pad([], 0, -1)), ["+Up"]);
});

test("any pad steers, and one key held on two of them is one press", () => {
  const { at } = clocked();
  assert.deepEqual(at(0, pad(), pad([A])), ["+Enter"]);
  assert.deepEqual(at(16, pad([A]), pad([A])), []);
  assert.deepEqual(at(32, pad([A]), pad()), []);
  assert.deepEqual(at(48, pad(), pad()), ["-Enter"]);
});

test("a pad unplugged with a key down lets go of it", () => {
  const { at } = clocked();
  at(0, pad([DOWN]));
  assert.deepEqual(at(16), ["-Down"]);
});

test("what is held when the pads come back presses nothing until it is pressed again", () => {
  const { keys, at } = clocked();
  at(0, pad([DOWN]));
  keys.park();
  assert.deepEqual(at(1000, pad([A, DOWN])), []);
  assert.deepEqual(at(3000, pad([A, DOWN, B])), ["+Escape"]);
  assert.deepEqual(at(3016, pad([DOWN])), ["-Escape"]);
  assert.deepEqual(at(3032, pad([A, DOWN])), ["+Enter"]);
});

test("a button pressed with another held is a shortcut's, until it is let go of", () => {
  const { at } = clocked();
  assert.deepEqual(at(0, pad([SELECT])), []);
  assert.deepEqual(at(16, pad([SELECT, A])), []);
  assert.deepEqual(at(32, pad([A])), []);
  assert.deepEqual(at(48, pad()), []);
  assert.deepEqual(at(64, pad([A])), ["+Enter"]);
  // Down before the other one: still held, and still let go of.
  assert.deepEqual(at(80, pad([A, SELECT])), []);
  assert.deepEqual(at(96, pad([SELECT])), ["-Enter"]);
  // Another pad's buttons are no part of it.
  assert.deepEqual(at(112, pad([SELECT]), pad([B])), ["+Escape"]);
});
