import assert from "node:assert/strict";
import { test } from "node:test";
import { padFamily } from "./pad-family.ts";

test("a kind wears its maker's marks, and letters when nobody knows it", () => {
  assert.equal(padFamily("dualsense"), "shapes");
  assert.equal(padFamily("switchpro"), "nintendo");
  assert.equal(padFamily("xboxone"), "letters");
  assert.equal(padFamily("a kind of its own"), "letters");
});
