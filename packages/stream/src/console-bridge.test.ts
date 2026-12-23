// Punktfunk's `clients/shared/console-bridge-vectors.json`, read from the pinned checkout; the
// Rust, Swift and Kotlin twins replay the same file. Only `codes.push` runs here: `rust/host.rs`
// decodes a kind with `bridge::Push::from_code`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedVectors } from "./checkout.testing.ts";
import { CONSOLE_PUSH } from "./console-bridge.ts";

const vectors = sharedVectors("console-bridge-vectors.json") as {
  codes: { push: string[] };
};

test("each push kind passes the code the bridge names it by", () => {
  for (const [name, code] of Object.entries(CONSOLE_PUSH)) {
    assert.equal(vectors.codes.push[code], name.toLowerCase(), name);
  }
});
