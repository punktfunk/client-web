//! Which access units the page decodes after a loss, and what it asks the host for. The hold
//! itself is `punktfunk_core::reanchor`; this is the frame-index bookkeeping around it, and who
//! raised the hold.

use punktfunk_core::client::FeedbackOut;
use punktfunk_core::packet::{FLAG_SOF, RFI_MAX_RANGE};
use punktfunk_core::quic::v2::dgram::Feedback;
use punktfunk_core::reanchor::{Admission, AuAdmission, DecoderClass, ReanchorGate};
use std::time::{Duration, Instant};

/// The post-loss hold, and whether the page raised it on an unbroken stream rather than a loss.
///
/// The page's own holds come from its decoder: an error streak, or a rebuilt decoder's ask.
/// Their keyframe asks, the hold's re-asks included, go to the bitrate driver as a starved
/// decoder's, which a lower rate cannot feed. Core's `RecoveryDriver` keeps the same flag.
pub struct Freeze {
    gate: ReanchorGate,
    own: bool,
}

impl Default for Freeze {
    /// Open, for a session whose reassembler has dropped nothing yet.
    fn default() -> Freeze {
        Freeze {
            gate: ReanchorGate::new(0),
            own: false,
        }
    }
}

impl Freeze {
    /// One gate event; `page` when the page's decoder raised it, not the wire. An event that
    /// arms decides who holds: the page keeps a hold it raised on an open gate or already held.
    pub fn step<T>(&mut self, page: bool, event: impl FnOnce(&mut ReanchorGate) -> T) -> T {
        let (arms, held) = (self.gate.arms(), self.gate.is_holding());
        let out = event(&mut self.gate);
        if self.gate.arms() != arms {
            self.own = page && (self.own || !held);
        }
        out
    }

    /// A keyframe ask this hold makes now is a starved decoder's, not a loss's.
    pub fn starved(&self) -> bool {
        self.own
    }
}

/// Frames skipped when `got` is ahead of `expected`, else `None`. Indices wrap: a small
/// forward difference is a gap, the top half of the space is a straggler already passed.
fn index_gap(expected: u32, got: u32) -> Option<u32> {
    let ahead = got.wrapping_sub(expected);
    (ahead != 0 && ahead < u32::MAX / 2).then_some(ahead)
}

/// What one access unit's frame index says about loss.
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// In order, or the first: decode it.
    Deliver,
    /// This many frames went missing before it: hold, and remember the range to ask for.
    Gap(u32),
    /// Behind one already decoded: decoding it would rewind the decoder. Skip it.
    Straggler,
}

/// Advance the expected index past `index`, widening `pending` over a gap. The oldest range not
/// yet asked for keeps its start: the host invalidates everything since it anyway.
pub fn on_index(next: &mut Option<u32>, pending: &mut Option<(u32, u32)>, index: u32) -> Step {
    let Some(exp) = *next else {
        *next = Some(index.wrapping_add(1));
        return Step::Deliver;
    };
    if index == exp {
        *next = Some(exp.wrapping_add(1));
        return Step::Deliver;
    }
    match index_gap(exp, index) {
        Some(gap) => {
            let first = pending.map_or(exp, |(first, _)| first);
            *pending = Some((first, index.wrapping_sub(1)));
            *next = Some(index.wrapping_add(1));
            Step::Gap(gap)
        }
        None => Step::Straggler,
    }
}

/// Whether Samsung's player takes the unit at `index`, `gap` frames after the one before it. It
/// shows every picture it decodes, so a picture must not reach it broken: after a loss it gets
/// nothing until a key frame or the host's anchor. Called for every unit, in order.
pub fn admit(rule: &mut AuAdmission, index: u32, gap: u32, flags: u32, key: bool) -> Admission {
    let sof = if key { u32::from(FLAG_SOF) } else { 0 };
    let step = rule.note(index, gap, flags | sof, DecoderClass::Strict, None);
    if let Some(e) = step.ended {
        println!(
            "punktfunk-web: {} frames from {} withheld until {:?} {index}",
            e.withheld, e.first, e.by
        );
    }
    step
}

/// Samsung's player took the unit at `index`: the confirmation to send. The host keeps a
/// confirmed picture, and codes the frame after a late loss report from it. The player shows
/// what it takes, so a key frame or an anchor that restarts the chain counts as decoded at once.
pub fn taken(asks: &mut FeedbackOut, index: u32, flags: u32, key: bool) -> Option<Feedback> {
    let sof = if key { u32::from(FLAG_SOF) } else { 0 };
    asks.decoded(index, flags | sof, false)
        .or_else(|| asks.lifted(true))
}

/// What to send once the throttle opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    Keyframe,
    Rfi(u32, u32),
}

/// An IDR the hold wants outranks the lost range, and a range wider than any encoder's history
/// is asked as an IDR too.
pub fn take_ask(want_keyframe: bool, pending: &mut Option<(u32, u32)>) -> Option<Ask> {
    if want_keyframe {
        *pending = None;
        return Some(Ask::Keyframe);
    }
    let (first, last) = pending.take()?;
    Some(
        if last.wrapping_sub(first).wrapping_add(1) > RFI_MAX_RANGE {
            Ask::Keyframe
        } else {
            Ask::Rfi(first, last)
        },
    )
}

/// One recovery ask per window, as every other client does: a burst of gaps must not storm the
/// control stream, and the host coalesces further.
const ASK_THROTTLE: Duration = Duration::from_millis(100);

/// One pump's recovery datagrams, through `send`: the ask that is due, unless the last went out
/// inside [`ASK_THROTTLE`], then the open ask's copy when its time has come. Returns the new ask.
pub fn pump_asks(
    want_keyframe: bool,
    pending: &mut Option<(u32, u32)>,
    last_ask: &mut Option<Instant>,
    asks: &mut FeedbackOut,
    now: Instant,
    mut send: impl FnMut(&Feedback),
) -> Option<Ask> {
    let throttled = last_ask.is_some_and(|t| now.duration_since(t) < ASK_THROTTLE);
    let ask = if throttled {
        None
    } else {
        take_ask(want_keyframe, pending)
    };
    if let Some(ask) = ask {
        *last_ask = Some(now);
        let range = match ask {
            Ask::Keyframe => None,
            Ask::Rfi(first, last) => Some((first, last)),
        };
        send(&asks.ask(range, range.is_none(), now));
    }
    if let Some(again) = asks.resend(now) {
        send(&again);
    }
    ask
}

#[cfg(test)]
mod tests {
    use super::*;
    use punktfunk_core::packet::{USER_FLAG_RECOVERY_ANCHOR, USER_FLAG_RECOVERY_POINT};

    /// Every unit the player takes is confirmed, a restart of the chain included. Withheld
    /// units never reach `taken`, so the mask leaves them out.
    #[test]
    fn the_player_confirms_what_it_takes() {
        let mut asks = FeedbackOut::default();
        asks.no_wave(true);
        let mut acked = |index, flags, key| {
            let fb = taken(&mut asks, index, flags, key).expect("a confirmation");
            assert!(fb.no_wave && !fb.keyframe && fb.invalidate.is_none());
            fb.acked
        };
        assert_eq!(acked(0, 0, true), Some((0, 0)), "the opening key frame");
        assert_eq!(acked(1, 0, false), Some((1, 0b1)));
        assert_eq!(
            acked(5, USER_FLAG_RECOVERY_ANCHOR, false),
            Some((5, 0b11000)),
            "the anchor after 2..=4 were lost or withheld"
        );
        assert_eq!(acked(6, 0, false), Some((6, 0b110001)));
    }

    #[test]
    fn a_gap_names_the_lost_range_until_it_is_asked() {
        let (mut next, mut pending) = (None, None);
        assert_eq!(on_index(&mut next, &mut pending, 10), Step::Deliver);
        assert_eq!(on_index(&mut next, &mut pending, 11), Step::Deliver);
        assert_eq!(on_index(&mut next, &mut pending, 14), Step::Gap(2));
        assert_eq!(pending, Some((12, 13)));
        // A second gap before the ask widens the range; its start stays the oldest loss.
        assert_eq!(on_index(&mut next, &mut pending, 17), Step::Gap(2));
        assert_eq!(pending, Some((12, 16)));
        assert_eq!(on_index(&mut next, &mut pending, 13), Step::Straggler);
        assert_eq!(take_ask(false, &mut pending), Some(Ask::Rfi(12, 16)));
        assert_eq!(take_ask(false, &mut pending), None, "asked once");
    }

    /// Nothing between a loss and the picture that repairs it reaches Samsung's player. A key
    /// frame is known by its bytes, whatever its flags say, and a wave is not enough: the player
    /// would show it sweeping, so it asks for a key frame.
    #[test]
    fn a_player_gets_nothing_between_a_loss_and_its_repair() {
        let mut rule = AuAdmission::default();
        let mut admit = |index, gap, flags, key| {
            let step = admit(&mut rule, index, gap, flags, key);
            (!step.withhold, step.ask_keyframe)
        };
        assert_eq!(admit(1, 0, 0, false), (true, false));
        assert_eq!(admit(4, 2, 0, false), (false, false), "names the lost ones");
        assert_eq!(admit(5, 0, 0, false), (false, false));
        assert_eq!(admit(6, 0, USER_FLAG_RECOVERY_ANCHOR, false), (true, false));
        assert_eq!(admit(7, 0, 0, false), (true, false));
        assert_eq!(admit(9, 1, USER_FLAG_RECOVERY_POINT, false), (false, true));
        assert_eq!(admit(10, 0, 0, false), (false, true), "asks until it comes");
        assert_eq!(admit(11, 0, 0, true), (true, false));
        assert_eq!(admit(12, 0, 0, false), (true, false));
    }

    #[test]
    fn an_idr_outranks_the_range_and_a_wide_range_asks_for_one() {
        let mut pending = Some((5, 9));
        assert_eq!(take_ask(true, &mut pending), Some(Ask::Keyframe));
        assert_eq!(pending, None, "the IDR repairs the range too");
        let mut wide = Some((0, RFI_MAX_RANGE));
        assert_eq!(take_ask(false, &mut wide), Some(Ask::Keyframe));
    }

    /// The pump around a loss: the gap's range goes out numbered, its copy once a repeat period,
    /// and nothing more once the anchor after it arrives. A second gap waits out the throttle,
    /// then goes out under the next number.
    #[test]
    fn a_lost_range_is_asked_repeated_and_dropped_when_its_anchor_arrives() {
        // One frame at 60 Hz, up to the next whole millisecond.
        const PERIOD_MS: u64 = 17;
        let t0 = Instant::now();
        let (mut next, mut pending, mut last_ask) = (None, None, None);
        let mut asks = FeedbackOut::default();
        asks.set_refresh(60);
        // One pump `ms` after the first: the frames that landed, then what it sends.
        let mut pump = |ms: u64, frames: &[(u32, u32)]| {
            for &(index, flags) in frames {
                on_index(&mut next, &mut pending, index);
                asks.on_frame(index, flags);
            }
            let mut sent = Vec::new();
            let now = t0 + Duration::from_millis(ms);
            pump_asks(false, &mut pending, &mut last_ask, &mut asks, now, |fb| {
                sent.push((fb.ask, fb.keyframe, fb.invalidate));
            });
            sent
        };
        let first = (1, false, Some((12, 13)));
        assert_eq!(pump(0, &[(10, 0), (11, 0)]), [], "nothing lost");
        assert_eq!(pump(1, &[(14, 0)]), [first]);
        assert_eq!(pump(PERIOD_MS, &[]), [], "inside the period");
        assert_eq!(pump(1 + PERIOD_MS, &[(15, 0)]), [first], "its copy");
        assert_eq!(pump(1 + 2 * PERIOD_MS, &[]), [first], "and the next");
        let anchor = (16, USER_FLAG_RECOVERY_ANCHOR);
        assert_eq!(pump(1 + 3 * PERIOD_MS, &[anchor]), [], "answered");
        assert_eq!(pump(60, &[(18, 0)]), [], "inside the throttle");
        assert_eq!(pump(101, &[]), [(2, false, Some((17, 17)))]);
    }

    /// A hold the page raised on an open gate asks as starved, its backstop re-ask too, until a
    /// loss re-arms it.
    #[test]
    fn a_page_hold_asks_starved_until_a_loss_re_arms_it() {
        use punktfunk_core::reanchor::REANCHOR_FREEZE_MAX;
        let t0 = Instant::now();
        let mut f = Freeze::default();
        f.step(true, |g| g.arm(t0));
        assert!(f.starved(), "a rebuilt decoder's ask");
        assert!(f.step(false, |g| g.poll(0, t0 + REANCHOR_FREEZE_MAX)));
        assert!(f.starved(), "the backstop re-ask of the page's hold");
        f.step(false, |g| g.arm_expecting_drops(t0, 2));
        assert!(!f.starved(), "a gap makes the hold the loss's");
        assert!(f.step(false, |g| g.poll(9, t0 + REANCHOR_FREEZE_MAX)));
        assert!(!f.starved(), "a drop climb is a loss");
    }

    /// The page's streak inside a loss's hold leaves it the loss's; on an open gate it is the
    /// page's.
    #[test]
    fn a_no_output_streak_is_the_page_s_only_on_an_open_gate() {
        let t0 = Instant::now();
        let mut f = Freeze::default();
        f.step(false, |g| g.arm_expecting_drops(t0, 1));
        let trips = (0..3)
            .filter(|_| f.step(true, |g| g.on_no_output(t0)))
            .count();
        assert_eq!(trips, 1);
        assert!(!f.starved(), "held by a loss");
        f.step(false, |g| g.on_decoded(u32::from(FLAG_SOF), true, t0));
        let trips = (0..3)
            .filter(|_| f.step(true, |g| g.on_no_output(t0)))
            .count();
        assert_eq!(trips, 1);
        assert!(f.starved(), "raised on an open gate");
    }

    #[test]
    fn the_index_wraps() {
        let (mut next, mut pending) = (Some(u32::MAX), None);
        assert_eq!(on_index(&mut next, &mut pending, 1), Step::Gap(2));
        assert_eq!(pending, Some((u32::MAX, 0)));
    }
}
