// Punktfunk's `clients/shared/session-end-vectors.json`, read from the pinned checkout; core, Swift
// and Kotlin replay the same file. `redial_cases` run here, `class_cases` in
// `session-close.test.ts`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedVectors } from "./checkout.testing.ts";
import { Redial } from "./session-end.ts";

type Step = { at_ms: number; ev: "lost" | "streamed"; want_ms?: number | null };
const vectors = sharedVectors("session-end-vectors.json") as {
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
