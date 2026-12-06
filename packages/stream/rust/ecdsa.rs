//! Device signatures, in the shapes the browser and the host disagree about.
//!
//! WebCrypto's `ECDSA` produces and consumes raw `r || s`, one coordinate size each. Everything
//! on the host side — `aws-lc-rs`, rcgen, X.509 — speaks ASN.1 DER. Neither will take the
//! other's, so one side has to convert, and doing it here rather than in JavaScript keeps it in
//! one place with tests around it. ML-DSA-87 has one encoding, which both sides share.

/// The length of an ML-DSA-87 signature, FIPS 204.
const MLDSA87_SIGNATURE: usize = 4627;

/// What the host takes for one WebCrypto signature: ECDSA P-256 (64 bytes raw) or P-384 (96) as
/// DER, ML-DSA-87 as it is. `None` for any other length: no key this browser makes signs one.
pub fn wire_signature(raw: &[u8]) -> Option<Vec<u8>> {
    match raw.len() {
        64 | 96 => Some(raw_to_der(raw)),
        MLDSA87_SIGNATURE => Some(raw.to_vec()),
        _ => None,
    }
}

/// Wrap a raw `r || s` signature as `SEQUENCE { INTEGER r, INTEGER s }`.
///
/// DER integers are signed and minimal, so a value with a high top bit gains a leading zero and
/// leading zero bytes are dropped. Getting that wrong yields a signature that parses on some
/// verifiers and not others, which is the worst possible failure.
fn raw_to_der(raw: &[u8]) -> Vec<u8> {
    let (r, s) = raw.split_at(raw.len() / 2);
    let (r, s) = (der_int(r), der_int(s));
    let body = r.len() + s.len();
    let mut out = Vec::with_capacity(body + 2);
    out.push(0x30);
    out.push(body as u8); // A P-384 pair is at most 102 bytes: never the long form.
    out.extend_from_slice(&r);
    out.extend_from_slice(&s);
    out
}

/// One `INTEGER`, minimally encoded and never negative.
fn der_int(v: &[u8]) -> Vec<u8> {
    let v = &v[v.iter().take_while(|b| **b == 0).count()..];
    let mut out = Vec::with_capacity(v.len() + 3);
    out.push(0x02);
    if v.is_empty() {
        out.push(1);
        out.push(0);
        return out;
    }
    out.push((v.len() + usize::from(v[0] & 0x80 != 0)) as u8);
    if v[0] & 0x80 != 0 {
        out.push(0);
    }
    out.extend_from_slice(v);
    out
}

/// Unwrap a DER signature to the raw `r || s` WebCrypto wants, `size` bytes a coordinate, or
/// `None` if it is not one.
///
/// The browser never needs this — it only ever signs — but a round trip is what actually proves
/// the encoder above, so it stays for the tests.
///
/// Strict: a trailing byte, a long-form length or an over-long integer is a refusal, not
/// something to read past. This parses input from the network.
#[cfg_attr(not(test), allow(dead_code))]
pub fn der_to_raw(der: &[u8], size: usize) -> Option<Vec<u8>> {
    let body = der.strip_prefix(&[0x30])?;
    let (len, body) = body.split_first()?;
    if usize::from(*len) != body.len() || *len & 0x80 != 0 {
        return None;
    }
    let (r, body) = take_int(body, size)?;
    let (s, rest) = take_int(body, size)?;
    if !rest.is_empty() {
        return None;
    }
    let mut out = vec![0u8; 2 * size];
    out[size - r.len()..size].copy_from_slice(r);
    out[2 * size - s.len()..].copy_from_slice(s);
    Some(out)
}

/// One `INTEGER`, returned without its sign padding, and only if it fits `size` bytes.
#[cfg_attr(not(test), allow(dead_code))]
fn take_int(b: &[u8], size: usize) -> Option<(&[u8], &[u8])> {
    let b = b.strip_prefix(&[0x02])?;
    let (len, b) = b.split_first()?;
    let (v, rest) = b.split_at_checked(usize::from(*len))?;
    let v = &v[v.iter().take_while(|x| **x == 0).count()..];
    (v.len() <= size).then_some((v, rest))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every coordinate shape the two encodings differ on: a high top bit needs a pad, leading
    /// zeros must not survive, and zero itself is one byte.
    #[test]
    fn the_two_shapes_round_trip() {
        for size in [32, 48] {
            let cases: [Vec<u8>; 5] = [
                vec![0x11; 2 * size],
                vec![0xff; 2 * size], // both halves need a sign pad
                (0..2 * size)
                    .map(|i| if i < size { 0 } else { 0x7f })
                    .collect(), // r is zero
                (0..2 * size).map(|i| u8::try_from(i).unwrap()).collect(), // r starts 0x00
                vec![0; 2 * size],
            ];
            for raw in cases {
                let der = wire_signature(&raw).unwrap();
                assert_eq!(der[0], 0x30, "SEQUENCE");
                assert_eq!(usize::from(der[1]), der.len() - 2, "length covers the body");
                assert_eq!(der_to_raw(&der, size), Some(raw.clone()), "{raw:?}");
            }
        }
    }

    /// ECDSA crosses as DER, ML-DSA-87 as it is, and no other length crosses at all.
    #[test]
    fn each_key_s_signature_has_its_wire_shape() {
        let mldsa = vec![0x11; MLDSA87_SIGNATURE];
        assert_eq!(wire_signature(&mldsa), Some(mldsa));
        for len in [0, 63, 65, 132, MLDSA87_SIGNATURE - 1] {
            assert!(wire_signature(&vec![0x11; len]).is_none(), "{len}");
        }
    }

    /// A signature arrives over the network, so a malformed one has to be refused rather than
    /// read past.
    #[test]
    fn malformed_der_is_refused() {
        let good = raw_to_der(&[0x11; 64]);
        assert!(der_to_raw(&[], 32).is_none());
        assert!(
            der_to_raw(&good[..good.len() - 1], 32).is_none(),
            "truncated"
        );
        let mut long = good.clone();
        long.push(0);
        assert!(der_to_raw(&long, 32).is_none(), "trailing byte");
        let mut wrong_tag = good.clone();
        wrong_tag[0] = 0x31;
        assert!(der_to_raw(&wrong_tag, 32).is_none());
        // 33 payload bytes is longer than a P-256 coordinate: a different curve, or a lie.
        let mut wide = vec![0x30, 0x46, 0x02, 0x21];
        wide.extend_from_slice(&[0x7f; 33]);
        wide.extend_from_slice(&[0x02, 0x21]);
        wide.extend_from_slice(&[0x7f; 33]);
        assert!(der_to_raw(&wide, 32).is_none());
        assert!(
            der_to_raw(&wide, 48).is_some(),
            "a P-384 coordinate holds 33 bytes"
        );
    }
}
