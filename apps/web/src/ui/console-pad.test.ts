import assert from "node:assert/strict";
import { test } from "node:test";
import { padSample } from "./console-pad.ts";

/** A standard-mapping pad with these buttons at these values. */
function pad(index: number, values: Record<number, number> = {}, axes = [0, 0, 0, 0]): Gamepad {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ value: values[i] ?? 0, pressed: (values[i] ?? 0) > 0.1, touched: false }));
  return { id: `pad ${index}`, index, mapping: "standard", buttons, axes } as unknown as Gamepad;
}

test("each button lands on the bit pf_console_pad reads it from", () => {
  const bits = Object.entries({ 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 12: 6, 13: 7, 14: 8, 15: 9, 8: 10 });
  for (const [button, bit] of bits) assert.equal(padSample([pad(0, { [button]: 1 })]).buttons, 1 << bit);
  // ☰ opens the split screen map, which the page has no use for.
  assert.equal(padSample([pad(0, { 9: 1 })]).buttons, 0);
});

test("a trigger is travel, not a button, and drives once past half way", () => {
  const resting = padSample([pad(0, { 6: 0.2 })]);
  assert.deepEqual([resting.buttons, resting.lt, resting.pressed, resting.acted], [0, 6553, null, null]);
  const pulled = padSample([pad(0, { 7: 1 })]);
  assert.deepEqual([pulled.buttons, pulled.lt, pulled.rt, pulled.pressed, pulled.acted], [0, 0, 32767, "pad 0", 0]);
});

test("pads merge, and a pad with no standard mapping is not read", () => {
  const odd = { ...pad(2, { 0: 1, 6: 1 }), mapping: "" } as Gamepad;
  const s = padSample([null, pad(0, { 0: 1, 6: 0.4 }), pad(1, { 6: 0.8 }, [0, 1, 0, 0]), odd]);
  assert.deepEqual([s.buttons, s.lt, s.lx, s.ly], [1, 26214, 0, 32767]);
  assert.deepEqual([s.ids, s.pressed, s.acted], [["pad 0", "pad 1"], "pad 1", 1]);
});
