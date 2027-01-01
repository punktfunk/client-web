// A cover as the console takes it cheapest.
//
// The console decodes the covers it is handed in wasm, on the render thread: on a Samsung set
// that was 100 to 300 ms a cover, three covers a frame, for as long as a library took to fill.
// So the browser decodes and scales each picture instead — `createImageBitmap`, which decodes off
// the main thread — and hands the console an uncompressed bitmap at the size it draws. The
// console's decode is then a copy. Chromium scales on the main thread whichever way it is asked,
// in native code. All of it stays there, by measurement: moved into a Web Worker, the same page
// died during every library fill on a Samsung set, and nothing in the page's own heap said why.

import type { PictureAsk } from "@punktfunk/stream";

/** The longest sides a cover is handed over at, for a console that draws at `scale`: the size it
 *  keeps one at (`ART_CACHE_W` by `ART_CACHE_H` in the kit's `art.rs`), in whole px of its 2:3. A
 *  px more, and it scales the cover once more. No more than a store's 600 by 900, which the browser
 *  would enlarge. */
export function coverRoom(scale: number): [number, number] {
  const n = Math.floor(150 * Math.min(scale, 2));
  return [2 * n, 3 * n];
}

/** The quality of the copy the console keeps of a cover, as the native clients cache one. */
const KEPT_QUALITY = 0.85;

/** The BMP's header: file header and a 40-byte info header, or the 108-byte one that names an
 *  alpha channel. */
const HEAD = 54;
const HEAD_ALPHA = 122;

/** `rgba` as a plain bottom-up 32-bit BMP, the form every Skia reads with its standard codec.
 *  The fourth byte is unused there, so a cover's alpha is dropped: covers are opaque. With
 *  `alpha` the header names that byte as the alpha channel, and it is kept. */
export function bmp(width: number, height: number, rgba: Uint8ClampedArray, alpha = false): Uint8Array {
  const head = alpha ? HEAD_ALPHA : HEAD;
  const row = width * 4;
  const out = new Uint8Array(head + row * height);
  const v = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  v.setUint32(2, out.length, true);
  v.setUint32(10, head, true);
  v.setUint32(14, head - 14, true);
  v.setInt32(18, width, true);
  v.setInt32(22, height, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, 32, true);
  v.setUint32(34, row * height, true);
  if (alpha) {
    // BI_BITFIELDS, and where red, green, blue and alpha lie in each pixel.
    v.setUint32(30, 3, true);
    [0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000].forEach((mask, i) => v.setUint32(54 + i * 4, mask, true));
  }
  for (let y = 0; y < height; y++) {
    const src = y * row;
    const dst = head + (height - 1 - y) * row;
    for (let x = 0; x < row; x += 4) {
      out[dst + x] = rgba[src + x + 2]!;
      out[dst + x + 1] = rgba[src + x + 1]!;
      out[dst + x + 2] = rgba[src + x]!;
      out[dst + x + 3] = alpha ? rgba[src + x + 3]! : 255;
    }
  }
  return out;
}

/** The size `w`×`h` is handed over at: within `room`, never larger. */
export function fit(w: number, h: number, room: readonly [number, number]): [number, number] {
  const s = Math.min(1, room[0] / Math.max(w, 1), room[1] / Math.max(h, 1));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

/** One canvas for every cover: a canvas and its buffers a cover is garbage a 2 GB set collects
 *  too late. */
let scratch: OffscreenCanvasRenderingContext2D | null = null;

/** A cover as the console takes it: what it draws, and the small copy it keeps to draw it again. */
export interface Cover {
  bitmap: Uint8Array;
  kept: Uint8Array;
}

/**
 * `blob` decoded and sized by the browser for a console that draws at `scale`, as a BMP and a JPEG
 * of it. Where the browser cannot, both are the encoded bytes, and the console decodes them.
 *
 * Asked for at its width, so a full-size cover never reaches the page. Only the rare picture taller
 * than 2:3 takes a second, smaller pass.
 */
export async function cover(blob: Blob, scale = 1.6): Promise<Cover> {
  try {
    const room = coverRoom(scale);
    let bitmap = await createImageBitmap(blob, { resizeWidth: room[0], resizeQuality: "high" });
    if (bitmap.height > room[1]) {
      const [w, h] = fit(bitmap.width, bitmap.height, room);
      const smaller = await createImageBitmap(bitmap, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
      bitmap.close();
      bitmap = smaller;
    }
    const { width: w, height: h } = bitmap;
    scratch ??= new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
    if (!scratch) throw new Error("no 2D canvas");
    // The JPEG is of the whole canvas. A new size also empties it, as the clear does.
    if (scratch.canvas.width !== w) scratch.canvas.width = w;
    if (scratch.canvas.height !== h) scratch.canvas.height = h;
    // The scratch still holds the last cover, which a transparent one would show through.
    scratch.clearRect(0, 0, w, h);
    scratch.drawImage(bitmap, 0, 0);
    bitmap.close();
    const bitmapBytes = bmp(w, h, scratch.getImageData(0, 0, w, h).data);
    // It copies the canvas before it returns, so the next cover can draw meanwhile.
    const jpeg = await scratch.canvas.convertToBlob({ type: "image/jpeg", quality: KEPT_QUALITY });
    return { bitmap: bitmapBytes, kept: new Uint8Array(await jpeg.arrayBuffer()) };
  } catch {
    const encoded = new Uint8Array(await blob.arrayBuffer());
    return { bitmap: encoded, kept: encoded };
  }
}

/** How a picture of `w`×`h` is handed over for `room`: scaled to `scaled`, never larger than it is,
 *  and cut to `kept` about its middle. In whole px: of a picture that has them the console takes a
 *  copy, and any other it filters again. */
export function place(w: number, h: number, room: PictureAsk["size"], whole: boolean): { scaled: [number, number]; kept: [number, number] } {
  const [x, y] = [room[0] / Math.max(w, 1), room[1] / Math.max(h, 1)];
  const s = whole ? Math.min(x, y) : Math.max(x, y);
  const px = (v: number): number => Math.max(1, Math.round(v * Math.min(1, s)));
  // The last term is for a sum that comes out a hair under the whole px it stands for.
  const keep = (v: number): number => Math.max(1, Math.floor(v / Math.max(1, s) + 1e-3));
  const scaled: [number, number] = [px(w), px(h)];
  return { scaled, kept: [Math.min(scaled[0], keep(room[2])), Math.min(scaled[1], keep(room[3]))] };
}

/**
 * A wide picture or a logo (`whole`), decoded and sized by the browser for `room`, as a BMP that
 * keeps its alpha. Where the browser cannot, the encoded bytes.
 */
export async function pictureBytes(blob: Blob, room: PictureAsk["size"], whole: boolean): Promise<Uint8Array> {
  try {
    const bitmap = await createImageBitmap(blob);
    const { scaled, kept } = place(bitmap.width, bitmap.height, room, whole);
    const canvas = new OffscreenCanvas(...kept).getContext("2d", { willReadFrequently: true });
    if (!canvas) throw new Error("no 2D canvas");
    canvas.imageSmoothingQuality = "high";
    canvas.drawImage(bitmap, -Math.floor((scaled[0] - kept[0]) / 2), -Math.floor((scaled[1] - kept[1]) / 2), ...scaled);
    bitmap.close();
    return bmp(...kept, canvas.getImageData(0, 0, ...kept).data, true);
  } catch {
    return new Uint8Array(await blob.arrayBuffer());
  }
}
