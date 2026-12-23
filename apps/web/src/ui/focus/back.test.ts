import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actions, Screen } from "../types.ts";
import { backAtRoot, backFrom } from "./back.ts";

/** What Back asks the page for, as `name(args)`. */
function asks(screen: Screen): string {
  const back = backFrom(screen);
  if (typeof back === "string") return back;
  const said: string[] = [];
  back(new Proxy({} as Actions, { get: (_, name) => (...args: unknown[]) => void said.push(`${String(name)}(${args.join()})`) }));
  return said.join();
}

/** A screen of `kind`; Back reads no field but the ones given. */
const on = (kind: Screen["kind"], more: object = {}): Screen => ({ kind, ...more }) as Screen;

const TABLE: Record<Screen["kind"], string> = {
  home: "root",
  library: "root",
  settings: "openSettings(false)",
  waiting: "cancelRequest()",
  link: "followLink(false)",
  accept: "back()",
  connecting: "back()",
  pair: "back()",
  profiles: "back()",
  seat: "back()",
  unlock: "back()",
  trust: "back()",
  error: "back()",
  streaming: "openMenu(true)",
  console: "none",
};

test("Back does on every screen what its own way back does", () => {
  for (const [kind, want] of Object.entries(TABLE)) assert.equal(asks(on(kind as Screen["kind"])), want, kind);
});

test("at the root Back goes to the navigation, and from there out of an app alone", () => {
  assert.equal(backAtRoot({ steering: true, onNav: false, app: true }), "nav");
  assert.equal(backAtRoot({ steering: true, onNav: false, app: false }), "nav");
  assert.equal(backAtRoot({ steering: true, onNav: true, app: true }), "leave");
  assert.equal(backAtRoot({ steering: true, onNav: true, app: false }), "none");
  for (const onNav of [true, false]) assert.equal(backAtRoot({ steering: false, onNav, app: true }), "none");
});

test("over a stream Back opens the menu, then closes it", () => {
  assert.equal(asks(on("streaming", { menu: false })), "openMenu(true)");
  assert.equal(asks(on("streaming", { menu: true })), "openMenu(false)");
});
