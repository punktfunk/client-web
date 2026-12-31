// Synthetic display dimensions (in millimetres) derived from `devicePixelRatio`, so the host
// scales its virtual desktop to match the browser's OS display scale without any wire change.
//
// Mirrors `pf-vdisplay`'s `panel_scale::for_panel` rule:
// - diagonal >= 20 in uses DESK_DPI (110 PPI = 100%)
// - diagonal < 20 in uses NEAR_DPI (135 PPI = 100%)
// - scale < 1.125 returns null: the host's steps are quarters, so it stays at 1.0x

const MM_PER_INCH = 25.4;
const DESK_FROM_INCHES = 20;
const DESK_DPI = 110;
const NEAR_DPI = 135;
const MAX_MM = 0xffff;
/** Halfway to the host's first step above 1. A Mac host has only 1x and 2x, so a smaller scale
 *  must send no size: a wide page at 110 % would double its desktop. */
const MIN_SCALE = 1.125;

/**
 * Synthesize `(widthMm, heightMm)` for a stream of `widthPx` × `heightPx` that should be scaled
 * by `scale` on the host. Returns `null` when `scale` is below {@link MIN_SCALE} or any input is
 * non-positive / non-finite, leaving the host unscaled.
 */
export function syntheticDisplayMm(
  widthPx: number,
  heightPx: number,
  scale: number,
): [number, number] | null {
  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    !Number.isFinite(scale) ||
    widthPx <= 0 ||
    heightPx <= 0 ||
    scale < MIN_SCALE
  ) {
    return null;
  }
  const mmAt = (dpi: number): [number, number] => [
    Math.min(MAX_MM, Math.max(1, Math.round((widthPx * MM_PER_INCH) / dpi))),
    Math.min(MAX_MM, Math.max(1, Math.round((heightPx * MM_PER_INCH) / dpi))),
  ];
  const desk = mmAt(DESK_DPI * scale);
  if (Math.hypot(desk[0], desk[1]) / MM_PER_INCH >= DESK_FROM_INCHES) {
    return desk;
  }
  return mmAt(NEAR_DPI * scale);
}

/**
 * The scale of a fixed `widthPx` × `heightPx` picture letterboxed into a `boxW` × `boxH` CSS-pixel
 * box: its stream pixels per CSS pixel, at most `dpr`. The side that fills the box decides, which
 * is the larger ratio. 1080p on a 4K screen at 200 % stays at 1.
 */
export function letterboxScale(
  widthPx: number,
  heightPx: number,
  boxW: number,
  boxH: number,
  dpr: number,
): number {
  if (boxW <= 0 || boxH <= 0) return dpr;
  return Math.min(dpr, Math.max(widthPx / boxW, heightPx / boxH));
}
