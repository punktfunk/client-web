// What a session's close leaves the player with. Core says what the close means
// (`_pf_close_class`); this adds what only the page knows and the sentence each class shows.

import type { Host } from "./host.ts";
import { words } from "./words.ts";

/** A carrier that never opened: no host was heard at all. */
export const NEVER_OPENED = -2;

/** Core's end classes that the page tells apart (`punktfunk_core::client::PunktfunkEndClass`), as
 *  `_pf_close_class` gives them. */
export const CLASS = { GAME_EXITED: 2, HOST_ENDED: 3, HOST_ERROR: 4, LOST: 5, ACCESS_EXPIRED: 6 } as const;

/** One close, as the engine hears it. */
export interface Close {
  /** The host's code, or below 0 when the carrier failed. */
  code: number;
  /** Core's class for `code`. */
  cls: number;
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
  /** Over, in this sentence. `clean`: nothing failed. */
  | { kind: "over"; message: string; clean?: true };

/** What `close` means for the session it ended. A dial that never streamed has no link to lose and
 *  no stream to end: it shows what the host said, whatever the class. */
export function sessionEnd({ code, cls, token, said, streamed, host }: Close): SessionEnd {
  if (streamed && cls === CLASS.LOST) return { kind: "lost" };
  if (code === NEVER_OPENED) return { kind: "unopened" };
  if (token === "profile-locked" && host) return { kind: "locked", host };
  if (token === "denied") return { kind: "denied" };
  if (token === "host-power") return { kind: "over", message: words.reject_host_power() };
  if (cls === CLASS.ACCESS_EXPIRED) return { kind: "over", message: words.reject_access_expired() };
  // Before `said`: a close with no name carries the host's note for its log, never a sentence.
  if (streamed && cls === CLASS.GAME_EXITED) return { kind: "over", message: words.console_ended_game_exited(), clean: true };
  if (streamed && cls === CLASS.HOST_ENDED) return { kind: "over", message: words.console_ended_host_ended(), clean: true };
  if (streamed && cls === CLASS.HOST_ERROR) return { kind: "over", message: words.ended_host_error() };
  return { kind: "over", message: said || ended(code) };
}

/** A connection that ended with no words: lost on the way, or closed by the host. */
export const ended = (code: number): string => (code < 0 ? words.ended_lost() : words.ended_closed());
