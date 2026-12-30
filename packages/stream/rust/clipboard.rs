//! The shared clipboard's frames. `src/clipboard.ts` owns the browser's clipboard and the
//! streams; this owns the bytes that open them.
//!
//! An offer names formats and no bytes. The other side opens a transfer stream per format it
//! wants: the stream's type, a [`ClipFetch`], then the answer's [`ClipFetchHdr`] and the bytes.

use punktfunk_core::quic::v2::field::{get_varint, put_varint, split_frame};
use punktfunk_core::quic::v2::msg::{decode, V2Message};
use punktfunk_core::quic::v2::registry as reg;
use punktfunk_core::quic::{
    ClipFetch, ClipFetchHdr, ClipKind, ClipOffer, CLIP_FETCH_OK, CLIP_FETCH_UNAVAILABLE,
    CLIP_FILE_INDEX_NONE,
};

/// The formats the page shares. A format is its index here, and an offer the mask of those bits.
/// `TYPES` in `src/clipboard.ts` is the same list by the browser's names.
const MIMES: [&str; 3] = ["text/plain;charset=utf-8", "text/html", "image/png"];

/// What a side that shares nothing names: no format of [`MIMES`].
const NO_KIND: u32 = u32::MAX;

/// The formats of the host's `offer` the page can place.
pub fn mask_of(offer: &ClipOffer) -> u32 {
    MIMES
        .iter()
        .enumerate()
        .filter(|(_, m)| offer.kinds.iter().any(|k| k.mime == **m))
        .fold(0, |mask, (i, _)| mask | 1 << i)
}

/// The page's offer `seq` of the formats in `mask`.
pub fn offer_of(seq: u32, mask: u32) -> ClipOffer {
    let kinds = MIMES
        .iter()
        .enumerate()
        .filter(|(i, _)| mask & 1 << i != 0)
        .map(|(_, m)| ClipKind {
            mime: (*m).into(),
            size_hint: 0,
        });
    ClipOffer {
        seq,
        kinds: kinds.collect(),
    }
}

/// The start of a stream that asks for format `kind` of the host's offer `seq`.
fn ask(seq: u32, kind: u32) -> Vec<u8> {
    let mut out = Vec::new();
    put_varint(&mut out, reg::STREAM_TRANSFER);
    let mime = MIMES.get(kind as usize).copied().unwrap_or_default();
    let fetch = ClipFetch {
        seq,
        file_index: CLIP_FILE_INDEX_NONE,
        mime: mime.into(),
    };
    out.extend(fetch.encode_v2());
    out
}

/// The answer to the host's ask: `size` bytes follow, or nothing does when it is negative.
fn answer(size: i32) -> Vec<u8> {
    let hdr = match u64::try_from(size) {
        Ok(total_size) => ClipFetchHdr {
            status: CLIP_FETCH_OK,
            total_size,
        },
        Err(_) => ClipFetchHdr {
            status: CLIP_FETCH_UNAVAILABLE,
            total_size: 0,
        },
    };
    hdr.encode_v2()
}

/// What opens a transfer stream, as two numbers, and the bytes it took.
type Head = ([u32; 2], usize);

/// The host's ask at the start of a stream it opened: its `seq` and format. `None` until
/// `bytes` hold all of it, an error for a stream that asks for anything else.
fn asked(bytes: &[u8]) -> Result<Option<Head>, ()> {
    let Some((ty, n)) = get_varint(bytes) else {
        return Ok(None);
    };
    if ty != reg::STREAM_TRANSFER {
        return Err(());
    }
    let Some((ty, body, used)) = split_frame(&bytes[n..], reg::max_body).map_err(drop)? else {
        return Ok(None);
    };
    let fetch = decode::<ClipFetch>(ty, body).map_err(drop)?;
    let kind = MIMES.iter().position(|m| *m == fetch.mime);
    let whole = fetch.file_index == CLIP_FILE_INDEX_NONE;
    let kind = kind.filter(|_| whole).map_or(NO_KIND, |i| i as u32);
    Ok(Some(([fetch.seq, kind], n + used)))
}

/// The host's answer to the page's ask: whether bytes follow (`1`) and how many it named, `0`
/// for unknown.
fn answered(bytes: &[u8]) -> Result<Option<Head>, ()> {
    let Some((ty, body, used)) = split_frame(bytes, reg::max_body).map_err(drop)? else {
        return Ok(None);
    };
    let hdr = decode::<ClipFetchHdr>(ty, body).map_err(drop)?;
    let size = u32::try_from(hdr.total_size).unwrap_or(u32::MAX);
    let ok = u32::from(hdr.status == CLIP_FETCH_OK);
    Ok(Some(([ok, size], used)))
}

/// Write [`ask`] to `out`, which has room for `cap` bytes. Returns its length.
///
/// # Safety
/// `out` is `cap` writable bytes, valid for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pf_clip_ask(seq: u32, kind: u32, out: *mut u8, cap: u32) -> u32 {
    // SAFETY: the caller guarantees `cap` writable bytes at `out` for this call.
    unsafe { put(&ask(seq, kind), out, cap) }
}

/// Write [`answer`] to `out`, as [`pf_clip_ask`] does.
///
/// # Safety
/// As [`pf_clip_ask`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pf_clip_answer(size: i32, out: *mut u8, cap: u32) -> u32 {
    // SAFETY: the caller guarantees `cap` writable bytes at `out` for this call.
    unsafe { put(&answer(size), out, cap) }
}

/// Read the head of a transfer stream from its first `len` bytes: the host's [`asked`] when
/// `ask` is non-zero, else its [`answered`]. The two numbers go to `out`. Returns the bytes the
/// head took, `0` while it is not whole, and `-1` for a stream this page does not serve.
///
/// # Safety
/// `ptr` is `len` readable bytes and `out` two writable, aligned `u32`s, valid for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pf_clip_head(ptr: *const u8, len: u32, ask: u32, out: *mut u32) -> i32 {
    if ptr.is_null() || out.is_null() {
        return -1;
    }
    // SAFETY: the caller guarantees `len` readable bytes at `ptr`; nothing outlives the call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    let head = if ask != 0 {
        asked(bytes)
    } else {
        answered(bytes)
    };
    match head {
        Ok(Some((said, used))) => {
            // SAFETY: the caller guarantees two aligned `u32`s at `out`.
            unsafe { out.cast::<[u32; 2]>().write(said) };
            used as i32
        }
        Ok(None) => 0,
        Err(()) => -1,
    }
}

/// Copy `bytes` to `out` when they fit in `cap`, and return their length, else 0.
///
/// # Safety
/// `out` is `cap` writable bytes, valid for the call.
unsafe fn put(bytes: &[u8], out: *mut u8, cap: u32) -> u32 {
    if out.is_null() || bytes.len() > cap as usize {
        return 0;
    }
    // SAFETY: the length was just held against `cap`, which the caller guarantees at `out`.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    bytes.len() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The host's mimes and the page's bits, both ways, and a format the page can't place.
    #[test]
    fn an_offer_crosses_as_a_mask() {
        let offer = offer_of(7, 0b101);
        let mimes: Vec<_> = offer.kinds.iter().map(|k| k.mime.as_str()).collect();
        assert_eq!(mimes, ["text/plain;charset=utf-8", "image/png"]);
        assert_eq!((offer.seq, mask_of(&offer)), (7, 0b101));
        let files = ClipOffer {
            seq: 8,
            kinds: vec![ClipKind {
                mime: "application/x-punktfunk-files".into(),
                size_hint: 0,
            }],
        };
        assert_eq!(mask_of(&files), 0);
    }

    /// A head arrives in any chunks, and what follows it is left alone.
    #[test]
    fn a_head_is_read_once_it_is_whole() {
        for (mut head, read, said) in [
            (ask(9, 1), asked as fn(&[u8]) -> _, [9, 1]),
            (answer(70_000), answered, [1, 70_000]),
            (answer(-1), answered, [0, 0]),
        ] {
            let used = head.len();
            for n in 0..used {
                assert_eq!(read(&head[..n]), Ok(None), "{n} of {used} bytes");
            }
            head.extend(b"what follows");
            assert_eq!(read(&head), Ok(Some((said, used))));
        }
    }

    #[test]
    fn a_stream_the_page_does_not_serve_is_refused() {
        assert_eq!(asked(&[reg::STREAM_CONTROL as u8, 0, 0]), Err(()));
        let mut other = vec![reg::STREAM_TRANSFER as u8];
        other.extend(answer(1));
        assert_eq!(asked(&other), Err(()), "an answer where an ask belongs");
        let file = ClipFetch {
            seq: 3,
            file_index: 0,
            mime: MIMES[0].into(),
        };
        let mut one = vec![reg::STREAM_TRANSFER as u8];
        one.extend(file.encode_v2());
        let read = asked(&one).unwrap().unwrap();
        assert_eq!(read.0, [3, NO_KIND], "one file of a copy");
    }
}
