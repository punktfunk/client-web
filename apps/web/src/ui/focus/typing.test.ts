import assert from "node:assert/strict";
import { test } from "node:test";
import { type Typing, typingKey, type TypingKey } from "./typing.ts";

const key = (key: string, more: Partial<TypingKey> = {}): TypingKey => ({ key, keyCode: 0, isComposing: false, repeat: false, ...more });

/** Samsung's Back, as `tvBack` tells it. */
const back = (e: TypingKey) => e.keyCode === 10009;

const TABLE: ReadonlyArray<readonly [name: string, key: TypingKey, closed: Typing, open: Typing]> = [
  ["OK", key("Enter", { keyCode: 13 }), "open", "done"],
  ["the keyboard's Done", key("Select", { keyCode: 65376 }), "pass", "done"],
  ["Done by its code alone", key("Unidentified", { keyCode: 65376 }), "pass", "done"],
  ["the keyboard's Cancel", key("Cancel", { keyCode: 65385 }), "pass", "cancel"],
  ["the remote's Back", key("XF86Back", { keyCode: 10009 }), "pass", "cancel"],
  ["Escape", key("Escape", { keyCode: 27 }), "pass", "cancel"],
  ["a letter", key("a", { keyCode: 65 }), "pass", "pass"],
  ["a composed letter", key("Enter", { keyCode: 229 }), "pass", "pass"],
  ["a candidate's Enter", key("Enter", { keyCode: 13, isComposing: true }), "pass", "pass"],
  ...["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].map((k) => [k, key(k), "pass", "pass"] as const),
];

for (const [name, e, closed, open] of TABLE) {
  test(`${name}: ${closed} on a closed field, ${open} on an open one`, () => {
    assert.equal(typingKey(false, e, back(e)), closed);
    assert.equal(typingKey(true, e, back(e)), open);
  });
}

test("OK held down from the button before opens nothing", () => {
  assert.equal(typingKey(false, key("Enter", { repeat: true }), false), "pass");
});
