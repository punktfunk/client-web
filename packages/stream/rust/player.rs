//! Samsung's hardware player on a TV, as a state machine: what it waits for, what it wants done
//! next, and which access units it takes. [`Questions`] is what it is asked at start-up. Pure, so
//! it is tested off wasm; `emss.rs` makes the calls into Samsung's toolkit.
//!
//! The toolkit fixes the order. A source is put on a `<video>`, reports closed, takes its track,
//! opens, asks for playback while the open is pending, and takes packets once the track is open.

use punktfunk_core::quic::Codec;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// How long a player may take to open its track. The first one of an app run takes up to 3 s.
const OPEN_BUDGET: Duration = Duration::from_secs(10);

/// The pause before a player that follows another. The TV has two hardware decoders, and the
/// destroyed player's must be free again or the next one decodes in software.
pub const REST: Duration = Duration::from_millis(500);

/// This long fed without a fault, and the next fault rebuilds the player again.
const SOUND_SECS: u64 = 10;

/// Refused packets, each answered with a key frame, before the player counts as broken.
const REFUSALS: u32 = 10;

/// Fed frames whose capture time is kept for the picture shown later: 4 s at 60 Hz.
const FED: usize = 256;

/// The toolkit's results for a track configuration the TV does not take: channel layout, codec,
/// frame rate, resolution, MIME type, sample format, the whole.
const CONFIG_REFUSED: std::ops::RangeInclusive<i32> = 22..=28;

/// What the host said it sends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Format {
    pub codec: Codec,
    pub width: u32,
    pub height: u32,
    pub hz: u32,
    pub depth: u8,
}

/// H.264 levels as `(level_idc, frame size, macroblocks a second)`, Table A-1. The first row is
/// the level a TV played 1080p60 with.
const H264_LEVELS: [(u32, u64, u64); 6] = [
    (0x32, 22_080, 589_824),
    (0x33, 36_864, 983_040),
    (0x34, 36_864, 2_073_600),
    (0x3C, 139_264, 4_177_920),
    (0x3D, 139_264, 8_355_840),
    (0x3E, 139_264, 16_711_680),
];

/// HEVC levels as `(general_level_idc, luma picture size, luma samples a second)`, Table A.8. The
/// first row is the level a TV played 1080p60 with.
const HEVC_LEVELS: [(u32, u64, u64); 7] = [
    (123, 2_228_224, 133_693_440),
    (150, 8_912_896, 267_386_880),
    (153, 8_912_896, 534_773_760),
    (156, 8_912_896, 1_069_547_520),
    (180, 35_651_584, 1_069_547_520),
    (183, 35_651_584, 2_139_095_040),
    (186, 35_651_584, 4_278_190_080),
];

/// AV1 levels as `(seq_level_idx, picture size, luma samples shown a second)`, Annex A.3.
const AV1_LEVELS: [(u32, u64, u64); 12] = [
    (0, 147_456, 4_423_680),
    (1, 278_784, 8_363_520),
    (4, 665_856, 19_975_680),
    (5, 1_065_024, 31_950_720),
    (8, 2_359_296, 70_778_880),
    (9, 2_359_296, 141_557_760),
    (12, 8_912_896, 267_386_880),
    (13, 8_912_896, 534_773_760),
    (14, 8_912_896, 1_069_547_520),
    (16, 35_651_584, 1_069_547_520),
    (17, 35_651_584, 2_139_095_040),
    (18, 35_651_584, 4_278_190_080),
];

impl Format {
    /// The track's MIME type, its level the lowest listed one that holds this size and rate.
    /// `None` for a stream this player is not offered for.
    pub fn mime(&self) -> Option<String> {
        let level = |rows: &[(u32, u64, u64)], area: u64| {
            let rate = area * u64::from(self.hz);
            let fits = rows.iter().find(|r| area <= r.1 && rate <= r.2);
            fits.or(rows.last()).map_or(0, |r| r.0)
        };
        let area = u64::from(self.width) * u64::from(self.height);
        let codec = match (self.codec, self.depth) {
            (Codec::H264, 8) => {
                let blocks = |px: u32| u64::from(px.div_ceil(16));
                let area = blocks(self.width) * blocks(self.height);
                format!("avc1.6400{:02X}", level(&H264_LEVELS, area))
            }
            (Codec::H265, 8) => format!("hev1.1.6.L{}.B0", level(&HEVC_LEVELS, area)),
            // Main 10, which carries SDR and HDR alike.
            (Codec::H265, 10) => format!("hev1.2.4.L{}.B0", level(&HEVC_LEVELS, area)),
            (Codec::Av1, 8 | 10) => {
                let level = level(&AV1_LEVELS, area);
                format!("av01.0.{level:02}M.{:02}", self.depth)
            }
            _ => return None,
        };
        Some(format!("video/mp4; codecs=\"{codec}\""))
    }

    fn hz(&self) -> f64 {
        f64::from(self.hz.max(1))
    }
}

/// What the player is asked for, each at 1080p60. The set's `isConfigSupported` says yes to every
/// codec, so it is not asked.
const CODECS: [(Codec, u8); 5] = [
    (Codec::H264, 8),
    (Codec::H265, 8),
    (Codec::H265, 10),
    (Codec::Av1, 8),
    (Codec::Av1, 10),
];

/// How much larger than the page a stream may be, as fractions, the largest first.
const LADDER: [(u32, u32); 4] = [(2, 1), (3, 2), (4, 3), (5, 4)];

/// What the player says it takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Answers {
    /// The `CODEC_*` bits it takes.
    pub codecs: u8,
    /// It takes 10 bits in each of them that has them, so the host may pick any.
    pub ten_bit: bool,
    /// The largest rung of [`LADDER`] it takes the page at, else 1.
    pub scale: (u32, u32),
}

/// The questions put to the player once, at start-up: which codecs, then on a UHD panel how much
/// larger than the page. A TV's page is smaller than its panel. The size is asked in the codec a
/// host picks first: HEVC, then AV1, then H.264.
pub struct Questions {
    page: (u32, u32),
    uhd: bool,
    /// How many have been answered, and which of the codecs with yes.
    asked: usize,
    takes: [bool; CODECS.len()],
    scale: Option<(u32, u32)>,
}

impl Questions {
    /// Ask for a page of `page` device pixels.
    pub fn new(page: (u32, u32), uhd: bool) -> Questions {
        Questions {
            page,
            uhd,
            asked: 0,
            takes: [false; CODECS.len()],
            scale: None,
        }
    }

    fn takes(&self, codec: Codec, depth: u8) -> bool {
        CODECS
            .iter()
            .zip(self.takes)
            .any(|(q, yes)| yes && *q == (codec, depth))
    }

    /// What to ask next. `None` once [`Questions::answers`] is complete.
    pub fn next(&self) -> Option<Format> {
        if let Some(&(codec, depth)) = CODECS.get(self.asked) {
            return Some(Format {
                codec,
                width: 1920,
                height: 1080,
                hz: 60,
                depth,
            });
        }
        if !self.uhd || self.scale.is_some() {
            return None;
        }
        let codec = [Codec::H265, Codec::Av1, Codec::H264]
            .into_iter()
            .find(|c| self.takes(*c, 8))?;
        let (n, d) = *LADDER.get(self.asked - CODECS.len())?;
        // Even, as the page rounds the size it asks the host for.
        let side = |px: u32| (px * n / d) & !1;
        Some(Format {
            codec,
            width: side(self.page.0),
            height: side(self.page.1),
            hz: 60,
            depth: 8,
        })
    }

    /// Fold the answer to [`Questions::next`].
    pub fn answer(&mut self, yes: bool) {
        match self.takes.get_mut(self.asked) {
            Some(takes) => *takes = yes,
            None if yes => self.scale = LADDER.get(self.asked - CODECS.len()).copied(),
            None => {}
        }
        self.asked += 1;
    }

    pub fn answers(&self) -> Answers {
        let taken = CODECS.iter().filter(|(c, _)| self.takes(*c, 8));
        let codecs = taken.fold(0, |mask, (c, _)| mask | c.bit());
        let ten = |c| !self.takes(c, 8) || self.takes(c, 10);
        Answers {
            codecs,
            ten_bit: codecs & !Codec::H264.bit() != 0 && ten(Codec::H265) && ten(Codec::Av1),
            scale: self.scale.unwrap_or((1, 1)),
        }
    }
}

/// How long the host may take to answer an ask for another size.
const SIZE_ANSWER: Duration = Duration::from_secs(5);

/// Where a stream goes whose codec the player gave up above the page's size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Smaller {
    /// Ask the host for the page's size in this session.
    Ask(u32, u32),
    /// The host did not change it: the page dials the stream again, at its own size.
    Redial,
}

/// The ask for the page's size, of which a session makes one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SizeAsk {
    #[default]
    Unmade,
    /// Made then, and not answered.
    Waiting(Instant),
    Settled,
}

/// Which sizes each codec is streamed at. A set can accept a track larger than its hardware
/// decodes, and then decodes it in software. A codec the player gave up above the page's size
/// stays at the page's size until the page is loaded again. A size the person picked stands.
#[derive(Default)]
pub struct Sizes {
    /// The page's own size, when this session's was picked for the person.
    page: Option<(u32, u32)>,
    /// The `CODEC_*` bits given up above it.
    given_up: u8,
    ask: SizeAsk,
}

impl Sizes {
    /// A session begins: `page` is the page's size, or `None` when the person picked one.
    pub fn begin(&mut self, page: Option<(u32, u32)>) {
        (self.page, self.ask) = (page, SizeAsk::Unmade);
    }

    /// The size to stream `codec` at where `size` is meant.
    pub fn fit(&self, codec: Codec, size: (u32, u32)) -> (u32, u32) {
        match self.page {
            Some(page) if self.given_up & codec.bit() != 0 && above(size, page) => page,
            _ => size,
        }
    }

    /// The player gave `format` up. Whether the page's own size is left to try.
    pub fn give_up(&mut self, format: Format) -> bool {
        let left = self
            .page
            .is_some_and(|page| above((format.width, format.height), page));
        if left {
            self.given_up |= format.codec.bit();
        }
        left
    }

    /// How to get to the page's size. `None` with no such size.
    pub fn smaller(&mut self, now: Instant) -> Option<Smaller> {
        let (width, height) = self.page?;
        Some(if self.ask == SizeAsk::Unmade {
            self.ask = SizeAsk::Waiting(now);
            Smaller::Ask(width, height)
        } else {
            self.ask = SizeAsk::Settled;
            Smaller::Redial
        })
    }

    /// The host answered a size ask. Whether it refused this one.
    pub fn answered(&mut self, accepted: bool) -> bool {
        let waited = matches!(self.ask, SizeAsk::Waiting(_));
        if waited {
            self.ask = SizeAsk::Settled;
        }
        waited && !accepted
    }

    /// The host has not answered this one in [`SIZE_ANSWER`].
    pub fn overdue(&self, now: Instant) -> bool {
        matches!(self.ask, SizeAsk::Waiting(since) if now >= since + SIZE_ANSWER)
    }
}

/// Whether `size` is larger than `page`, on either side.
fn above(size: (u32, u32), page: (u32, u32)) -> bool {
    size.0 > page.0 || size.1 > page.1
}

/// How long the player waits for the first frame of a format the host accepted.
const SWAP_BUDGET: Duration = Duration::from_secs(3);

/// A format the host accepted and does not send yet: it answers before it rebuilds its encoder.
/// A frame's epoch moves with that rebuild.
#[derive(Clone, Copy, Debug)]
pub struct Swap {
    pub format: Format,
    epoch: u8,
    by: Instant,
}

impl Swap {
    /// `epoch` is the last frame's, as in [`Swap::due`]. A session starts at 0.
    pub fn new(format: Format, epoch: u8, now: Instant) -> Swap {
        let by = now + SWAP_BUDGET;
        Swap { format, epoch, by }
    }

    /// Whether the player changes to the format now.
    pub fn due(&self, epoch: u8, now: Instant) -> bool {
        epoch != self.epoch || now >= self.by
    }
}

/// How a player decodes, as it says itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decoding {
    Hardware,
    Software,
}

/// What the toolkit reports. Codes are its own results.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    SourceClosed,
    /// The answer to adding the track, `0` for yes.
    TrackAdded(i32),
    OpenPending,
    /// The track takes packets, stamped with this session.
    TrackOpen {
        session: i32,
        decoding: Option<Decoding>,
    },
    TrackClosed,
    SessionChanged(i32),
    /// A packet did not reach the decoder.
    AppendFailed(i32),
    /// A call the player needs failed, or the player stopped with an error.
    Failed(i32),
}

/// What an event asks for at once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Call {
    AddTrack,
    Open,
    Play,
}

/// What a tick asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Build a player.
    Start,
    /// Destroy this one.
    Stop,
    /// Destroy this one: the player does not show this format.
    GiveUp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    /// No player; one is built at this time.
    Due(Instant),
    /// Waiting for the source to report closed, since this time.
    Attaching(Instant),
    /// Waiting for the track to open, since this time.
    Opening(Instant),
    Open,
    /// Unusable: a tick destroys it, and builds another or gives up.
    Broken {
        last: bool,
    },
    GivenUp,
}

/// How a packet is stamped, in seconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stamp {
    pub pts: f64,
    pub duration: f64,
    pub session: i32,
}

pub struct Player {
    format: Format,
    stage: Stage,
    session: i32,
    decoding: Option<Decoding>,
    /// A fresh decoder starts on a key frame, and so does one that missed a packet.
    need_key: bool,
    /// The host is owed an ask for that key frame.
    ask: bool,
    /// Frames fed to this player. Packets are stamped by count, one frame apart, so a pause in
    /// the capture times never becomes a wait in the player.
    fed: u64,
    /// The last frames' capture times in µs, the newest at the back.
    captured: VecDeque<u64>,
    /// Players that broke since one last ran for `SOUND_SECS`.
    faults: u32,
    /// Key frames asked for since then because a packet was refused.
    refusals: u32,
}

impl Player {
    /// A player for `format`, built at `at`.
    pub fn new(format: Format, at: Instant) -> Player {
        Player {
            format,
            stage: Stage::Due(at),
            session: 0,
            decoding: None,
            need_key: true,
            ask: false,
            fed: 0,
            captured: VecDeque::with_capacity(FED),
            faults: 0,
            refusals: 0,
        }
    }

    pub fn format(&self) -> Format {
        self.format
    }

    pub fn decoding(&self) -> Option<Decoding> {
        self.decoding
    }

    /// Fold what the toolkit reported.
    pub fn on(&mut self, event: Event, now: Instant) -> Option<Call> {
        match (event, self.stage) {
            (Event::SourceClosed, Stage::Attaching(_)) => {
                self.stage = Stage::Opening(now);
                return Some(Call::AddTrack);
            }
            (Event::TrackAdded(0), Stage::Opening(_)) => return Some(Call::Open),
            (Event::OpenPending, Stage::Opening(_)) => return Some(Call::Play),
            // The TV does not take this format, so another player would not either.
            (Event::TrackAdded(code), Stage::Opening(_)) if CONFIG_REFUSED.contains(&code) => {
                self.stage = Stage::Broken { last: true };
            }
            (Event::TrackAdded(_) | Event::Failed(_), stage) if stage.has_player() => self.fault(),
            (Event::TrackOpen { session, decoding }, Stage::Opening(_)) => {
                self.stage = Stage::Open;
                self.session = session;
                (self.need_key, self.ask) = (true, true);
                self.decodes(decoding);
            }
            (Event::TrackClosed, Stage::Open) => self.stage = Stage::Opening(now),
            (Event::SessionChanged(id), _) => self.session = id,
            // One lost packet, one ask: the session repeats an ask the host does not answer.
            (Event::AppendFailed(_), Stage::Open) if !self.need_key => {
                (self.need_key, self.ask) = (true, true);
                self.refusals += 1;
                if self.refusals > REFUSALS {
                    self.fault();
                }
            }
            _ => {}
        }
        None
    }

    /// How the player says it decodes. Software means no hardware decoder was free, and falls
    /// behind the stream: a fault.
    pub fn decodes(&mut self, decoding: Option<Decoding>) {
        if self.stage != Stage::Open || decoding.is_none() {
            return;
        }
        self.decoding = decoding;
        if decoding == Some(Decoding::Software) {
            self.fault();
        }
    }

    fn fault(&mut self) {
        self.faults += 1;
        self.stage = Stage::Broken {
            last: self.faults > 1,
        };
    }

    /// Whether to ask the host for a key frame now. Says so once.
    pub fn take_ask(&mut self) -> bool {
        std::mem::take(&mut self.ask)
    }

    /// The next thing to do at `now`. Called until it answers `None`.
    pub fn tick(&mut self, now: Instant) -> Option<Step> {
        match self.stage {
            Stage::Due(at) if now >= at => {
                self.stage = Stage::Attaching(now);
                self.session = 0;
                self.decoding = None;
                self.need_key = true;
                self.fed = 0;
                self.captured.clear();
                self.refusals = 0;
                Some(Step::Start)
            }
            Stage::Attaching(since) | Stage::Opening(since) if now >= since + OPEN_BUDGET => {
                self.fault();
                self.tick(now)
            }
            Stage::Broken { last: false } => {
                self.stage = Stage::Due(now + REST);
                Some(Step::Stop)
            }
            Stage::Broken { last: true } => {
                self.stage = Stage::GivenUp;
                Some(Step::GiveUp)
            }
            _ => None,
        }
    }

    /// How to stamp this access unit, captured at `captured_us`. `None`: the player does not take
    /// it, because its track is not open or it waits for a key frame.
    pub fn feed(&mut self, key: bool, captured_us: u64) -> Option<Stamp> {
        if self.stage != Stage::Open || (self.need_key && !key) {
            return None;
        }
        self.need_key = false;
        let pts = self.fed as f64 / self.format.hz();
        self.fed += 1;
        if self.fed % (SOUND_SECS * u64::from(self.format.hz.max(1))) == 0 {
            (self.faults, self.refusals) = (0, 0);
        }
        if self.captured.len() == FED {
            self.captured.pop_front();
        }
        self.captured.push_back(captured_us);
        Some(Stamp {
            pts,
            duration: 1.0 / self.format.hz(),
            session: self.session,
        })
    }

    /// The capture time in µs of the picture on screen, from the stamp its packet carried.
    pub fn captured_us(&self, pts: f64) -> Option<u64> {
        let frame = (pts * self.format.hz()).round() as u64;
        let back = usize::try_from(self.fed.checked_sub(frame)?).ok()?;
        self.captured
            .get(self.captured.len().checked_sub(back)?)
            .copied()
    }
}

impl Stage {
    fn has_player(self) -> bool {
        matches!(self, Stage::Attaching(_) | Stage::Opening(_) | Stage::Open)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HD: Format = Format {
        codec: Codec::H265,
        width: 1920,
        height: 1080,
        hz: 60,
        depth: 8,
    };
    const INVALID_RESOLUTION: i32 = 25;
    const HARDWARE: Event = Event::TrackOpen {
        session: 3,
        decoding: Some(Decoding::Hardware),
    };
    const SOFTWARE: Event = Event::TrackOpen {
        session: 3,
        decoding: Some(Decoding::Software),
    };

    /// Take a due player through the toolkit's events up to `open`.
    fn open(p: &mut Player, now: Instant, open: Event) {
        assert_eq!(p.tick(now), Some(Step::Start));
        assert_eq!(p.on(Event::SourceClosed, now), Some(Call::AddTrack));
        assert_eq!(p.on(Event::TrackAdded(0), now), Some(Call::Open));
        assert_eq!(p.on(Event::OpenPending, now), Some(Call::Play));
        assert_eq!(p.on(open, now), None);
    }

    fn mime(codec: Codec, width: u32, height: u32, hz: u32) -> String {
        let f = Format {
            codec,
            width,
            height,
            hz,
            depth: 8,
        };
        f.mime().unwrap()
    }

    #[test]
    fn the_level_fits_the_size_and_rate() {
        for (w, h, hz, level) in [
            (1280, 720, 60, 123),
            (1920, 1080, 60, 123),
            (1920, 1080, 120, 150),
            (2560, 1440, 60, 150),
            (3440, 1440, 60, 153),
            (3840, 2160, 60, 153),
            (3840, 2160, 120, 156),
            (15360, 8640, 120, 186),
        ] {
            let want = format!("video/mp4; codecs=\"hev1.1.6.L{level}.B0\"");
            assert_eq!(mime(Codec::H265, w, h, hz), want, "{w}x{h}@{hz}");
        }
        for (w, h, hz, level) in [
            (1920, 1080, 60, "32"),
            (2560, 1440, 60, "33"),
            (3840, 2160, 60, "34"),
        ] {
            let want = format!("video/mp4; codecs=\"avc1.6400{level}\"");
            assert_eq!(mime(Codec::H264, w, h, hz), want, "{w}x{h}@{hz}");
        }
    }

    /// The strings a TV played, and the levels around them.
    #[test]
    fn av1_and_ten_bits_say_so_in_the_mime() {
        for (w, h, hz, level) in [
            (1280, 720, 30, "05"),
            (1280, 720, 60, "08"),
            (1920, 1080, 60, "09"),
            (1920, 1080, 120, "12"),
            (3440, 1440, 60, "13"),
            (3840, 2160, 60, "13"),
            (3840, 2160, 120, "14"),
        ] {
            let want = format!("video/mp4; codecs=\"av01.0.{level}M.08\"");
            assert_eq!(mime(Codec::Av1, w, h, hz), want, "{w}x{h}@{hz}");
        }
        let ten = |codec| {
            Format {
                codec,
                depth: 10,
                ..HD
            }
            .mime()
        };
        let mime = |codec: &str| Some(format!("video/mp4; codecs=\"{codec}\""));
        assert_eq!(ten(Codec::Av1), mime("av01.0.09M.10"));
        assert_eq!(ten(Codec::H265), mime("hev1.2.4.L123.B0"));
        assert_eq!(ten(Codec::H264), None, "not offered");
        assert_eq!(ten(Codec::PyroWave), None, "not offered");
    }

    /// Ask a set that takes what `takes` says, for a page of `page` on a UHD panel or not.
    fn ask(page: (u32, u32), uhd: bool, takes: impl Fn(Format) -> bool) -> (Answers, Vec<Format>) {
        let (mut q, mut asked) = (Questions::new(page, uhd), Vec::new());
        while let Some(format) = q.next() {
            asked.push(format);
            q.answer(takes(format));
        }
        (q.answers(), asked)
    }

    #[test]
    fn the_offer_is_what_the_set_takes() {
        let (all, asked) = ask((1920, 1080), false, |_| true);
        assert_eq!((all.codecs, all.ten_bit, all.scale), (0b111, true, (1, 1)));
        assert_eq!(
            asked.len(),
            CODECS.len(),
            "no size on a panel of the page's"
        );
        // AV1 at 8 bits only: a host could pick it for a 10-bit stream.
        let (some, _) = ask((1920, 1080), false, |f| {
            (f.codec, f.depth) != (Codec::Av1, 10)
        });
        assert_eq!((some.codecs, some.ten_bit), (0b111, false));
        let (hevc, _) = ask((1920, 1080), false, |f| f.codec != Codec::Av1);
        assert_eq!((hevc.codecs, hevc.ten_bit), (0b011, true));
        let (h264, _) = ask((1920, 1080), false, |f| f.codec == Codec::H264);
        assert_eq!((h264.codecs, h264.ten_bit), (0b001, false));
        let (none, asked) = ask((1920, 1080), true, |_| false);
        assert_eq!((none.codecs, asked.len()), (0, CODECS.len()));
    }

    /// A 21:9 monitor that takes 3440x1440 and refuses 3840x2160 and 5120x1440, and a 4K TV.
    #[test]
    fn the_size_is_the_largest_the_set_takes_in_the_page_s_shape() {
        let sizes = |asked: &[Format]| -> Vec<_> {
            let sizes = asked[CODECS.len()..].iter();
            sizes.map(|f| (f.width, f.height)).collect()
        };
        let fits = |w: u32, h: u32| move |f: Format| f.width <= w && f.height <= h;
        let (wide, asked) = ask((2520, 1080), true, fits(3440, 1440));
        assert_eq!(wide.scale, (4, 3));
        assert_eq!(sizes(&asked), [(5040, 2160), (3780, 1620), (3360, 1440)]);
        assert!(asked[CODECS.len()..].iter().all(|f| f.codec == Codec::H265));
        let (tv, asked) = ask((1920, 1080), true, fits(3840, 2160));
        assert_eq!((tv.scale, sizes(&asked)), ((2, 1), vec![(3840, 2160)]));
        let (small, asked) = ask((1920, 1080), true, fits(1920, 1080));
        assert_eq!((small.scale, asked.len()), ((1, 1), 5 + LADDER.len()));
        let (av1, asked) = ask((1920, 1080), true, |f| f.codec == Codec::Av1);
        assert_eq!((av1.scale, asked[5].codec), ((2, 1), Codec::Av1));
    }

    /// Software above the page's size: the page's size is asked for once, then dialled, and the
    /// codec stays there in later sessions. Other codecs, and a size the person picked, do not.
    #[test]
    fn a_codec_given_up_above_the_page_goes_to_the_page_s_size() {
        const PAGE: (u32, u32) = (1920, 1080);
        const LARGE: (u32, u32) = (3840, 2160);
        let now = Instant::now();
        let format = |codec, (width, height)| Format {
            codec,
            width,
            height,
            ..HD
        };
        let mut s = Sizes::default();
        s.begin(None);
        assert!(!s.give_up(format(Codec::H264, LARGE)), "picked");
        assert_eq!(s.fit(Codec::H264, LARGE), LARGE);
        assert_eq!(s.smaller(now), None);

        s.begin(Some(PAGE));
        assert!(!s.give_up(format(Codec::H264, PAGE)), "nothing smaller");
        assert!(s.give_up(format(Codec::H264, LARGE)));
        assert_eq!(s.smaller(now), Some(Smaller::Ask(PAGE.0, PAGE.1)));
        assert!(!s.overdue(now));
        assert!(s.overdue(now + SIZE_ANSWER), "a host that never answers");
        assert!(!s.answered(true));
        assert!(!s.overdue(now + SIZE_ANSWER));
        assert_eq!(
            s.smaller(now),
            Some(Smaller::Redial),
            "asked once a session"
        );

        s.begin(Some(PAGE));
        assert_eq!(s.fit(Codec::H264, LARGE), PAGE, "remembered");
        assert_eq!(s.fit(Codec::H265, LARGE), LARGE);
        assert_eq!(s.fit(Codec::H264, (1280, 720)), (1280, 720));
        assert!(!s.answered(false), "nothing asked");
        s.smaller(now);
        assert!(s.answered(false), "refused");
        s.begin(None);
        assert_eq!(s.fit(Codec::H264, LARGE), LARGE, "the person's pick stands");
    }

    #[test]
    fn a_swap_waits_for_the_host_s_new_epoch() {
        let now = Instant::now();
        let swap = Swap::new(HD, 255, now);
        assert!(!swap.due(255, now));
        assert!(swap.due(0, now));
        assert!(swap.due(255, now + SWAP_BUDGET));
    }

    /// H.264 at 120 Hz: accepted as a track, then decoded in software, on the second player too.
    #[test]
    fn a_rate_the_hardware_does_not_reach_gives_the_codec_up() {
        let now = Instant::now();
        let format = Format {
            codec: Codec::H264,
            hz: 120,
            ..HD
        };
        let mut p = Player::new(format, now);
        open(&mut p, now, SOFTWARE);
        assert_eq!(p.tick(now), Some(Step::Stop));
        open(&mut p, now + REST, SOFTWARE);
        assert_eq!(p.tick(now + REST), Some(Step::GiveUp));
    }

    /// Packets start on a key frame once the track is open, one frame apart, whatever the capture
    /// times do; and a shown picture's stamp finds its capture time again.
    #[test]
    fn packets_start_on_a_key_frame_and_count_frames() {
        let now = Instant::now();
        let mut p = Player::new(HD, now);
        assert_eq!(p.feed(true, 1), None, "no player yet");
        open(&mut p, now, HARDWARE);
        assert!(p.take_ask(), "the stream's first key frame went by");
        assert!(!p.take_ask(), "asked once");
        assert_eq!(p.feed(false, 2), None, "a delta first");
        let first = p.feed(true, 1_000).unwrap();
        assert_eq!((first.pts, first.session), (0.0, 3));
        assert_eq!(p.on(Event::SessionChanged(4), now), None);
        let second = p.feed(false, 2_000_000).unwrap();
        assert_eq!((second.pts, second.session), (1.0 / 60.0, 4));
        assert_eq!(p.captured_us(first.pts), Some(1_000));
        assert_eq!(p.captured_us(second.pts), Some(2_000_000));
        assert_eq!(p.captured_us(2.0 / 60.0), None, "never fed");
        for i in 0..FED as u64 {
            assert!(p.feed(false, i).is_some());
        }
        assert_eq!(p.captured_us(first.pts), None, "no longer kept");
        assert_eq!(p.captured_us(2.0 / 60.0), Some(0));
    }

    #[test]
    fn a_lost_packet_waits_for_a_key_frame() {
        let now = Instant::now();
        let mut p = Player::new(HD, now);
        open(&mut p, now, HARDWARE);
        p.take_ask();
        assert!(p.feed(true, 0).is_some());
        for _ in 0..3 {
            assert_eq!(p.on(Event::AppendFailed(29), now), None);
        }
        assert!(p.take_ask());
        assert_eq!(p.feed(false, 1), None);
        p.on(Event::AppendFailed(29), now);
        assert!(!p.take_ask(), "still waiting for the one asked for");
        assert!(p.feed(true, 2).is_some());
    }

    #[test]
    fn a_player_that_refuses_every_key_frame_is_broken() {
        let now = Instant::now();
        let mut p = Player::new(HD, now);
        open(&mut p, now, HARDWARE);
        for i in 0..=u64::from(REFUSALS) {
            assert_eq!(p.tick(now), None);
            assert!(p.feed(true, i).is_some());
            p.on(Event::AppendFailed(36), now);
        }
        assert_eq!(p.tick(now), Some(Step::Stop));
    }

    /// Software decoding destroys the player and builds one more after a rest; software again
    /// gives the codec up.
    #[test]
    fn software_decoding_rebuilds_once_then_gives_up() {
        let now = Instant::now();
        let mut p = Player::new(HD, now);
        open(&mut p, now, SOFTWARE);
        assert_eq!(p.feed(true, 0), None);
        assert_eq!(p.tick(now), Some(Step::Stop));
        assert_eq!(p.tick(now), None, "the decoder needs its rest");
        open(&mut p, now + REST, SOFTWARE);
        assert_eq!(p.tick(now + REST), Some(Step::GiveUp));
        assert_eq!(p.tick(now + OPEN_BUDGET * 2), None, "said once");
        assert_eq!(p.decoding(), Some(Decoding::Software));
    }

    /// A mode read later counts as well.
    #[test]
    fn software_found_after_the_open_is_a_fault_too() {
        let now = Instant::now();
        let mut p = Player::new(HD, now);
        let unknown = Event::TrackOpen {
            session: 0,
            decoding: None,
        };
        open(&mut p, now, unknown);
        p.decodes(None);
        assert_eq!(p.tick(now), None, "a player that does not say plays on");
        p.decodes(Some(Decoding::Software));
        assert_eq!(p.tick(now), Some(Step::Stop));
    }

    #[test]
    fn a_size_the_tv_refuses_gives_up_at_once() {
        let now = Instant::now();
        let mut p = Player::new(HD, now);
        assert_eq!(p.tick(now), Some(Step::Start));
        p.on(Event::SourceClosed, now);
        p.on(Event::TrackAdded(INVALID_RESOLUTION), now);
        assert_eq!(p.tick(now), Some(Step::GiveUp));
    }

    /// A player that never opens is rebuilt, then given up: the stream never hangs on it.
    #[test]
    fn a_player_that_never_opens_is_given_up() {
        let mut now = Instant::now();
        let mut p = Player::new(HD, now);
        assert_eq!(p.tick(now), Some(Step::Start));
        now += OPEN_BUDGET;
        assert_eq!(p.tick(now), Some(Step::Stop));
        now += REST;
        assert_eq!(p.tick(now), Some(Step::Start));
        p.on(Event::SourceClosed, now);
        now += OPEN_BUDGET;
        assert_eq!(p.tick(now), Some(Step::GiveUp));
    }

    /// Ten seconds of pictures earn the next fault its own rebuild, and a track the TV closes
    /// opens again on a key frame.
    #[test]
    fn a_player_that_ran_well_is_rebuilt_again() {
        let mut now = Instant::now();
        let mut p = Player::new(HD, now);
        open(&mut p, now, SOFTWARE);
        assert_eq!(p.tick(now), Some(Step::Stop));
        now += REST;
        open(&mut p, now, HARDWARE);
        for i in 0..SOUND_SECS * 60 {
            assert!(p.feed(i == 0, i).is_some());
        }
        p.on(Event::TrackClosed, now);
        assert_eq!(p.feed(true, 0), None);
        p.take_ask();
        p.on(HARDWARE, now);
        assert!(p.take_ask());
        assert_eq!(p.feed(false, 0), None);
        p.on(Event::Failed(2), now);
        assert_eq!(p.tick(now), Some(Step::Stop));
    }
}
