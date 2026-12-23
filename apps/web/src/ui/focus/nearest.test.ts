import assert from "node:assert/strict";
import { test } from "node:test";
import { aside, type Box, closest, type Direction, nearest } from "./nearest.ts";

interface Item {
  id: string;
  box: Box;
}

const at = (id: string, left: number, top: number, width: number, height: number): Item => ({
  id,
  box: { left, top, right: left + width, bottom: top + height },
});

/** The id an arrow from `id` lands on, among all of `items`. */
const go = (items: readonly Item[], id: string, dir: Direction): string | undefined => {
  const from = items.find((i) => i.id === id)!;
  return nearest(from.box, items.filter((i) => i !== from), dir)?.id;
};

/** `count` tiles of 100 × 150 in rows of `cols`, 20 apart, named by row and column. */
const grid = (count: number, cols: number): Item[] =>
  Array.from({ length: count }, (_, i) => {
    const [row, col] = [Math.floor(i / cols), i % cols];
    return at(`${row}${col}`, col * 120, row * 170, 100, 150);
  });

test("a regular grid is walked one tile at a time and never around its edge", () => {
  const tiles = grid(12, 4);
  assert.equal(go(tiles, "11", "right"), "12");
  assert.equal(go(tiles, "11", "left"), "10");
  assert.equal(go(tiles, "11", "down"), "21");
  assert.equal(go(tiles, "11", "up"), "01");
  assert.equal(go(tiles, "13", "right"), undefined);
  assert.equal(go(tiles, "10", "left"), undefined);
  assert.equal(go(tiles, "00", "up"), undefined);
  assert.equal(go(tiles, "23", "down"), undefined);
});

test("down onto a ragged last row takes its closest tile", () => {
  const tiles = grid(6, 4);
  assert.equal(go(tiles, "01", "down"), "11");
  assert.equal(go(tiles, "03", "down"), "11");
  assert.equal(go(tiles, "11", "up"), "01");
});

test("a sidebar is beside the page, in line first", () => {
  const items = [at("hosts", 10, 80, 200, 40), at("settings", 10, 180, 200, 40), at("console", 10, 840, 200, 40), at("card", 280, 170, 300, 80), at("low", 280, 500, 300, 80)];
  assert.equal(go(items, "card", "left"), "settings");
  assert.equal(go(items, "low", "left"), "console");
  assert.equal(go(items, "hosts", "right"), "card");
  assert.equal(go(items, "hosts", "down"), "settings");
});

test("a tall card reaches both short ones beside it, and each reaches it", () => {
  const items = [at("tall", 0, 0, 200, 300), at("upper", 220, 0, 200, 140), at("lower", 220, 160, 200, 140)];
  assert.equal(go(items, "tall", "right"), "upper");
  assert.equal(go(items, "upper", "down"), "lower");
  assert.equal(go(items, "upper", "left"), "tall");
  assert.equal(go(items, "lower", "left"), "tall");
});

test("alone, or with nothing that way, an arrow finds nothing", () => {
  assert.equal(go([at("one", 0, 0, 10, 10)], "one", "down"), undefined);
  assert.equal(go([at("one", 0, 0, 10, 10), at("two", 50, 0, 10, 10)], "one", "down"), undefined);
});

test("a row is walked along before it is left", () => {
  const items = [at("from", 0, 100, 100, 40), at("far in the row", 400, 100, 100, 40), at("near above", 110, 40, 100, 40)];
  assert.equal(go(items, "from", "right"), "far in the row");
});

test("a button drawn on a card lies on the side it is drawn on", () => {
  const items = [at("card", 0, 0, 300, 80), at("more", 255, 24, 32, 32), at("next", 320, 0, 300, 80)];
  assert.equal(go(items, "card", "right"), "more");
  assert.equal(go(items, "card", "down"), undefined);
  assert.equal(go(items, "more", "right"), "next");
  assert.equal(go(items, "more", "left"), "card");
  // A poster's corner button is above its middle more than beside it.
  const tiles = [at("above", 0, -280, 140, 260), at("tile", 0, 0, 140, 260), at("corner", 8, 8, 32, 32)];
  assert.equal(go(tiles, "tile", "up"), "corner");
  assert.equal(go(tiles, "tile", "left"), undefined);
  assert.equal(go(tiles, "corner", "up"), "above");
  assert.equal(go(tiles, "corner", "down"), "tile");
});

test("under a wide field the middle one of a row of buttons is next", () => {
  const items = [at("field", 0, 0, 460, 90), at("back", 0, 120, 140, 36), at("ask", 160, 120, 140, 36), at("pair", 320, 120, 140, 36)];
  assert.equal(go(items, "field", "down"), "ask");
});

test("aside is the gap across the travel, and none in line", () => {
  const from = at("from", 0, 100, 100, 40).box;
  assert.equal(aside(from, at("to", 200, 120, 100, 40).box, "right"), 0);
  assert.equal(aside(from, at("to", 200, 160, 100, 40).box, "right"), 20);
  assert.equal(aside(from, at("to", 130, 200, 100, 40).box, "down"), 30);
});

test("what took the empty place is closest to it", () => {
  const tiles = grid(6, 3);
  assert.equal(closest(tiles[4]!.box, tiles)?.id, "11");
  assert.equal(closest(tiles[5]!.box, tiles.slice(0, 5))?.id, "11");
  assert.equal(closest(tiles[0]!.box, []), undefined);
});
