//! The calls into Samsung's TV toolkit (`tizentvwasm.ElementaryMediaStreamSource`), through its C
//! interface: `vendor/samsung/` is the JavaScript half. What to call when is `player.rs`.
//!
//! Main thread only: every call and every callback happens there. A callback may arrive while the
//! session is borrowed, inside the call that caused it, so nothing here calls into the session
//! from one; the pump reads what it left ([`tick`]).

use crate::player::{
    Call, Decoding, Event, Format, Player, Questions, Sizes, Smaller, Step, Swap, REST,
};
use punktfunk_core::quic::Codec;
use std::cell::RefCell;
use std::ffi::{c_char, c_int, c_void, CString};
use std::ptr::{null, null_mut};
use std::time::Instant;

/// `EmssLatencyMode`. Never the ultra-low one, which freezes on Tizen 9.
const LOW_LATENCY: c_int = 1;
/// `EmssRenderingMode`: the picture goes to the `<video>`.
const MEDIA_ELEMENT: c_int = 0;
/// `DecodingMode`: hardware, with no fallback asked for.
const HARDWARE: c_int = 0;

/// `ElementaryVideoStreamTrackConfig`. The offsets are the toolkit's, for wasm32.
#[repr(C)]
struct VideoTrack {
    mime: *const c_char,
    extradata_len: usize,
    extradata: *const u8,
    decoding: c_int,
    width: u32,
    height: u32,
    fps_num: u32,
    fps_den: u32,
}

/// `ElementaryMediaPacket`. A zero size or rate means the track's.
#[repr(C)]
struct Packet {
    pts: f64,
    dts: f64,
    duration: f64,
    key: bool,
    len: usize,
    data: *const u8,
    width: u32,
    height: u32,
    fps_num: u32,
    fps_den: u32,
    session: i32,
}
const _: () = assert!(size_of::<VideoTrack>() == 32 && size_of::<Packet>() == 56);

type OnEvent = extern "C" fn(*mut c_void);
type OnCode = extern "C" fn(c_int, *mut c_void);
type OnTrack = extern "C" fn(c_int, c_int, *mut c_void);
type OnError = extern "C" fn(c_int, *const c_char, *mut c_void);

#[allow(non_snake_case)]
unsafe extern "C" {
    fn EMSSCreate(latency: c_int, rendering: c_int) -> c_int;
    fn EMSSRemove(source: c_int) -> c_int;
    fn EMSSCreateObjectURL(source: c_int, out: *mut *mut c_char) -> c_int;
    fn EMSSRevokeObjectURL(url: *const c_char);
    fn EMSSAddVideoTrackAsync(
        source: c_int,
        config: *const VideoTrack,
        done: OnTrack,
        user: *mut c_void,
    ) -> c_int;
    fn EMSSRemoveTrack(source: c_int, track: c_int) -> c_int;
    fn EMSSOpen(source: c_int, done: OnCode, user: *mut c_void) -> c_int;
    fn EMSSClose(source: c_int, done: OnCode, user: *mut c_void) -> c_int;
    fn EMSSSetOnError(source: c_int, f: OnError, user: *mut c_void) -> c_int;
    fn EMSSSetOnSourceClosed(source: c_int, f: OnEvent, user: *mut c_void) -> c_int;
    fn EMSSSetOnSourceOpenPending(source: c_int, f: OnEvent, user: *mut c_void) -> c_int;
    fn elementaryMediaTrackAppendPacketAsync(track: c_int, packet: *mut Packet) -> c_int;
    fn elementaryMediaTrackGetActiveDecodingMode(track: c_int, out: *mut c_int) -> c_int;
    fn elementaryMediaTrackGetSessionId(track: c_int, out: *mut c_int) -> c_int;
    fn elementaryMediaTrackRemove(track: c_int) -> c_int;
    fn elementaryMediaTrackSetOnTrackOpen(track: c_int, f: OnEvent, user: *mut c_void) -> c_int;
    fn elementaryMediaTrackSetOnTrackClosed(track: c_int, f: OnCode, user: *mut c_void) -> c_int;
    fn elementaryMediaTrackSetOnSessionIdChanged(
        track: c_int,
        f: OnCode,
        user: *mut c_void,
    ) -> c_int;
    fn elementaryMediaTrackSetOnAppendError(track: c_int, f: OnCode, user: *mut c_void) -> c_int;
    fn mediaElementById(id: *const c_char) -> c_int;
    fn mediaElementSetSrc(element: c_int, url: *const c_char) -> c_int;
    fn mediaElementSetOnError(element: c_int, f: OnError, user: *mut c_void) -> c_int;
    fn mediaElementPlay(element: c_int, done: OnCode, user: *mut c_void) -> c_int;
    fn mediaElementRemove(element: c_int) -> c_int;
    fn TizenTVWasm_IsApiFeatureSupported(api: *const c_char, feature: *const c_char) -> c_int;
    fn free(p: *mut c_void);

    /// The page puts a fresh `<video>` with the id [`ELEMENT`] in its document.
    fn pf_player_element();
    /// The page takes that `<video>` off its source and out of the document.
    fn pf_player_detach();
    /// The TV cannot show this `CODEC_*` bit. The page hears it once the caller has returned.
    fn pf_player_failed(codec: u32);
    /// The page dials the stream again at its own size, once the caller has returned.
    fn pf_player_redial();
    /// What the TV takes ([`crate::player::Answers`]), the scale as `num / den`.
    fn pf_player_answered(codecs: u32, ten_bit: u32, num: u32, den: u32);
}

/// The id the page gives the player's `<video>`.
const ELEMENT: &std::ffi::CStr = c"pf-player";

/// The toolkit's handles for one built player.
struct Built {
    source: c_int,
    element: c_int,
    track: Option<c_int>,
    /// The source's object URL, from the glue's `malloc`.
    url: *mut c_char,
}

#[derive(Default)]
struct Sink {
    /// The page shows video through Samsung's player.
    on: bool,
    player: Option<Player>,
    /// The start-up questions, while they are asked. The built player is never opened then.
    asking: Option<Questions>,
    built: Option<Built>,
    /// When the last player was destroyed. The next is built [`REST`] after.
    destroyed: Option<Instant>,
    /// The format the host changes to.
    swap: Option<Swap>,
    /// The epoch of the last frame.
    epoch: u8,
    sizes: Sizes,
    /// The size to ask the host for.
    wants_size: Option<(u32, u32)>,
    /// Counts built players. Each callback carries its player's number, so one that arrives after
    /// its player was destroyed is told apart.
    number: usize,
    /// The shown picture has been checked for software decoding.
    checked: bool,
}

thread_local!(static SINK: RefCell<Sink> = RefCell::default());

fn with<T>(f: impl FnOnce(&mut Sink) -> T) -> T {
    SINK.with_borrow_mut(f)
}

/// Turn the player on for the sessions that follow, or destroy it and leave video to the page.
#[unsafe(no_mangle)]
pub extern "C" fn pf_player_on(on: i32) {
    destroy();
    with(|s| (s.on, s.player, s.asking) = (on != 0, None, None));
    pf_player_page(0, 0);
}

/// The session that follows is `width` by `height` for the page, and larger for the panel. Zeros:
/// the person picked its size.
#[unsafe(no_mangle)]
pub extern "C" fn pf_player_page(width: u32, height: u32) {
    with(|s| {
        s.sizes.begin((width > 0).then_some((width, height)));
        (s.swap, s.epoch, s.wants_size) = (None, 0, None);
    });
}

/// Ask the TV what it takes, for a page of `width` by `height` device pixels, `uhd` when the panel
/// has more. [`pf_player_answered`] hears it. `0` when this toolkit does not check a track before
/// it plays, so a yes would say nothing.
#[unsafe(no_mangle)]
pub extern "C" fn pf_player_ask(width: u32, height: u32, uhd: i32) -> i32 {
    let (api, feature) = (c"ElementaryMediaStreamSource", c"config-validation");
    // SAFETY: the glue reads two strings that outlive the call.
    if unsafe { TizenTVWasm_IsApiFeatureSupported(api.as_ptr(), feature.as_ptr()) } == 0 {
        return 0;
    }
    pf_player_on(0);
    with(|s| s.asking = Some(Questions::new((width, height), uhd != 0)));
    build();
    1
}

/// Put the next question to source `number`, and the next while the answer comes at once. After
/// the last the source is destroyed and the page told.
fn ask(number: usize) {
    while let Some((source, question)) = with(|s| {
        let q = s.asking.as_ref().filter(|_| s.number == number)?;
        Some((s.built.as_ref()?.source, q.next()))
    }) {
        let Some(format) = question else {
            destroy();
            if let Some(a) = with(|s| s.asking.take()).map(|q| q.answers()) {
                println!("punktfunk-web: player: {a:?}");
                let (num, den) = a.scale;
                // SAFETY: plain integers to a JavaScript function that keeps none of them.
                unsafe {
                    pf_player_answered(u32::from(a.codecs), u32::from(a.ten_bit), num, den);
                }
            }
            return;
        };
        if add_track(source, &format, number) == 0 {
            return; // `on_track` has the answer.
        }
        with(|s| s.asking.as_mut().map(|q| q.answer(false)));
    }
}

/// The answer to the question source `number` was asked: `track` when it takes the format.
fn answered(number: usize, track: Option<c_int>) {
    let Some(source) = with(|s| {
        let q = s.asking.as_mut().filter(|_| s.number == number)?;
        q.answer(track.is_some());
        Some(s.built.as_ref()?.source)
    }) else {
        return;
    };
    // A source holds one video track.
    // SAFETY: plain integers, the handles the toolkit just gave.
    if track.is_some_and(|t| unsafe { EMSSRemoveTrack(source, t) } != 0) {
        destroy();
        return build(); // Asks the rest once it reports closed.
    }
    ask(number);
}

/// Add a track for `format` to `source`. [`on_track`] hears the outcome, unless this says no.
fn add_track(source: c_int, format: &Format, number: usize) -> c_int {
    let mime = CString::new(format.mime().unwrap_or_default()).unwrap_or_default();
    println!("punktfunk-web: player {number}: {format:?} as {mime:?}");
    let config = VideoTrack {
        mime: mime.as_ptr(),
        extradata_len: 0,
        extradata: null(),
        decoding: HARDWARE,
        width: format.width,
        height: format.height,
        fps_num: format.hz,
        fps_den: 1,
    };
    // SAFETY: the glue copies the configuration out before it returns, and `mime` outlives the
    // call.
    unsafe { EMSSAddVideoTrackAsync(source, &config, on_track, number as *mut c_void) }
}

/// Whether access units go to the player rather than to the page.
pub fn on() -> bool {
    with(|s| s.on)
}

/// The host sends `format` from here on. A player for another format is destroyed, and the next
/// tick builds one, unless the set does not decode this codec above the page's size.
pub fn configure(format: Format) {
    if !on() {
        return;
    }
    with(|s| s.swap = None);
    let size = (format.width, format.height);
    if fit(format.codec, size) != size {
        destroy();
        with(|s| s.player = None);
        return smaller();
    }
    if with(|s| s.player.as_ref().is_some_and(|p| p.format() == format)) {
        return;
    }
    destroy();
    let now = Instant::now();
    with(|s| {
        let rested = s.destroyed.map_or(now, |d| d + REST);
        s.player = Some(Player::new(format, rested.max(now)));
    });
}

/// The host changes to `format`, or refused the size it was asked for (`None`). The player
/// changes with the first frame that has it.
pub fn reconfigured(format: Option<Format>) {
    if with(|s| s.sizes.answered(format.is_some())) {
        return smaller();
    }
    if let Some(format) = format {
        with(|s| s.swap = Some(Swap::new(format, s.epoch, Instant::now())));
    }
}

/// A frame of `epoch` comes next.
pub fn on_epoch(epoch: u8) {
    with(|s| s.epoch = epoch);
    swap();
}

fn swap() {
    let now = Instant::now();
    if let Some(swap) = with(|s| s.swap.filter(|w| w.due(s.epoch, now))) {
        configure(swap.format);
    }
}

/// The size to stream `codec` at where the page means `size`.
pub fn fit(codec: Codec, size: (u32, u32)) -> (u32, u32) {
    with(|s| s.sizes.fit(codec, size))
}

/// Get the stream to the page's own size.
fn smaller() {
    match with(|s| s.sizes.smaller(Instant::now())) {
        Some(Smaller::Ask(width, height)) => with(|s| s.wants_size = Some((width, height))),
        // SAFETY: no arguments, to a JavaScript function that returns before this does.
        Some(Smaller::Redial) => unsafe { pf_player_redial() },
        None => {}
    }
}

/// What a tick asks of the host.
pub struct Wants {
    pub key: bool,
    pub size: Option<(u32, u32)>,
}

/// Build, destroy or give up the player as it is due.
pub fn tick() -> Wants {
    swap();
    if with(|s| s.sizes.overdue(Instant::now())) {
        smaller();
    }
    while let Some(step) = with(|s| s.player.as_mut()?.tick(Instant::now())) {
        match step {
            Step::Start => build(),
            Step::Stop | Step::GiveUp => {
                destroy();
                let Some((format, decoding)) =
                    with(|s| s.player.as_ref().map(|p| (p.format(), p.decoding())))
                else {
                    continue;
                };
                let last = step == Step::GiveUp;
                // Another player at a size only software decodes would do no better.
                let too_large = last || decoding == Some(Decoding::Software);
                if too_large && with(|s| s.sizes.give_up(format)) {
                    println!("punktfunk-web: player: {format:?} given up, to the page's size");
                    with(|s| s.player = None);
                    smaller();
                } else if last {
                    // SAFETY: a plain integer to a JavaScript function that returns before this
                    // does.
                    unsafe { pf_player_failed(u32::from(format.codec.bit())) };
                }
            }
        }
    }
    with(|s| Wants {
        key: s.player.as_mut().is_some_and(Player::take_ask),
        size: s.wants_size.take(),
    })
}

/// How the player decodes, once it has said.
pub fn decoding() -> Option<Decoding> {
    with(|s| s.player.as_ref()?.decoding())
}

/// Hand over one access unit captured at `captured_us`. Whether the player took it.
pub fn feed(data: &[u8], key: bool, captured_us: u64) -> bool {
    let Some((number, track, stamp)) = with(|s| {
        let track = s.built.as_ref()?.track?;
        Some((s.number, track, s.player.as_mut()?.feed(key, captured_us)?))
    }) else {
        return false;
    };
    let mut packet = Packet {
        pts: stamp.pts,
        dts: stamp.pts,
        duration: stamp.duration,
        key,
        len: data.len(),
        data: data.as_ptr(),
        width: 0,
        height: 0,
        fps_num: 0,
        fps_den: 0,
        session: stamp.session,
    };
    // SAFETY: the glue reads the packet, and the toolkit copies `data`, during the call.
    let code = unsafe { elementaryMediaTrackAppendPacketAsync(track, &mut packet) };
    if code != 0 {
        event(number, Event::AppendFailed(code));
    }
    code == 0
}

/// The page saw the picture whose packet was stamped `pts` seconds, at `shown_ms` in Unix ms.
#[unsafe(no_mangle)]
pub extern "C" fn pf_player_shown(pts: f64, shown_ms: f64) {
    // Read again with the first picture: at the open no packet had reached the decoder.
    let track = with(|s| {
        let first = !std::mem::replace(&mut s.checked, true);
        s.built.as_ref()?.track.filter(|_| first)
    });
    if let Some(track) = track {
        let decoding = active_decoding(track);
        with(|s| {
            if let Some(p) = s.player.as_mut() {
                p.decodes(decoding);
            }
        });
    }
    if let Some(us) = with(|s| s.player.as_ref()?.captured_us(pts)) {
        // The player does not say when it decoded a picture: `0` leaves that split out.
        crate::session::pf_hud_presented(us as f64, 0.0, shown_ms);
    }
}

fn active_decoding(track: c_int) -> Option<Decoding> {
    let mut mode = -1;
    // SAFETY: the glue writes one `i32` through the pointer during the call.
    let code = unsafe { elementaryMediaTrackGetActiveDecodingMode(track, &mut mode) };
    match (code, mode) {
        (0, 0) => Some(Decoding::Hardware),
        (0, 1) => Some(Decoding::Software),
        _ => None,
    }
}

/// Give the player number `number` what the toolkit reported, and make the call it asks for.
fn event(number: usize, event: Event) {
    let Some(call) = with(|s| {
        let p = s.player.as_mut().filter(|_| s.number == number)?;
        if let Event::TrackAdded(code) | Event::AppendFailed(code) | Event::Failed(code) = event {
            if code != 0 {
                println!("punktfunk-web: player {number}: {event:?}");
            }
        }
        let call = p.on(event, Instant::now())?;
        let b = s.built.as_ref()?;
        Some((call, b.source, b.element, p.format()))
    }) else {
        return;
    };
    let user = number as *mut c_void;
    let code = match call {
        (Call::AddTrack, source, _, format) => add_track(source, &format, number),
        // SAFETY: plain integers and a static callback.
        (Call::Open, source, ..) => unsafe { EMSSOpen(source, on_done, user) },
        // SAFETY: as above.
        (Call::Play, _, element, _) => unsafe { mediaElementPlay(element, on_done, user) },
    };
    if code != 0 {
        let failed = if call.0 == Call::AddTrack {
            Event::TrackAdded(code)
        } else {
            Event::Failed(code)
        };
        self::event(number, failed);
    }
}

extern "C" fn on_source_closed(user: *mut c_void) {
    if with(|s| s.asking.is_some()) {
        return ask(user as usize);
    }
    event(user as usize, Event::SourceClosed);
}
extern "C" fn on_open_pending(user: *mut c_void) {
    event(user as usize, Event::OpenPending);
}
extern "C" fn on_track(code: c_int, track: c_int, user: *mut c_void) {
    let number = user as usize;
    if with(|s| s.asking.is_some()) {
        return answered(number, (code == 0).then_some(track));
    }
    let current = with(|s| match s.built.as_mut() {
        Some(b) if s.number == number => {
            b.track = (code == 0).then_some(track);
            true
        }
        _ => false,
    });
    if code == 0 {
        // SAFETY: plain integers and static callbacks. A track whose player is gone is forgotten.
        unsafe {
            if !current {
                elementaryMediaTrackRemove(track);
                return;
            }
            elementaryMediaTrackSetOnTrackOpen(track, on_track_open, user);
            elementaryMediaTrackSetOnTrackClosed(track, on_track_closed, user);
            elementaryMediaTrackSetOnSessionIdChanged(track, on_session, user);
            elementaryMediaTrackSetOnAppendError(track, on_append_error, user);
        }
    }
    event(number, Event::TrackAdded(code));
}
extern "C" fn on_track_open(user: *mut c_void) {
    let number = user as usize;
    let Some(track) = with(|s| s.built.as_ref().filter(|_| s.number == number)?.track) else {
        return;
    };
    let mut session = 0;
    // SAFETY: the glue writes one `i32` through the pointer during the call.
    unsafe { elementaryMediaTrackGetSessionId(track, &mut session) };
    let decoding = active_decoding(track);
    println!("punktfunk-web: player {number}: open, decoding {decoding:?}");
    event(number, Event::TrackOpen { session, decoding });
}
extern "C" fn on_track_closed(reason: c_int, user: *mut c_void) {
    println!("punktfunk-web: player: track closed, reason {reason}");
    event(user as usize, Event::TrackClosed);
}
extern "C" fn on_session(id: c_int, user: *mut c_void) {
    event(user as usize, Event::SessionChanged(id));
}
extern "C" fn on_append_error(code: c_int, user: *mut c_void) {
    event(user as usize, Event::AppendFailed(code));
}
extern "C" fn on_error(code: c_int, _: *const c_char, user: *mut c_void) {
    event(user as usize, Event::Failed(code));
}
/// An open or a play that ended. A failed one never leads to an open track.
extern "C" fn on_done(code: c_int, user: *mut c_void) {
    if code != 0 {
        event(user as usize, Event::Failed(code));
    }
}
extern "C" fn on_nothing(_: c_int, _: *mut c_void) {}

/// Put a new source on a new `<video>`. The toolkit reports the source closed once it is on, and
/// takes tracks only then.
fn build() {
    let number = with(|s| {
        s.number += 1;
        s.checked = false;
        s.number
    });
    let user = number as *mut c_void;
    // SAFETY: plain integers, static callbacks and strings that outlive each call. `url` is the
    // glue's `malloc`, kept until `destroy` frees it.
    unsafe {
        pf_player_element();
        let element = mediaElementById(ELEMENT.as_ptr());
        let source = EMSSCreate(LOW_LATENCY, MEDIA_ELEMENT);
        let mut url = null_mut();
        let made = element >= 0 && source >= 0 && EMSSCreateObjectURL(source, &mut url) == 0;
        with(|s| {
            s.built = Some(Built {
                source,
                element,
                track: None,
                url,
            });
        });
        if !made {
            return event(number, Event::Failed(-1));
        }
        EMSSSetOnSourceClosed(source, on_source_closed, user);
        EMSSSetOnSourceOpenPending(source, on_open_pending, user);
        EMSSSetOnError(source, on_error, user);
        mediaElementSetOnError(element, on_error, user);
        let code = mediaElementSetSrc(element, url);
        if code != 0 {
            event(number, Event::Failed(code));
        }
    }
}

/// Destroy the player, if one is built. A player left alive keeps one of the TV's two hardware
/// decoders, so closing it is not enough: `EMSSRemove` is what frees the decoder.
fn destroy() {
    let Some(b) = with(|s| {
        // From here on its callbacks belong to no player.
        s.number += 1;
        let built = s.built.take()?;
        s.destroyed = Some(Instant::now());
        Some(built)
    }) else {
        return;
    };
    let user = null_mut();
    // SAFETY: plain calls on the handles `build` made, each used for the last time here; a handle
    // that was never made is negative, which the glue answers with an error.
    unsafe {
        EMSSClose(b.source, on_nothing, user);
        // Before the page's detach: this forgets the element and leaves a bad `src` on it.
        mediaElementRemove(b.element);
        pf_player_detach();
        if !b.url.is_null() {
            EMSSRevokeObjectURL(b.url);
            free(b.url.cast());
        }
        if let Some(track) = b.track {
            elementaryMediaTrackRemove(track);
        }
        EMSSRemove(b.source);
    }
}
