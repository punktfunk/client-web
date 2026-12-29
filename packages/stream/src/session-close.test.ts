// The class cases of Punktfunk's `clients/shared/session-end-vectors.json`, which core, Swift and
// Kotlin replay too. `rust/vocabulary.rs` replays them from the close code to core's class; here
// each case goes from its class to the end the page gives it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedVectors } from "./checkout.testing.ts";
import type { Host } from "./host.ts";
import { CLASS, NEVER_OPENED, type SessionEnd, sessionEnd } from "./session-close.ts";
import { english, useEnglish } from "./words.testing.ts";

useEnglish();

interface Case {
  name: string;
  reason: string;
  reject: string | null;
  expect: string;
}
const { classes, class_cases } = sharedVectors("session-end-vectors.json") as { classes: Record<string, number>; class_cases: Case[] };

const over = (id: string): SessionEnd => ({ kind: "over", message: english(id)! });
const HOST = {} as Host;
const HEARD = "the host's own sentence";

/** The close each untyped reason reaches the page as. `none` and `local` reach it as none: the
 *  page reads an end only from a close, and its own leaves the engine `idle`. */
const CODE: Record<string, number> = { "game-exited": 0x52, "host-ended": 0, "host-error": 0x70, lost: -1 };
const UNHEARD = ["none", "local"];

/** The end of each class; `rejected` by its token. */
const END: Record<string, SessionEnd> = {
  "game-exited": { kind: "over", message: english("console_ended_game_exited")!, clean: true },
  "host-ended": { kind: "over", message: english("console_ended_host_ended")!, clean: true },
  "host-error": over("ended_host_error"),
  lost: { kind: "lost" },
  "access-expired": over("reject_access_expired"),
  "setup-failed": { kind: "over", message: HEARD },
  "taken-over": { kind: "over", message: HEARD },
  "host-power": over("reject_host_power"),
  "profile-locked": { kind: "locked", host: HOST },
};

test("the page's classes are core's bytes", () => {
  for (const [name, byte] of Object.entries(CLASS)) assert.equal(byte, classes[name.toLowerCase().replaceAll("_", "-")], name);
});

test("every shared class case a close can reach the page as", () => {
  const heard = class_cases.filter((c) => c.reject !== null || !UNHEARD.includes(c.reason));
  assert.ok(heard.length > 0);
  for (const c of heard) {
    // A typed close arrives as the host's `Refused` under its own code, before the carrier's.
    const code = c.reject === null ? CODE[c.reason] : 0x60;
    const want = END[c.expect === "rejected" ? c.reject! : c.expect];
    assert.ok(code !== undefined && want, `${c.name}: not known here`);
    // With text on every close: only a typed one's is a sentence for the player.
    const close = { code, cls: classes[c.expect]!, token: c.reject ?? "", said: HEARD, streamed: true, host: HOST };
    assert.deepEqual(sessionEnd(close), want, c.name);
  }
});

test("a dial that never streamed has no link to lose and no stream to end", () => {
  const close = { code: -1, cls: CLASS.LOST as number, token: "", said: "", streamed: false, host: HOST };
  assert.deepEqual(sessionEnd(close), over("ended_lost"));
  assert.deepEqual(sessionEnd({ ...close, code: NEVER_OPENED }), { kind: "unopened" });
  assert.deepEqual(sessionEnd({ ...close, code: NEVER_OPENED, streamed: true }), { kind: "lost" });
  assert.deepEqual(sessionEnd({ ...close, code: 0x73, token: "path-shrank" }), over("ended_closed"));
  for (const [code, cls] of [[0x52, CLASS.GAME_EXITED], [0, CLASS.HOST_ENDED], [0x70, CLASS.HOST_ERROR]] as const) {
    assert.deepEqual(sessionEnd({ ...close, code, cls }), over("ended_closed"), `code ${code}`);
  }
});

test("a close that ends the pairing or wants an unlock is no sentence", () => {
  const close = { code: 0x64, cls: classes.rejected!, token: "denied", said: HEARD, streamed: true, host: HOST };
  assert.deepEqual(sessionEnd(close), { kind: "denied" });
  const locked = { ...close, code: 0x74, token: "profile-locked" };
  assert.deepEqual(sessionEnd(locked), { kind: "locked", host: HOST });
  assert.deepEqual(sessionEnd({ ...locked, host: null }), { kind: "over", message: HEARD }, "no host to prompt for");
});
