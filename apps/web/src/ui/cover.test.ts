import assert from "node:assert/strict";
import { test } from "node:test";
import type { PictureAsk } from "@punktfunk/stream";
import { bmp, coverRoom, fit, place } from "./cover.ts";

test("a cover is fitted by its longer side and never enlarged", () => {
  assert.deepEqual(fit(600, 900, [480, 720]), [480, 720]);
  assert.deepEqual(fit(1000, 1500, [480, 720]), [480, 720]);
  assert.deepEqual(fit(460, 215, [480, 720]), [460, 215]);
  assert.deepEqual(fit(300, 450, [480, 720]), [300, 450]);
});

test("a cover is no larger than the console keeps one, and 2:3 to the px", () => {
  for (let scale = 0.75; scale <= 2; scale += 0.05) {
    const [w, h] = coverRoom(scale);
    assert.ok(w <= 300 * scale && h <= 450 * scale && 300 * scale - w < 2.01, `${scale}: ${w}x${h}`);
    assert.deepEqual(fit(600, 900, [w, h]), [w, h]);
  }
  assert.deepEqual([coverRoom(1.35), coverRoom(1.6), coverRoom(3)], [[404, 606], [480, 720], [600, 900]]);
});

test("the bitmap is a 32-bit bottom-up BMP with the pixels swapped to BGR", () => {
  // Two rows of one pixel: red on top, blue below.
  const out = bmp(1, 2, new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 128]));
  const v = new DataView(out.buffer);
  assert.equal(String.fromCharCode(out[0]!, out[1]!), "BM");
  assert.equal(v.getUint32(2, true), out.length);
  assert.equal(out.length, 54 + 8);
  assert.equal(v.getUint32(10, true), 54);
  assert.equal(v.getInt32(18, true), 1);
  assert.equal(v.getInt32(22, true), 2);
  assert.equal(v.getUint16(28, true), 32);
  // Bottom-up: the first stored row is the bottom one, blue, as B G R x.
  assert.deepEqual([...out.subarray(54, 58)], [255, 0, 0, 255]);
  assert.deepEqual([...out.subarray(58, 62)], [0, 0, 255, 255]);
});

test("a logo's bitmap names the alpha channel and keeps it", () => {
  const out = bmp(1, 1, new Uint8ClampedArray([10, 20, 30, 40]), true);
  const v = new DataView(out.buffer);
  assert.deepEqual([out.length, v.getUint32(10, true), v.getUint32(14, true)], [122 + 4, 122, 108]);
  assert.equal(v.getUint32(30, true), 3);
  assert.deepEqual([54, 58, 62, 66].map((at) => v.getUint32(at, true)), [0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000]);
  assert.deepEqual([...out.subarray(122)], [30, 20, 10, 40]);
});

test("a picture is handed over at the px its place keeps of it", () => {
  // The kit's `room_size` and `opened_size` on a screen of 1920 by 1080, each with the other's shape.
  const page: PictureAsk["size"] = [1920, 810, 1920, 1080];
  const opened: PictureAsk["size"] = [578, 325, 770.37, 325];
  const of = (w: number, h: number, room: PictureAsk["size"], logo = false) => {
    const { scaled, kept } = place(w, h, room, logo);
    return [...scaled, ...kept];
  };
  assert.deepEqual(of(1920, 620, page), [1920, 620, 1469, 620], "never enlarged");
  assert.deepEqual(of(3840, 1240, page), [2508, 810, 1920, 810]);
  assert.deepEqual(of(1600, 1200, page), [1600, 1200, 1600, 900]);
  assert.deepEqual(of(1920, 620, opened), [1006, 325, 770, 325]);
  assert.deepEqual(of(640, 240, [513, 192, 513, 192], true), [512, 192, 512, 192]);
});
