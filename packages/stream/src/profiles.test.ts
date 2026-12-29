// The twin of `pf_client_core::profiles`: the same cases its own tests pin, so a browser picks,
// wakes and waits the way every native client does.

import { test } from "node:test";
import assert from "node:assert/strict";
import { api } from "@punktfunk/host/core";
import { Schema } from "effect";
import { initials, pickOf, pickerDecision, profileNote, seatGate, seatUse, type ProfileRow } from "./profiles.ts";
import { useEnglish } from "./words.testing.ts";

useEnglish();

const row = (id: string, display_name: string, more: Partial<ProfileRow> = {}): ProfileRow => ({ id, display_name, ...more });
const MIA = row("a1", "Mia");
const KID = row("b2", "Kid", { seat: { state: "stopped" } });

test("a box without profiles sends none, or the link's", () => {
  assert.deepEqual(pickerDecision(null, null), { picker: false, remember: null });
  assert.deepEqual(pickerDecision(null, null, "Kid"), { picker: false, send: "Kid", remember: null });
});

test("a pick carries the picture only when there is one", () => {
  assert.equal(pickOf(row("a1", "Mia", { avatar: "/api/v1/profiles/a1/avatar?v=1" })).avatar, "/api/v1/profiles/a1/avatar?v=1");
  assert.equal("avatar" in pickOf(row("a1", "Mia", { avatar: null })), false);
});

test("one profile plays without asking; a saved one still listed plays", () => {
  assert.deepEqual(pickerDecision([MIA], null), { picker: false, send: "a1", remember: null });
  const saved = { id: "b2", display_name: "Kiddo", remember: true };
  assert.deepEqual(pickerDecision([MIA, KID], saved), {
    picker: false,
    send: "b2",
    remember: { id: "b2", display_name: "Kid", remember: true },
  });
});

test("a link wins by id or name, and asks when it names nobody", () => {
  assert.equal(pickerDecision([MIA, KID], null, "kid").send, "b2");
  assert.equal(pickerDecision([MIA, KID], null, "a1").send, "a1");
  assert.deepEqual(pickerDecision([MIA, KID], null, "Ghost"), { picker: true, remember: null });
});

test("a device's old seat plays as its profile; otherwise the picker asks, naming a gone pick", () => {
  const legacy = row("c3", "Desk", { legacy_seat: true });
  assert.deepEqual(pickerDecision([MIA, legacy], null), {
    picker: false,
    send: "c3",
    remember: { id: "c3", display_name: "Desk" },
  });
  assert.deepEqual(pickerDecision([MIA, KID], { id: "zz", display_name: "Old" }), {
    picker: true,
    gone: "Old",
    remember: null,
  });
  assert.deepEqual(pickerDecision([MIA, KID], null), { picker: true, remember: null });
});

test("the seat decides: dial, wake, wait or refuse", () => {
  assert.deepEqual(seatGate(MIA), { kind: "dial" });
  assert.deepEqual(seatGate(KID), { kind: "wake" });
  assert.deepEqual(seatGate(row("x", "X", { seat: { state: "starting", detail: "Signing in…" } })), {
    kind: "wait",
    detail: "Signing in…",
  });
  assert.deepEqual(seatGate(row("x", "X", { seat: { state: "unavailable" } })), {
    kind: "refuse",
    line: "That profile can't play on this host right now.",
  });
  for (const state of ["ready", "occupied", "from-a-newer-host"]) {
    assert.deepEqual(seatGate(row("x", "X", { seat: { state } })), { kind: "dial" }, state);
  }
});

test("a stopped seat that needs an unlock dials: the unlock starts it", () => {
  for (const unlock of ["pin", "pin_key", "password", "key", "passkey"]) {
    assert.deepEqual(seatGate(row("x", "X", { unlock, seat: { state: "stopped" } })), { kind: "dial" }, unlock);
  }
  assert.deepEqual(seatGate(row("x", "X", { unlock: "none", seat: { state: "stopped" } })), { kind: "wake" });
  // Any other state decides as without a lock.
  assert.deepEqual(seatGate(row("x", "X", { unlock: "pin", seat: { state: "starting" } })), { kind: "wait" });
});

test("a seat line the host names by id reads in the page's words, else as the host sent it", () => {
  const starting = (seat: object) => row("x", "X", { seat: { state: "starting", detail: "The host's English", ...seat } });
  const named = starting({ detail_id: "seatline_stage_host_try", detail_params: { attempt: "2", total: "3" } });
  assert.equal(profileNote(named), "Starting Punktfunk on the seat (try 2 of 3)…");
  assert.deepEqual(seatGate(named), { kind: "wait", detail: "Starting Punktfunk on the seat (try 2 of 3)…" });
  assert.equal(profileNote(starting({ detail_id: "seatline_from_a_newer_host" })), "The host's English");
  assert.equal(profileNote(starting({ detail_id: "seatline_sign_in_once" })), "The host's English", "a value it needs is missing");
});

test("a card says what its seat is doing", () => {
  assert.equal(profileNote(MIA), undefined);
  assert.equal(profileNote(row("x", "X", { seat: { state: "occupied", occupant: "Pixel" } })), "In use by Pixel");
  assert.equal(profileNote(row("x", "X", { seat: { state: "starting" } })), "Getting ready…");
  assert.equal(profileNote(row("x", "X", { seat: { state: "ready", steam_sign_in: true } })), "Sign in to Steam on the first stream");
  assert.equal(initials("mia van  der berg"), "MV");
});

// The five example profiles every client's takeover rule is held to.
const taking = (id: string, name: string, state: string, by: string, last: number | null, may: boolean, occupant?: string) =>
  row(id, name, { seat: { state, ...(occupant ? { occupant } : {}), in_use: { by, last_used_s: last, may_take: may } } });
const MOVES = "The game keeps running and moves to this device.";

test("the question, the card's last-used line and its state, on the five profiles", () => {
  const cases: [ProfileRow, string | undefined, object][] = [
    [
      taking("kid", "Kid", "occupied", "device", 720, true, "iPad"),
      "In use by iPad",
      { lastUsed: "Last used 12 min ago", ask: `iPad is playing as Kid. ${MOVES}` },
    ],
    [taking("kid", "Kid", "occupied", "device", null, true), "In use", { ask: `Another device is playing as Kid. ${MOVES}` }],
    [taking("kid", "Kid", "occupied", "device", 30, false, "iPad"), "In use by iPad", { lastUsed: "Last used just now" }],
    [
      taking("ben", "Ben", "ready", "desk", null, true),
      "Open at the host",
      { ask: "Ben's desktop is open at the host. Its monitors turn off while you play." },
    ],
    [taking("ben", "Ben", "ready", "desk", null, false), "Open at the host", {}],
  ];
  for (const [p, note, use] of cases) {
    assert.equal(profileNote(p), note);
    assert.deepEqual(seatUse(p), use);
  }
});

test("no in_use, or a user this page doesn't know, asks nothing", () => {
  assert.deepEqual(seatUse(MIA), {});
  assert.deepEqual(seatUse(KID), {});
  assert.deepEqual(seatUse(taking("x", "X", "occupied", "from-a-newer-host", null, true)), {});
  assert.deepEqual(seatUse(row("x", "X", { seat: { state: "occupied", in_use: {} } })), {});
});

test("the last-used line rounds down to minutes, hours and days", () => {
  const line = (s: number) => seatUse(taking("x", "X", "occupied", "device", s, false)).lastUsed;
  assert.equal(line(59), "Last used just now");
  assert.equal(line(60), "Last used 1 min ago");
  assert.equal(line(3599), "Last used 59 min ago");
  assert.equal(line(3600), "Last used 1 h ago");
  assert.equal(line(86_399), "Last used 23 h ago");
  assert.equal(line(172_800), "Last used 2 d ago");
});

test("the pinned SDK's decoder keeps in_use, which it does not name yet", () => {
  const sent = { kind: "desktop", state: "occupied", port: 9778, in_use: { by: "device", last_used_s: 1, may_take: true } };
  const seat = Schema.decodeUnknownSync(api.SeatPublic)(sent) as Record<string, unknown>;
  assert.deepEqual(seat["in_use"], sent.in_use);
});
