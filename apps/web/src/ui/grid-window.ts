// The arithmetic of a grid that mounts only the rows near the screen. Nothing here reads the page:
// `library.tsx` measures the columns and the row height CSS resolved to, and asks which rows those
// put on screen.

/** Rows by index, `last` not included. */
export interface Rows {
  first: number;
  last: number;
}

/** Whole rows mounted beyond each edge of the screen, so the row above or below the one in view
 *  exists before the focus moves to it. */
const BEYOND = 1;

/**
 * The rows to mount for a screen `height` tall that starts `top` below the grid's first row. `pitch`
 * is a row's height with its gap. A grid wholly off screen keeps its nearest row.
 */
export function rowsInView(top: number, height: number, pitch: number, rows: number): Rows {
  const first = Math.max(0, Math.min(Math.floor(top / pitch) - BEYOND, rows - 1));
  const last = Math.min(rows, Math.max(Math.ceil((top + height) / pitch) + BEYOND, first + 1));
  return { first, last };
}

/** `was` while it holds every row of `next` and at most one more, else `next`. The page's height
 *  moves by a fraction of a pixel with the rows that are mounted, and at the page's end that alone
 *  could bring a row in and out for ever. */
export function keepRows<R extends Rows>(was: R, next: Rows): R | Rows {
  const holds = was.first <= next.first && was.last >= next.last;
  return holds && was.last - was.first <= next.last - next.first + 1 ? was : next;
}

/** Those rows, and `held` with a row either side of it: a tile that has the focus stays mounted
 *  wherever the page scrolls, and so do its neighbours. `held` is -1 for none. A shelf that got
 *  shorter than its window keeps its last row, for the window to be measured by again. */
export function rowsToMount({ first, last }: Rows, held: number, rows: number): number[] {
  const from = Math.min(first, rows - 1);
  const out: number[] = [];
  for (let row = 0; row < rows; row++) {
    if ((row >= from && row < last) || (held >= 0 && Math.abs(row - held) <= BEYOND)) out.push(row);
  }
  return out;
}

/** The tile `key` moves to from tile `at`, or `undefined` where there is none. */
export function tileFor(key: string, at: number, cols: number, count: number): number | undefined {
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + cols, ArrowUp: at - cols, Home: 0, End: count - 1 }[key];
  return next !== undefined && next >= 0 && next < count ? next : undefined;
}
