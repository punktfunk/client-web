// The JSON the page and the gamepad console exchange: `pf_console_ui::bridge`'s contract, which
// Android and Apple speak too. The shapes are serde's: an enum is externally tagged, so a unit
// variant is its name as a string and a struct variant is `{ Name: { …fields } }`.

import type { ProfilePick } from "./profiles.ts";
import type { ScreenTargets } from "./screens.ts";

/** `pf_console_push` kinds: `pf_console_ui::bridge::Push`, whose codes every host passes. */
export const CONSOLE_PUSH = {
  HOSTS: 0,
  PAIR: 1,
  WAKE: 2,
  NOTICE: 3,
  LIBRARY_BEGIN: 5,
  LIBRARY_PHASE: 6,
  LIBRARY_GAMES: 7,
  LIBRARY_RUNNING: 9,
  LIBRARY_STALE: 10,
  SETTINGS: 11,
  PRESETS: 12,
  KNOWN_HOSTS: 13,
  PADS: 14,
  NAVIGATE: 15,
  /** `{fp_hex, answer}`: `{Listed: rows}`, `"NoProfiles"` or `{Failed: why}`, for `FetchProfiles`. */
  PROFILES: 20,
  /** `{fp_hex, profile, answer}`: `{Listed: games}` or `{Failed: why}`, for `FetchHidden`. */
  HIDDEN: 21,
  /** `{fp_hex, profile, app_id, hidden, done, notice}`: what a `SetHidden` came to. */
  HIDE: 22,
  /** A JSON string: this device's code, which the console shows while a request waits. */
  DEVICE_CODE: 24,
  /** `{msg, refused, trust_rejected}`: the dial a `Launch` asked for failed. `refused` is the
   *  host's reason token (`"profile-locked"`) or `null`. */
  DIAL_END: 25,
  /** `{fp_hex, id, answer}`: `"Refused"` or `{Failed: why}`, for a `WakeProfile` that did not
   *  start its seat. */
  SEAT_WAKE: 26,
} as const;

/** `pf_console_state` bits. */
export const CONSOLE_STATE = {
  /** Off screen for a stream. */
  IN_STREAM: 1,
  /** A launch hold keeps it over the stream it dialled. */
  HOLDS_LAUNCH: 2,
  /** A field is open: printable keys are text. */
  EDITING: 4,
  /** Back here would leave it. */
  AT_ROOT: 8,
} as const;

/** A host as the console's Home draws it (`pf_console_ui::HostRow`). */
export interface ConsoleHostRow {
  /** The fingerprint when pinned, else `addr:port`. */
  key: string;
  id?: string | null;
  name: string;
  addr: string;
  port: number;
  fp_hex: string;
  paired: boolean;
  saved: boolean;
  online: boolean;
  mgmt_port: number;
  can_wake: boolean;
  /** Auto-wake is off: OK on a sleeping card dials without waking it. Absent wakes on OK. */
  auto_wake_off?: boolean;
  /** Last successful connect, UNIX seconds. */
  last_used: number | null;
  os: string;
  pin: null;
  bound_preset: null;
  running?: string;
  /** The title this device left running there: the host menu's Resume. */
  resume?: { id: string; title: string } | null;
  /** The pick saved for this host; the console applies it only while `remember` is set. */
  profile?: ProfilePick | null;
  /** The clipboard is shared with this host while streaming. */
  clipboard_sync?: boolean;
  /** `GET /display/targets` as the host sent it: the card's Screen section. `null` hides it. */
  screens?: ScreenTargets | null;
}

/** A title as the console's shelf draws it (`pf_console_ui::LibraryGame`). */
export interface ConsoleGame {
  id: string;
  title: string;
  store: string;
  launcher: boolean;
  icon: string;
  platform: string | null;
  developer?: string | null;
  year?: number | null;
  genres?: string[];
  description?: string | null;
  players?: number | null;
  /** Which pictures the host names: the console asks for a wide one or a logo only by it. */
  art?: { [kind in PictureKind | "portrait"]?: string | null };
  stats?: { last_played_unix_ms: number; play_time_ms: number; last_run_ms: number; launch_count: number } | null;
  first_seen_unix_ms?: number | null;
  running: boolean;
}

/** The art field that serves a picture the console asks for; a cover goes over unasked. */
export type PictureKind = "hero" | "header" | "logo";

/** A picture the console asks for, and what its place takes of it, px: the picture fills the first
 *  two of `size`, or a logo fits in them, and what lies past the last two, about its middle, is cut
 *  off. The console only copies a picture of that size. */
export interface PictureAsk {
  id: string;
  kind: PictureKind;
  size: [w: number, h: number, keepsW: number, keepsH: number];
}

/** `pf_client_core::console::OverlayAction`. */
export type ConsoleAction =
  | {
      Launch: {
        addr: string;
        port: number;
        fp_hex: string;
        /** A library id; `null` streams the desktop. */
        launch: string | null;
        title: string;
        preset: string | null;
        /** The profile to play as, which the console's own gate picked; `null` names none. */
        profile?: string | null;
        /** The console asked "Play on this device instead?" and its player said yes. */
        take_over?: boolean;
      };
    }
  | { CopyText: string }
  | "CancelConnect"
  | "ShowStream"
  | "Quit";

/** The command a push answers (`pf_console_ui::RequestKey`), copied verbatim from its `req`.
 *  The console drops a pairing, wake or library push under any other key. */
export interface ConsoleReq {
  host: string;
  epoch: number;
}

/** No command: work the page started on its own. */
export const NO_REQ: ConsoleReq = { host: "", epoch: 0 };

/** A command's `req`, or {@link NO_REQ} when it carries none. */
export function reqOf(body: Record<string, unknown>): ConsoleReq {
  const r = body["req"] as Partial<ConsoleReq> | undefined;
  return typeof r?.host === "string" && typeof r.epoch === "number" ? { host: r.host, epoch: r.epoch } : NO_REQ;
}

/** `pf_console_ui::ConsoleCmd`: a struct variant by name, or a unit one as a string. */
export type ConsoleCmd = string | Record<string, Record<string, unknown>>;

/** One haptic cue (`pf_console_ui::bridge::feel_json`). `motors` is the cue for a pad's two
 *  motors: each step starts `at` ms in, holds `ms`, and its levels are 0–1. */
export interface ConsoleFeel {
  cue: string;
  /** `pad`: the controller that acted. `body`: the device under a finger. */
  hands: "pad" | "body";
  motors: { at: number; ms: number; low: number; high: number }[];
}

/** One thing the console raised. */
export type ConsoleEvent =
  | { action: ConsoleAction }
  | { cmd: ConsoleCmd }
  | { feel: ConsoleFeel }
  | { editing: boolean }
  | { edit_text: { label: string; text: string; digits: boolean } | null }
  | { announce: string }
  /** The wide pictures and logos its pages wait for, the most wanted first. Each is asked for once,
   *  and again when a larger place waits by the time its answer comes. */
  | { pictures: PictureAsk[] }
  | { settings: Record<string, unknown> }
  /** Chars no face drew since the last report, each once: the page may hand faces back. */
  | { missing: string };
