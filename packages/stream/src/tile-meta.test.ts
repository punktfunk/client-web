// The line under a poster's title. `CASES` is `tile_meta` from punktfunk's
// `clients/shared/library-collate-vectors.json`, copied; the Rust and Swift twins replay that file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { tileMeta } from "./tile-meta.ts";
import { useEnglish } from "./words.testing.ts";

useEnglish();

const CASES = [
  { store: "steam", platform: null, launcher: false, stat: null, out: "Steam" },
  { store: "steam", platform: "PC", launcher: false, stat: "", out: "Steam" },
  { store: "custom", platform: "Wii", launcher: false, stat: "14 hr", out: "Wii · 14 hr" },
  { store: "weird", platform: null, launcher: false, stat: "2 hr. ago", out: "Game · 2 hr. ago" },
  { store: "steam", platform: null, launcher: true, stat: null, out: "Launcher" },
  { store: "custom", platform: "Wii", launcher: true, stat: "14 hr", out: "Launcher · 14 hr" },
];

test("every shared case", () => {
  for (const c of CASES) {
    const entry = { store: c.store, platform: c.platform, role: c.launcher ? "launcher" : "game" } as const;
    assert.equal(tileMeta(entry, c.stat), c.out, JSON.stringify(c));
  }
});
