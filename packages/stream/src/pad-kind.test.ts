// Which pad the host builds for the one in hand, across the three ways browsers name a pad.
// `pad-usb-id-vectors.json` is punktfunk's `clients/shared/pad-usb-id-vectors.json` at
// a46c840b87, with this page's answers in its `browser` column. Only that column runs here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { padKind } from "./input.ts";

const { ids } = JSON.parse(readFileSync(new URL("./pad-usb-id-vectors.json", import.meta.url), "utf8")) as {
  ids: { vid: string; pid: string; browser: string }[];
};

test("a pad is built as the kind in hand", () => {
  // Chromium: name, then vendor and product.
  assert.equal(padKind("DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)"), "dualsense");
  assert.equal(padKind("DualSense Edge Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0df2)"), "dualsenseedge");
  assert.equal(padKind("Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)"), "xboxone");
  assert.equal(padKind("Xbox 360 Controller (XInput STANDARD GAMEPAD)"), "xbox360");
  // Firefox: vendor-product-name.
  assert.equal(padKind("54c-9cc-Wireless Controller"), "dualshock4");
  assert.equal(padKind("57e-2009-Pro Controller"), "switchpro");
  assert.equal(padKind("28de-1205-Steam Deck"), "steamdeck");
  // Safari: the name alone.
  assert.equal(padKind("DUALSHOCK 4 Wireless Controller"), "dualshock4");
  assert.equal(padKind("Xbox Wireless Controller"), "xboxone");
  // Anything else: Xbox 360, which every game reads.
  assert.equal(padKind("8BitDo SN30 Pro (STANDARD GAMEPAD Vendor: 2dc8 Product: 6101)"), "xbox360");
});

test("every USB id in the shared vectors is built as the browser column says", () => {
  assert.ok(ids.length > 0);
  for (const { vid, pid, browser } of ids) {
    // As Chromium names a pad: no name to match on, the ids alone.
    const id = `X (STANDARD GAMEPAD Vendor: ${vid.toLowerCase()} Product: ${pid.toLowerCase()})`;
    assert.equal(padKind(id), browser, `${vid}:${pid}`);
  }
});
