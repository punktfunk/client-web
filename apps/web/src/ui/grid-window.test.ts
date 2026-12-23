import assert from "node:assert/strict";
import { test } from "node:test";
import { keepRows, rowsInView, rowsToMount, tileFor } from "./grid-window.ts";

test("the rows on screen are mounted, and a whole one beyond each edge", () => {
  // Rows 100 px apart under a screen 250 px tall.
  assert.deepEqual(rowsInView(0, 250, 100, 37), { first: 0, last: 4 });
  // 1050 to 1300: rows 10 to 12 show, 9 and 13 are beyond the edges.
  assert.deepEqual(rowsInView(1050, 250, 100, 37), { first: 9, last: 14 });
  assert.deepEqual(rowsInView(3450, 250, 100, 37), { first: 33, last: 37 });
});

test("a grid off screen keeps its nearest row", () => {
  assert.deepEqual(rowsInView(-900, 250, 100, 37), { first: 0, last: 1 });
  assert.deepEqual(rowsInView(9000, 250, 100, 37), { first: 36, last: 37 });
  assert.deepEqual(rowsInView(-900, 250, 100, 1), { first: 0, last: 1 });
});

test("a window one row larger than needed stays as it is", () => {
  const was = { first: 9, last: 14 };
  assert.equal(keepRows(was, { first: 9, last: 14 }), was);
  assert.equal(keepRows(was, { first: 10, last: 14 }), was);
  assert.deepEqual(keepRows(was, { first: 11, last: 14 }), { first: 11, last: 14 });
  assert.deepEqual(keepRows(was, { first: 10, last: 15 }), { first: 10, last: 15 });
});

test("the focused row stays, with its neighbours, wherever the page scrolls", () => {
  assert.deepEqual(rowsToMount({ first: 9, last: 12 }, -1, 37), [9, 10, 11]);
  assert.deepEqual(rowsToMount({ first: 9, last: 12 }, 2, 37), [1, 2, 3, 9, 10, 11]);
  assert.deepEqual(rowsToMount({ first: 9, last: 12 }, 36, 37), [9, 10, 11, 35, 36]);
  assert.deepEqual(rowsToMount({ first: 9, last: 12 }, 12, 37), [9, 10, 11, 12, 13]);
  // The shelf got shorter than the window it had.
  assert.deepEqual(rowsToMount({ first: 9, last: 12 }, -1, 10), [9]);
  assert.deepEqual(rowsToMount({ first: 9, last: 12 }, -1, 2), [1]);
});

test("the arrows walk the whole shelf, and Home and End reach its ends", () => {
  // 362 games in 10 columns: the last row holds two.
  assert.equal(tileFor("ArrowRight", 9, 10, 362), 10);
  assert.equal(tileFor("ArrowLeft", 0, 10, 362), undefined);
  assert.equal(tileFor("ArrowDown", 351, 10, 362), 361);
  assert.equal(tileFor("ArrowDown", 352, 10, 362), undefined);
  assert.equal(tileFor("ArrowUp", 361, 10, 362), 351);
  assert.equal(tileFor("ArrowUp", 9, 10, 362), undefined);
  assert.equal(tileFor("Home", 200, 10, 362), 0);
  assert.equal(tileFor("End", 200, 10, 362), 361);
  assert.equal(tileFor("Enter", 200, 10, 362), undefined);
});
