//! The sentences the page shows, as messages. An answer carries the message's English and names
//! the message, so the page words it in its own language and a page too old to know it reads the
//! English.

use axum::http::{HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};

/// Names the message a plain-text answer says. `packages/stream/src/pf-connect.ts` reads it.
pub const MESSAGE: HeaderName = HeaderName::from_static("x-punktfunk-message");

/// The English of message `id`. The server never picks a language, so it reads English.
pub fn english(id: &str) -> String {
    pf_l10n::get(id).map_or_else(|| id.to_owned(), |m| m.text().into_owned())
}

/// A plain-text answer the page shows as said.
pub fn say(status: StatusCode, id: &'static str) -> Response {
    (status, [(MESSAGE, id)], english(id)).into_response()
}

/// A refusal on the bridge's WebSocket: a close code of the private range (4000 to 4999) and its
/// message. `packages/stream/src/carrier/ws.ts` words the same codes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Refusal(pub u16, pub &'static str);

pub const PASS_UNKNOWN: Refusal = Refusal(4001, "browser_server_pass_unknown");
pub const PAIRING_OVER: Refusal = Refusal(4002, "browser_server_pairing_over");
pub const STREAMS_FULL: Refusal = Refusal(4003, "browser_server_streams_full");
pub const PAIRING_FULL: Refusal = Refusal(4004, "browser_server_pairing_full");
pub const PAIRING_HERE: Refusal = Refusal(4005, "browser_server_pairing_here");
pub const PAIRING_HOURLY: Refusal = Refusal(4006, "browser_server_pairing_hourly");

impl Refusal {
    /// The close code and its reason: the English, which fits a close frame's 123 bytes.
    pub fn close(self) -> (u16, String) {
        (self.0, english(self.1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every message id the server names is in the catalog it pins, and the page words each
    /// bridge refusal by the server's code.
    #[test]
    fn every_id_is_a_message_and_the_page_knows_each_code() {
        let src = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
        // The server's own ids, and the three it shares with the page.
        let mut ids = vec![
            "browser_plane_off",
            "browser_not_paired_host",
            "browser_too_many",
        ];
        let texts: Vec<String> = std::fs::read_dir(src)
            .unwrap()
            .map(|f| std::fs::read_to_string(f.unwrap().path()).unwrap_or_default())
            .collect();
        for text in &texts {
            let own = text.split('"').filter(|s| s.starts_with("browser_server_"));
            ids.extend(own.filter(|s| !s.ends_with('_')));
        }
        assert!(ids.len() > 15, "{ids:?}");
        for id in ids {
            assert!(pf_l10n::get(id).is_some(), "{id} is not a message");
        }
        let ws = include_str!("../../packages/stream/src/carrier/ws.ts");
        for r in [
            PASS_UNKNOWN,
            PAIRING_OVER,
            STREAMS_FULL,
            PAIRING_FULL,
            PAIRING_HERE,
            PAIRING_HOURLY,
        ] {
            assert!(
                ws.contains(&format!("{}: \"{}\"", r.0, r.1)),
                "ws.ts lacks {r:?}"
            );
            assert!(r.close().1.len() <= 123, "{r:?}");
        }
    }
}
