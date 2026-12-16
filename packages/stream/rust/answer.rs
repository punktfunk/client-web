//! The host's answer to this page's `Hello`.

use punktfunk_core::quic::v2::hello::ServerHello;
use punktfunk_core::quic::v2::msg::V2Message;

/// The `ServerHello` in `body`, or why the page does not take it: unreadable, or outside what
/// the page offered, `video_codecs` being its `Hello::video_codecs`. The decoder and every buffer
/// are sized from the answer, so one outside the offer ends the dial, as core's does.
pub fn take(body: &[u8], video_codecs: u8) -> Result<ServerHello, String> {
    let server = ServerHello::from_body(body).map_err(|e| format!("{e:?}"))?;
    if !server.within_offer(video_codecs) {
        let w = &server.welcome;
        return Err(format!(
            "outside the offer: {:?}, picture {:?}, codec {} of {video_codecs}",
            w.mode,
            server.picture,
            w.codec.as_str()
        ));
    }
    Ok(server)
}

#[cfg(test)]
mod tests {
    use super::*;
    use punktfunk_core::quic::v2::field::Fields;
    use punktfunk_core::quic::Codec;

    /// An answer in `codec` at `width`, as a host sends it.
    fn answer(codec: Codec, width: u32) -> Vec<u8> {
        let mut s = ServerHello::from_body(&Fields::new().bytes(1, &[7; 16]).into_body()).unwrap();
        s.welcome.codec = codec;
        s.welcome.mode.width = width;
        s.fields().into_body()
    }

    #[test]
    fn an_answer_outside_the_offer_is_not_taken() {
        assert!(take(&answer(Codec::H264, 1920), Codec::H264.bit()).is_ok());
        assert!(
            take(&answer(Codec::H265, 1920), Codec::H264.bit()).is_err(),
            "a codec never offered"
        );
        assert!(
            take(&answer(Codec::H264, 16_385), Codec::H264.bit()).is_err(),
            "wider than any client takes"
        );
        assert!(take(&[0xff], Codec::H264.bit()).is_err(), "unreadable");
    }
}
