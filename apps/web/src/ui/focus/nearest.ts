// Where an arrow goes, from rectangles alone. No DOM: the engine measures, this picks.

export type Direction = "up" | "down" | "left" | "right";

/** A rectangle in the viewport's pixels; a `DOMRect` is one. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** What a pixel off the line of travel costs against a pixel along it: a row is walked along
 *  before it is left. */
const ASIDE = 2;

/** The same for a stop that does lie on that line, by how far its middle is off the origin's. It
 *  only decides between stops about equally far: the middle one of three buttons under a field. */
const OFF_CENTRE = 0.05;

/** Edges that touch or overlap by less than this, in pixels, are apart. */
const TOUCH = 1;

/** A box as `dir` sees it: `start` to `end` along the travel, growing ahead; `lo` to `hi` across. */
interface Span {
  start: number;
  end: number;
  lo: number;
  hi: number;
}

function along(b: Box, dir: Direction): Span {
  switch (dir) {
    case "right": return { start: b.left, end: b.right, lo: b.top, hi: b.bottom };
    case "left": return { start: -b.right, end: -b.left, lo: b.top, hi: b.bottom };
    case "down": return { start: b.top, end: b.bottom, lo: b.left, hi: b.right };
    case "up": return { start: -b.bottom, end: -b.top, lo: b.left, hi: b.right };
  }
}

const across = (a: Span, b: Span): number => Math.abs(a.lo + a.hi - b.lo - b.hi) / 2;
const inLine = (a: Span, b: Span): boolean => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > TOUCH;

/** `to` lies ahead of `from`: past its edge or, for a button drawn on top of a card, off its
 *  middle in this direction more than in the other. */
function ahead(from: Span, to: Span): boolean {
  if (to.start >= from.end - TOUCH) return true;
  const meet = inLine(from, to) && to.end > from.start + TOUCH;
  return meet && (to.start + to.end - from.start - from.end) / 2 > across(from, to);
}

const gapAcross = (a: Span, b: Span): number => (inLine(a, b) ? 0 : Math.max(b.lo - a.hi, a.lo - b.hi, 0));

/** How far `to` is beside the line an arrow in `dir` draws from `from`; 0 when it is on it. */
export const aside = (from: Box, to: Box, dir: Direction): number => gapAcross(along(from, dir), along(to, dir));

/**
 * The item an arrow in `dir` moves to from `from`, or undefined when none lies there. An item in
 * line with `from` beats every other, then the shortest way wins. There is no wrap-around.
 */
export function nearest<T extends { readonly box: Box }>(from: Box, items: readonly T[], dir: Direction): T | undefined {
  const o = along(from, dir);
  let best: T | undefined;
  let bestInLine = false;
  let bestCost = Infinity;
  for (const item of items) {
    const c = along(item.box, dir);
    if (!ahead(o, c)) continue;
    const line = inLine(o, c);
    const cost = Math.max(0, c.start - o.end) + ASIDE * gapAcross(o, c) + OFF_CENTRE * across(o, c);
    if (line === bestInLine ? cost < bestCost : line) {
      best = item;
      bestInLine = line;
      bestCost = cost;
    }
  }
  return best;
}

/** The item closest to `from` in any direction: where focus goes when its element is gone. */
export function closest<T extends { readonly box: Box }>(from: Box, items: readonly T[]): T | undefined {
  let best: T | undefined;
  let bestCost = Infinity;
  for (const item of items) {
    const [x, y] = [along(item.box, "right"), along(item.box, "down")];
    const [ox, oy] = [along(from, "right"), along(from, "down")];
    const gap = (a: Span, b: Span) => Math.max(b.start - a.end, a.start - b.end, 0);
    // The gap decides; the middles do among those that touch the empty place.
    const cost = Math.hypot(gap(ox, x), gap(oy, y)) + OFF_CENTRE * Math.hypot(across(oy, y), across(ox, x));
    if (cost < bestCost) {
      best = item;
      bestCost = cost;
    }
  }
  return best;
}

/** The smallest box around all of `items`. */
export const around = (items: ReadonlyArray<{ readonly box: Box }>): Box => ({
  left: Math.min(...items.map((i) => i.box.left)),
  top: Math.min(...items.map((i) => i.box.top)),
  right: Math.max(...items.map((i) => i.box.right)),
  bottom: Math.max(...items.map((i) => i.box.bottom)),
});
