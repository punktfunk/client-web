// The class cases of `session-end-vectors.json`, which core, Swift and Kotlin replay too. This
// page has no class of its own to compare: each case names the end the page gives that class.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Host } from "./host.ts";
import { NEVER_OPENED, type SessionEnd, sessionEnd } from "./session-close.ts";
import { english, useEnglish } from "./words.testing.ts";

useEnglish();

interface Case {
  name: string;
  reason: string;
  reject: string | null;
  expect: string;
}
const { class_cases } = JSON.parse(readFileSync(new URL("./session-end-vectors.json", import.meta.url), "utf8")) as { class_cases: Case[] };

const over = (id: string): SessionEnd => ({ kind: "over", message: english(id)! });
const HOST = {} as Host;
const HEARD = "the host's own sentence";

/** The close each untyped reason reaches the page as. `none` and `local` reach it as none: the
 *  page reads an end only from a close, and its own leaves the engine `idle`. */
const CODE: Record<string, number> = { "game-exited": 0x52, "host-ended": 0, "host-error": 0x70, lost: -1 };
const UNHEARD = ["none", "local"];

/** The end of each class; `rejected` by its token. */
const END: Record<string, SessionEnd> = {
  "game-exited": over("ended_closed"),
  "host-ended": over("ended_closed"),
  "host-error": over("ended_closed"),
  lost: { kind: "lost" },
  "access-expired": over("reject_access_expired"),
  "setup-failed": { kind: "over", message: HEARD },
  "host-power": over("reject_host_power"),
  "profile-locked": { kind: "locked", host: HOST },
};

test("every shared class case a close can reach the page as", () => {
  const heard = class_cases.filter((c) => c.reject !== null || !UNHEARD.includes(c.reason));
  assert.ok(heard.length > 0);
  for (const c of heard) {
    // A typed close arrives as the host's `Refused` under its own code, before the carrier's.
    const code = c.reject === null ? CODE[c.reason] : 0x60;
    const want = END[c.expect === "rejected" ? c.reject! : c.expect];
    assert.ok(code !== undefined && want, `${c.name}: not known here`);
    const said = c.reject === null ? "" : HEARD;
    assert.deepEqual(sessionEnd({ code, token: c.reject ?? "", said, streamed: true, host: HOST }), want, c.name);
  }
});

test("a link is lost only under a stream, and a path too small is one", () => {
  const close = { code: -1, token: "", said: "", streamed: false, host: HOST };
  assert.deepEqual(sessionEnd(close), over("ended_lost"));
  assert.deepEqual(sessionEnd({ ...close, code: NEVER_OPENED }), { kind: "unopened" });
  assert.deepEqual(sessionEnd({ ...close, code: NEVER_OPENED, streamed: true }), { kind: "lost" });
  assert.deepEqual(sessionEnd({ ...close, code: 0x73, token: "path-shrank", streamed: true }), { kind: "lost" });
  assert.deepEqual(sessionEnd({ ...close, code: 0x73, token: "path-shrank" }), over("ended_closed"));
});

test("a close that ends the pairing or wants an unlock is no sentence", () => {
  const close = { code: 0x64, token: "denied", said: HEARD, streamed: true, host: HOST };
  assert.deepEqual(sessionEnd(close), { kind: "denied" });
  const locked = { ...close, code: 0x74, token: "profile-locked" };
  assert.deepEqual(sessionEnd(locked), { kind: "locked", host: HOST });
  assert.deepEqual(sessionEnd({ ...locked, host: null }), { kind: "over", message: HEARD }, "no host to prompt for");
});
