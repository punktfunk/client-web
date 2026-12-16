//! Core's wire vocabulary as the page reads it. The page compares a close by core's token, never
//! by its number, and words a refusal by the message `reject_<token>`.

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
