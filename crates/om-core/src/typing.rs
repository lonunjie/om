// SPDX-License-Identifier: MPL-2.0
//! Typing hints on an already open direct channel (ADR-0204, the metadata ruling ADR-0235, adopted for engineering by
//! ADR-0288). Pure and sans-IO: the caller passes a monotonic `now` in milliseconds and carries the frames.
//!
//! * Off in both directions until the person turns a direction on ([`TypingPrefs`] defaults to both off). Under Maximum
//!   Privacy, turning a direction on needs a separate acknowledgement that activity timing is shared with the contact.
//! * A hint is never a reason to open a connection: [`TypingSender`] only answers "send this frame now?" for a channel the
//!   caller already has open for another reason, and only for a 1:1 relationship channel (never a Room, never an invite).
//! * A start lives at most [`SHOW_MS`] on the receiver, measured on the receiver's own monotonic clock (no peer time).
//!   The sender refreshes no more often than every [`REFRESH_MS`]; the receiver ignores starts that come faster.
//! * Nothing here is persisted, logged, synced or turned into an event; only the two switches are stored, device-local.

use crate::api::PrivacyPolicyLevel;
use serde::{Deserialize, Serialize};

/// How long one accepted start keeps the hint visible.
pub const SHOW_MS: u64 = 8_000;
/// The shortest gap between two starts (sender) and between two accepted starts (receiver).
pub const REFRESH_MS: u64 = 4_000;

/// The two device-local switches of one identity profile. Both off by default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TypingPrefs {
    /// Let contacts see when I am typing.
    #[serde(default)]
    pub send: bool,
    /// Show me when a contact is typing.
    #[serde(default)]
    pub show: bool,
}

impl TypingPrefs {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PrefsRefusal {
    /// Maximum Privacy: turning a direction on needs the separate acknowledgement that timing is shared.
    AcknowledgementNeeded,
}

/// Core's answer when the separate acknowledgement is needed (Maximum Privacy). The confirm surface hands `ticket` back
/// with the same request; Core minted it, binds it to the exact change it refused, spends it on the next change attempt
/// whether or not it matches, and lets it lapse after [`ACK_TTL_MS`] (UI-11's single-use confirmation, kept engine-local
/// because the switches are not a platform intent).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct AcknowledgementNeeded {
    pub ticket: u64,
}

/// How long an acknowledgement ticket stays valid (the UI-11 confirmation lifetime).
pub const ACK_TTL_MS: u64 = 5 * 60 * 1000;

/// The switches after a requested change. Turning a direction off always works. Under Maximum Privacy, any direction that
/// goes from off to on needs `acknowledged`; the other levels need only the request itself (each direction is its own
/// switch, so showing never turns sending on).
pub fn apply_prefs(
    level: Option<PrivacyPolicyLevel>,
    current: TypingPrefs,
    wanted: TypingPrefs,
    acknowledged: bool,
) -> Result<TypingPrefs, PrefsRefusal> {
    let turning_on = (wanted.send && !current.send) || (wanted.show && !current.show);
    if turning_on && level == Some(PrivacyPolicyLevel::Maximum) && !acknowledged {
        return Err(PrefsRefusal::AcknowledgementNeeded);
    }
    Ok(wanted)
}

/// One open channel's sending side. Starts are rate limited; a stop is sent only if a start may still be showing.
#[derive(Clone, Debug, Default)]
pub struct TypingSender {
    last_start: Option<u64>,
    showing: bool,
}

impl TypingSender {
    /// The person typed. `Some(true)` means send a start now. `allowed` is false when sending is off, the channel is not a
    /// bound 1:1 relationship channel, or the relationship is not active; then nothing is sent and the state is cleared.
    pub fn input(&mut self, now: u64, allowed: bool) -> Option<bool> {
        if !allowed {
            self.showing = false;
            return None;
        }
        let due = self
            .last_start
            .is_none_or(|last| now.saturating_sub(last) >= REFRESH_MS);
        if !due {
            return None;
        }
        self.last_start = Some(now);
        self.showing = true;
        Some(true)
    }

    /// The person sent, cleared or left the text. `Some(false)` means send a stop now. The refresh clock is kept, so a new
    /// start still waits for [`REFRESH_MS`] after the last one.
    pub fn done(&mut self, now: u64) -> Option<bool> {
        let live = self.showing
            && self
                .last_start
                .is_some_and(|last| now.saturating_sub(last) < SHOW_MS);
        self.showing = false;
        live.then_some(false)
    }

    /// The channel closed: nothing is queued for later.
    pub fn closed(&mut self) {
        *self = Self::default();
    }
}

/// One open channel's receiving side, on the receiver's own monotonic clock.
#[derive(Clone, Debug, Default)]
pub struct TypingReceiver {
    last_accepted: Option<u64>,
    until: Option<u64>,
}

impl TypingReceiver {
    /// A typing frame arrived. `allowed` is false when showing is off, the channel is not a bound 1:1 relationship channel,
    /// or the relationship is not active: the frame is dropped silently and any hint is cleared.
    pub fn frame(&mut self, start: bool, now: u64, allowed: bool) {
        if !allowed || !start {
            self.until = None;
            return;
        }
        let accept = self
            .last_accepted
            .is_none_or(|last| now.saturating_sub(last) >= REFRESH_MS);
        if accept {
            self.last_accepted = Some(now);
            self.until = Some(now.saturating_add(SHOW_MS));
        }
    }

    /// Whether to show the hint now.
    pub fn visible(&self, now: u64) -> bool {
        self.until.is_some_and(|until| now < until)
    }

    /// Milliseconds until the hint hides by itself (0 when it is not showing), so a view can schedule one re-check.
    pub fn remaining(&self, now: u64) -> u64 {
        self.until.map_or(0, |until| until.saturating_sub(now))
    }

    /// Showing was turned off, the contact was blocked, or the channel closed.
    pub fn clear(&mut self) {
        self.until = None;
    }

    /// The channel closed: forget everything.
    pub fn closed(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use PrivacyPolicyLevel as L;

    const ON: TypingPrefs = TypingPrefs {
        send: true,
        show: true,
    };
    const OFF: TypingPrefs = TypingPrefs {
        send: false,
        show: false,
    };

    #[test]
    fn type_03_off_by_default_and_each_direction_alone() {
        assert_eq!(TypingPrefs::default(), OFF);
        for level in [
            None,
            Some(L::Recommended),
            Some(L::Hardened),
            Some(L::Custom),
        ] {
            let show_only = TypingPrefs {
                send: false,
                show: true,
            };
            assert_eq!(apply_prefs(level, OFF, show_only, false), Ok(show_only));
            assert_eq!(apply_prefs(level, OFF, ON, false), Ok(ON));
        }
    }

    #[test]
    fn type_03_maximum_needs_the_separate_acknowledgement() {
        let max = Some(L::Maximum);
        let send = TypingPrefs {
            send: true,
            show: false,
        };
        assert_eq!(
            apply_prefs(max, OFF, send, false),
            Err(PrefsRefusal::AcknowledgementNeeded)
        );
        assert_eq!(apply_prefs(max, OFF, send, true), Ok(send));
        // turning off never needs it, and keeping what is already on does not ask again
        assert_eq!(apply_prefs(max, ON, OFF, false), Ok(OFF));
        assert_eq!(apply_prefs(max, send, send, false), Ok(send));
        assert_eq!(
            apply_prefs(max, send, ON, false),
            Err(PrefsRefusal::AcknowledgementNeeded)
        );
    }

    #[test]
    fn type_02_sender_refreshes_no_faster_than_four_seconds() {
        let mut s = TypingSender::default();
        assert_eq!(s.input(0, true), Some(true));
        assert_eq!(s.input(3_000, true), None);
        assert_eq!(s.input(3_999, true), None);
        assert_eq!(s.input(4_000, true), Some(true));
        assert_eq!(s.input(8_000, true), Some(true));
        // stop after a live start, then no new start until the refresh gap has passed
        assert_eq!(s.done(9_000), Some(false));
        assert_eq!(s.done(9_100), None);
        assert_eq!(s.input(10_000, true), None);
        assert_eq!(s.input(12_000, true), Some(true));
        // a stop after the hint has expired anyway is not sent
        assert_eq!(s.done(20_000), None);
    }

    #[test]
    fn type_02_sender_sends_nothing_when_not_allowed() {
        let mut s = TypingSender::default();
        assert_eq!(s.input(0, false), None);
        assert_eq!(s.done(1), None);
        assert_eq!(s.input(0, true), Some(true));
        assert_eq!(s.input(5_000, false), None);
        assert_eq!(s.done(5_001), None);
        s.closed();
        assert_eq!(s.input(5_002, true), Some(true));
    }

    #[test]
    fn type_02_receiver_keeps_one_hint_until_last_accepted_start_plus_eight() {
        let mut r = TypingReceiver::default();
        r.frame(true, 0, true);
        r.frame(true, 4_000, true);
        r.frame(true, 8_000, true);
        assert!(r.visible(15_999));
        assert_eq!(r.remaining(15_000), 1_000);
        assert!(!r.visible(16_000));
        assert_eq!(r.remaining(16_000), 0);
        // a start 3 s after an accepted one is ignored (it does not extend the hint)
        let mut r = TypingReceiver::default();
        r.frame(true, 0, true);
        r.frame(true, 3_000, true);
        assert!(r.visible(7_999));
        assert!(!r.visible(8_000));
    }

    #[test]
    fn type_02_stop_loss_reorder_and_closure() {
        let mut r = TypingReceiver::default();
        // stop before any start: nothing to show
        r.frame(false, 0, true);
        assert!(!r.visible(0));
        r.frame(true, 1, true);
        r.frame(false, 2, true);
        assert!(!r.visible(2));
        // a lost stop expires by itself
        r.frame(true, 10_000, true);
        assert!(r.visible(17_999));
        assert!(!r.visible(18_000));
        // channel closed
        r.frame(true, 30_000, true);
        r.closed();
        assert!(!r.visible(30_001));
        // showing turned off while a hint was up
        r.frame(true, 40_000, true);
        r.frame(true, 45_000, false);
        assert!(!r.visible(45_001));
    }

    #[test]
    fn type_03_receiver_shows_nothing_when_not_allowed() {
        let mut r = TypingReceiver::default();
        r.frame(true, 0, false);
        assert!(!r.visible(0));
    }
}
