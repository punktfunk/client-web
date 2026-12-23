// What a session's close leaves the player with: the page's reading of core's
// `punktfunk_core::client::end_class`, which `session-end-vectors.json` pins for every client.

import type { Host } from "./host.ts";
import { words } from "./words.ts";

/** A carrier that never opened: no host was heard at all. */
export const NEVER_OPENED = -2;

/** One close, as the engine hears it. */
export interface Close {
  /** The host's code, or below 0 when the carrier failed. */
  code: number;
  /** Core's stable token for `code`, empty for a code core does not name. */
  token: string;
  /** The host's sentence, else core's for `token`; empty with neither. */
  said: string;
  /** A stream was up, or a redial of one was under way. */
  streamed: boolean;
  /** The host whose management API a prompt's dial would reuse, once there is one. */
  host: Host | null;
}

export type SessionEnd =
  /** The stream's link died: dialed again while the redial budget lasts. */
  | { kind: "lost" }
  /** The dial never opened. */
  | { kind: "unopened" }
  /** The profile wants its unlock, and a prompt can ask for it. */
  | { kind: "locked"; host: Host }
  /** The host does not know this device any more. */
  | { kind: "denied" }
  /** Over, in this sentence. */
  | { kind: "over"; message: string };

/** What `close` means for the session it ended. A named close is never a lost link, except a
 *  path too small for the stream, which a redial heals. */
export function sessionEnd({ code, token, said, streamed, host }: Close): SessionEnd {
  if (streamed && (code < 0 || token === "path-shrank")) return { kind: "lost" };
  if (code === NEVER_OPENED) return { kind: "unopened" };
  if (token === "profile-locked" && host) return { kind: "locked", host };
  if (token === "denied") return { kind: "denied" };
  if (token === "host-power") return { kind: "over", message: words.reject_host_power() };
  if (token === "access-expired") return { kind: "over", message: words.reject_access_expired() };
  return { kind: "over", message: said || ended(code) };
}

/** A connection that ended with no words: lost on the way, or closed by the host. */
export const ended = (code: number): string => (code < 0 ? words.ended_lost() : words.ended_closed());
