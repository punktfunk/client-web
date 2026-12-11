// `console-bridge-vectors.json` is punktfunk's `clients/shared/console-bridge-vectors.json` at
// 54c09c3544cb5f8a834b14e7689d057895adebad, copied verbatim; the Rust, Swift and Kotlin twins
// replay the same file. Only `codes.push` runs here: `rust/host.rs` decodes a kind with
// `bridge::Push::from_code`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONSOLE_PUSH } from "./console-bridge.ts";

const vectors = JSON.parse(readFileSync(new URL("./console-bridge-vectors.json", import.meta.url), "utf8")) as {
  codes: { push: string[] };
};

test("each push kind passes the code the bridge names it by", () => {
  for (const [name, code] of Object.entries(CONSOLE_PUSH)) {
    assert.equal(vectors.codes.push[code], name.toLowerCase(), name);
  }
});
