//! Core's wire vocabulary as the page reads it. The page compares a close by core's token, never
//! by its number, and words a refusal by the message `reject_<token>`. It names a pad's kind by
//! core's name, and core gives the byte the wire carries. Each frame a host may send that the
//! page skips is listed in [`NOT_READ`].

use punktfunk_core::config::GamepadPref;
#[cfg(test)]
use punktfunk_core::quic::v2::registry as reg;
use punktfunk_core::quic::{PATH_SHRANK_CLOSE_CODE, QUIT_CLOSE_CODE};
use punktfunk_core::reject::RejectReason;

/// Core's stable token for close `code`: a refusal's [`RejectReason::as_str`], `quit` and
/// `path-shrank` for the two stream codes, empty for a code core does not name.
fn close_token(code: u32) -> &'static str {
    match code {
        QUIT_CLOSE_CODE => "quit",
        PATH_SHRANK_CLOSE_CODE => "path-shrank",
        _ => RejectReason::from_close_code(code).map_or("", RejectReason::as_str),
    }
}

/// Where the bytes of `code`'s token start. They are static, so the pointer stays valid.
#[unsafe(no_mangle)]
pub extern "C" fn pf_close_token_ptr(code: u32) -> *const u8 {
    close_token(code).as_ptr()
}

/// How many bytes `code`'s token has; `0` for a code core does not name.
#[unsafe(no_mangle)]
pub extern "C" fn pf_close_token_len(code: u32) -> u32 {
    close_token(code).len() as u32
}

/// The close a player's quit sends: the host ends the title and drops its display at once.
#[unsafe(no_mangle)]
pub extern "C" fn pf_quit_close_code() -> u32 {
    QUIT_CLOSE_CODE
}

/// The wire byte of the pad kind core calls `name` ([`GamepadPref::from_name`]); Xbox 360, which
/// every game reads, for a name core does not know.
fn pad_byte(name: &str) -> u8 {
    GamepadPref::from_name(name)
        .unwrap_or(GamepadPref::Xbox360)
        .to_u8()
}

/// [`pad_byte`] of the name `len` bytes at `ptr`: what `pf_gamepad_arrival` and the console's
/// `pref` take.
///
/// # Safety
/// `ptr` must point to `len` readable bytes for this call, or be null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pf_pad_kind(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        return u32::from(pad_byte(""));
    }
    // SAFETY: the caller guarantees `len` readable bytes at `ptr` for this call.
    let name = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    u32::from(pad_byte(std::str::from_utf8(name).unwrap_or_default()))
}

/// The frames a host may send a client that `session::on_frame` skips, each under its reason.
/// Only the test reads it: the dispatch skips a frame by having no arm for it.
#[cfg(test)]
const NOT_READ: &[u64] = &[
    // Sent to a client certificate, and the page has none.
    reg::MSG_ROLLOVER,
    // The `ServerHello` carries the first; later ones follow features the page does not offer.
    reg::MSG_STREAM_CONFIG,
    // Sent only under `FEATURE_AUDIO_EPOCH`, which the page does not offer.
    reg::MSG_AUDIO_CONFIG,
    // Sent only under `FEATURE_SCREENS`: the page shows one screen.
    reg::MSG_SCREEN_LAYOUT,
    // The answer to a probe request, which the page never sends.
    reg::MSG_PROBE_RESULT,
    // The page has no line for a session the host muted.
    reg::MSG_AUDIO_STATE,
    // The page does not say which player a pad is.
    reg::MSG_PAD_SLOTS,
    // The host changes the shard size only on its UDP plane, never over WebTransport.
    reg::MSG_SHARD_PAYLOAD_CHANGED,
    // The answer to a clock probe, which the page never sends.
    reg::MSG_CLOCK_ECHO,
    // The page has no start line yet.
    reg::MSG_START_STATUS,
    // Sent only under `FEATURE_LIVE_CAPS`, which the page does not offer.
    reg::MSG_SESSION_CAPS,
    // Sent only under `FEATURE_HOST_DECIDES`, which the page does not offer.
    reg::MSG_RATE_LINE,
    // The page never turns the shared clipboard on.
    reg::MSG_CLIP_STATE,
    reg::MSG_CLIP_OFFER,
    reg::MSG_CLIP_FETCH,
    reg::MSG_CLIP_FETCH_HDR,
    // Sent only under `FEATURE_PAD_WRITES`, which the page does not offer.
    reg::MSG_PAD_FEATURE,
];

#[cfg(test)]
mod tests {
    use super::*;
    use reg::{frames_read_in, Reader, FRAMES};

    #[test]
    fn every_close_core_names_reads_as_its_token() {
        for &r in RejectReason::ALL {
            let token = close_token(r.close_code());
            assert_eq!(RejectReason::from_token(token), Some(r), "{r:?}");
        }
        assert_eq!(close_token(QUIT_CLOSE_CODE), "quit");
        assert_eq!(close_token(PATH_SHRANK_CLOSE_CODE), "path-shrank");
        assert_eq!(close_token(0), "");
        assert_eq!(close_token(u32::MAX), "");
    }

    #[test]
    fn a_pad_name_reads_as_its_kind_byte() {
        for &(name, byte) in &[
            ("xbox360", 1),
            ("dualsense", 2),
            ("xboxone", 3),
            ("dualshock4", 4),
            ("steamcontroller", 5),
            ("steamdeck", 6),
            ("dualsenseedge", 7),
            ("switchpro", 8),
        ] {
            assert_eq!(pad_byte(name), byte, "{name}");
        }
        assert_eq!(pad_byte("a pad from a newer page"), 1, "Xbox 360");
    }

    /// Every frame core's table says a client reads is read by the page's dispatch or listed in
    /// [`NOT_READ`], and none is both.
    #[test]
    fn the_page_reads_or_lists_every_frame_a_host_sends() {
        let read = frames_read_in(include_str!("session.rs"));
        for &(name, ty, _, reader) in FRAMES {
            let skipped = NOT_READ.contains(&ty);
            assert!(!(read.contains(&ty) && skipped), "{name}: read and listed");
            assert_eq!(
                read.contains(&ty) || skipped,
                matches!(reader, Reader::Client | Reader::Both),
                "{name}: the table says {reader:?}"
            );
        }
    }
}
