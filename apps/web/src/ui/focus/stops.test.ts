import assert from "node:assert/strict";
import { test } from "node:test";
import { isField, isTick, stopsIn } from "./stops.ts";

/** The part of an element `stopsIn` reads. The selector itself is the browser's to run, which
 *  `tools/focus-walk.mjs` does. */
interface Fake {
  id: string;
  hidden?: boolean;
  drawn?: boolean;
  holds?: string[];
}

const stops = (...elements: Fake[]): string[] => {
  const all = elements.map(({ id, hidden = false, drawn = true, holds = [] }) => ({
    id,
    getClientRects: () => (drawn ? [{}] : []),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1, bottom: 1 }),
    closest: () => (hidden ? {} : null),
    contains: (other: { id: string }) => holds.includes(other.id),
  }));
  return stopsIn({ querySelectorAll: () => all } as unknown as ParentNode).map((s) => s.el.id);
};

test("what is hidden or not drawn is no stop", () => {
  assert.deepEqual(stops({ id: "a" }, { id: "under a dialog", hidden: true }, { id: "display none", drawn: false }, { id: "b" }), ["a", "b"]);
});

test("a container is no stop while it holds one", () => {
  assert.deepEqual(stops({ id: "list", holds: ["tab"] }, { id: "tab" }, { id: "panel", holds: ["button"] }, { id: "button" }), ["tab", "button"]);
  assert.deepEqual(stops({ id: "panel", holds: ["button"] }, { id: "button", drawn: false }), ["panel"]);
});

test("the caret keeps left and right in a text field only", () => {
  const el = (tagName: string, type = "") => ({ tagName, type }) as unknown as Element;
  for (const type of ["text", "password", "search", "number"]) assert.equal(isField(el("INPUT", type)), true, type);
  for (const type of ["checkbox", "radio", "range", "submit"]) assert.equal(isField(el("INPUT", type)), false, type);
  assert.equal(isField(el("TEXTAREA")), true);
  assert.equal(isField({ tagName: "INPUT", type: "text", readOnly: true } as unknown as Element), false);
  assert.equal(isField(el("BUTTON")), false);
  assert.equal(isField(null), false);
  assert.equal(isTick(el("INPUT", "checkbox")), true);
  assert.equal(isTick(el("INPUT", "text")), false);
});
