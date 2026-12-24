//! The unlock a prompt typed, held until the dial it was typed for sends it.
//!
//! An account password goes out only on a direct connection to the host: the page server's
//! bridge reads every frame it moves, and so may a proxy in front of it. On the bridge a held
//! password is wiped unsent. A locked profile's PIN opens that profile and nothing else, and
//! goes out on either.

use punktfunk_core::quic::v2::msg::{ProfileUnlock, Zeroizing};
use std::cell::RefCell;

struct Held {
    unlock: ProfileUnlock,
    /// The profile's PIN, not an account password.
    pin: bool,
}

thread_local! {
    static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
}

/// Hold `unlock` for the next `Hello`, wiping one still held. True when one is held now. `pin`
/// is the page's word that the profile asks for its PIN; a secret that is not 4 to 8 digits
/// counts as an account password all the same.
pub fn hold(unlock: Option<ProfileUnlock>, pin: bool) -> bool {
    let held = unlock.map(|unlock| {
        let secret = &unlock.secret;
        let pin = pin && (4..=8).contains(&secret.len()) && secret.iter().all(u8::is_ascii_digit);
        Held { unlock, pin }
    });
    HELD.with(|h| {
        *h.borrow_mut() = held;
        h.borrow().is_some()
    })
}

/// Wipe a held account password that would go out over the bridge. True when there was one.
pub fn drop_password() -> bool {
    HELD.with(|h| h.borrow_mut().take_if(|held| !held.pin).is_some())
}

/// Whether this session sends an unlock, for its `Hello` to announce. `direct`: its carrier
/// reaches the host itself.
pub fn follows(direct: bool) -> bool {
    if !direct {
        drop_password();
    }
    HELD.with(|h| h.borrow().is_some())
}

/// The held unlock as the frame that sends it, once. `None` with none held, and for an account
/// password when the carrier is not `direct`. The frame wipes as it drops.
pub fn take_frame(direct: bool) -> Option<Zeroizing<Vec<u8>>> {
    if !direct {
        drop_password();
    }
    HELD.with(|h| h.borrow_mut().take())
        .map(|held| held.unlock.encode())
}

#[cfg(test)]
mod tests {
    use super::*;
    use punktfunk_core::quic::v2::msg::{ENROLL_NONE, UNLOCK_PASSWORD};

    fn typed(secret: &str) -> Option<ProfileUnlock> {
        let secret = Zeroizing::new(secret.as_bytes().to_vec());
        ProfileUnlock::new(UNLOCK_PASSWORD, secret, false, ENROLL_NONE, Vec::new()).ok()
    }

    fn holds(frame: Option<Zeroizing<Vec<u8>>>, secret: &str) -> bool {
        frame.is_some_and(|f| f.windows(secret.len()).any(|w| w == secret.as_bytes()))
    }

    #[test]
    fn an_account_password_never_becomes_a_frame_on_the_bridge() {
        assert!(hold(typed("hunter2"), false));
        assert!(take_frame(false).is_none());
        assert!(take_frame(true).is_none(), "wiped, not kept for later");

        assert!(hold(typed("hunter2"), false));
        assert!(!follows(false), "the hello announces none");
        assert!(take_frame(true).is_none());

        assert!(hold(typed("hunter2"), false));
        assert!(drop_password());
        assert!(!drop_password());
        assert!(take_frame(true).is_none());
    }

    #[test]
    fn a_direct_session_sends_the_password_once() {
        hold(typed("hunter2"), false);
        assert!(follows(true));
        assert!(holds(take_frame(true), "hunter2"));
        assert!(take_frame(true).is_none());
    }

    #[test]
    fn a_pin_goes_out_on_either() {
        for direct in [false, true] {
            hold(typed("2468"), true);
            assert!(!drop_password());
            assert!(follows(direct));
            assert!(holds(take_frame(direct), "2468"));
        }
    }

    /// The page's word alone never sends a password: it has to look like a PIN too.
    #[test]
    fn a_password_called_a_pin_stays_off_the_bridge() {
        for secret in ["hunter2", "246", "246813579", "24 68"] {
            hold(typed(secret), true);
            assert!(take_frame(false).is_none(), "{secret}");
        }
        hold(typed("2468"), false);
        assert!(
            take_frame(false).is_none(),
            "digits the page calls a password"
        );
    }
}
