// `session-end-vectors.json` is punktfunk's `clients/shared/session-end-vectors.json` at
// 54c09c3544cb5f8a834b14e7689d057895adebad, copied verbatim; core, Swift and Kotlin replay the
// same file. Only `redial_cases` run here: the page reads a session's end from its close code
// alone, and no code core reads as a lost link carries a typed close.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Redial } from "./session-end.ts";

type Step = { at_ms: number; ev: "lost" | "streamed"; want_ms?: number | null };
const vectors = JSON.parse(readFileSync(new URL("./session-end-vectors.json", import.meta.url), "utf8")) as {
  redial_cases: { name: string; steps: Step[] }[];
};

test("every redial case, on one new budget each", () => {
  assert.ok(vectors.redial_cases.length > 0);
  for (const { name, steps } of vectors.redial_cases) {
    const r = new Redial();
    steps.forEach((s, i) => {
      if (s.ev === "streamed") return r.streamed(s.at_ms);
      assert.equal(s.ev, "lost", `${name}: step ${i}`);
      assert.equal(r.next(s.at_ms), s.want_ms, `${name}: step ${i}`);
    });
  }
});
