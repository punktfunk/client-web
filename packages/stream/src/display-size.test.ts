import assert from "node:assert/strict";
import { test } from "node:test";
import { letterboxScale, syntheticDisplayMm } from "./display-size.ts";

/** Exact JS mirror of `pf-vdisplay`'s `panel_scale::for_panel` to verify round-trip fidelity. */
function hostForPanel(px: [number, number], mm: [number, number] | null): number | null {
  if (!mm || mm[0] <= 0 || mm[1] <= 0) return null;
  const diagInches = Math.hypot(mm[0], mm[1]) / 25.4;
  const readsAs100 = diagInches < 20 ? 135 : 110;
  const ideal = Math.hypot(px[0], px[1]) / diagInches / readsAs100;
  let best: number | null = null;
  let bestDiff = Infinity;
  for (let q = 4; q <= 16; q++) {
    const scale = q / 4;
    if ((px[0] * px[1]) / (scale * scale) < 800 * 480) continue;
    const diff = Math.abs(scale - ideal);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = scale;
    }
  }
  return best !== null && best > 1 ? best : null;
}

test("syntheticDisplayMm returns null for unscaled or invalid inputs", () => {
  assert.equal(syntheticDisplayMm(1920, 1080, 1), null);
  assert.equal(syntheticDisplayMm(3840, 2160, 0.75), null);
  assert.equal(syntheticDisplayMm(1920, 970, 1.1), null);
  assert.notEqual(syntheticDisplayMm(1920, 970, 1.125), null);
  assert.equal(syntheticDisplayMm(0, 1080, 1.5), null);
  assert.equal(syntheticDisplayMm(1920, -1, 1.5), null);
  assert.equal(syntheticDisplayMm(1920, 1080, Number.NaN), null);
  assert.equal(syntheticDisplayMm(1920, 1080, Number.POSITIVE_INFINITY), null);
});

test("syntheticDisplayMm inverts host panel_scale across laptop and desktop modes", () => {
  const cases: Array<[[number, number], number]> = [
    [[3840, 2160], 1.25],
    [[3840, 2160], 1.5],
    [[3840, 2160], 1.75],
    [[3840, 2160], 2.0],
    [[2560, 1600], 1.25],
    [[2560, 1600], 1.5],
    [[2560, 1600], 1.75],
    [[2560, 1600], 2.0],
    [[2560, 1440], 1.25],
    [[2560, 1440], 1.5],
    [[2560, 1440], 2.0],
    [[1920, 1200], 1.25],
    [[1920, 1200], 1.5],
    [[1920, 1080], 1.25],
    [[1920, 1080], 1.5],
    [[1920, 1080], 2.0],
    [[3440, 1440], 1.25],
    [[3440, 1440], 1.5],
    [[5120, 2880], 2.0],
  ];
  for (const [px, scale] of cases) {
    const mm = syntheticDisplayMm(px[0], px[1], scale);
    assert.ok(mm !== null, `${px.join("x")} @ ${scale}x should produce mm`);
    assert.equal(
      hostForPanel(px, mm),
      scale,
      `${px.join("x")} @ ${scale}x -> ${mm.join("x")}mm`,
    );
  }
});

test("syntheticDisplayMm clamps output to positive u16 values", () => {
  const tiny = syntheticDisplayMm(2, 2, 4);
  assert.deepEqual(tiny, [1, 1]);
  const huge = syntheticDisplayMm(1_000_000, 1_000_000, 1.25);
  assert.deepEqual(huge, [65535, 65535]);
});

test("a fixed resolution scales by the side that fills the screen", () => {
  const cases: Array<[string, [number, number], [number, number], number | null]> = [
    ["3440x1440 on 4K at 200 %", [3440, 1440], [1920, 1080], 1.75],
    ["1440p on 4K at 200 %", [2560, 1440], [1920, 1080], 1.25],
    ["1080p on 4K at 200 %", [1920, 1080], [1920, 1080], null],
    ["1080p on a 14-inch MacBook", [1920, 1080], [1512, 982], 1.25],
    ["4K on a 14-inch MacBook, capped", [3840, 2160], [1512, 982], 2],
  ];
  for (const [name, px, box, want] of cases) {
    const mm = syntheticDisplayMm(...px, letterboxScale(...px, ...box, 2));
    assert.equal(hostForPanel(px, mm), want, name);
  }
  assert.equal(letterboxScale(1920, 1080, 0, 0, 1.5), 1.5, "a box not laid out yet");
});
