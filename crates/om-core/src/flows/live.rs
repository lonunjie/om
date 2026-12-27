// SPDX-License-Identifier: MPL-2.0
//! Live location and status in a one-to-one chat (ADR-0405). Both are ordinary messages with a non-critical extension,
//! so there is no new event kind, object or validity rule.
//!
//! A live location is a `message.create` carrying `om.live-location.v1`; each move, and the end, is a `message.edit`
//! carrying the next version of it. Only the latest point is kept. A status is a `message.create` carrying
//! `om.status.v1`, shown apart from the chat and gone when it ends.

use super::*;
use crate::api::{LiveLocationView, LocationCardView, RejectReason};
use crate::present::{self, Extensions, Live};
use crate::state::{Msg, Purpose, Social};

/// `(lat_e7, lon_e7, accuracy_m)`.
pub(super) type Fix = (i32, i32, Option<u32>);

fn read(ext: Option<&str>) -> Option<Extensions> {
    let v = cbor::decode(&unhex(ext?).ok()?).ok()?;
    present::parse_extensions(Some(&v))
}

fn write(live: Live) -> Option<Hex> {
    let ext = Extensions {
        live: Some(live),
        ..Default::default()
    };
    present::extensions_value(&ext).map(|v| hex(&cbor::encode(&v)))
}

/// The live location a message states now.
pub(crate) fn live_of(m: &Msg) -> Option<Live> {
    read(m.ext.as_deref())?.live
}

/// When the status a message carries ends; `None` for any other message.
pub(crate) fn status_until(m: &Msg) -> Option<u64> {
    read(m.ext.as_deref())?.status_until_s
}

/// A live location of ours that is still running, on any of our devices.
fn running(m: &Msg, now_s: u64) -> Option<Live> {
    if !m.outgoing || m.lane || m.deleted {
        return None;
    }
    live_of(m).filter(|l| l.point.is_some() && l.until_s > now_s)
}

/// A live location of ours that has not been ended, even one whose time is up.
fn unended(m: &Msg) -> Option<Live> {
    running(m, 0)
}

/// A live location this device started and is still running: the one it may move.
pub(crate) fn shared_here(m: &Msg, now_s: u64) -> Option<u64> {
    m.operation_id.as_ref()?;
    running(m, now_s).map(|l| l.until_s)
}

/// The extensions of a received `message.create` with their end times bounded by our own clock, so a sender cannot ask
/// for a longer share or status than the app offers. The second value is when a status ends.
pub(super) fn bound_extensions(ext: Option<Hex>, now_s: u64) -> (Option<Hex>, Option<u64>) {
    let Some(parsed) = read(ext.as_deref()) else {
        return (ext, None);
    };
    if let Some(live) = parsed.live {
        let until_s = live
            .until_s
            .min(now_s + present::LIVE_MAX_S + present::END_SKEW_S);
        return (write(Live { until_s, ..live }), None);
    }
    let status = parsed
        .status_until_s
        .map(|u| u.min(now_s + present::STATUS_S + present::END_SKEW_S));
    (ext, status)
}

/// What an accepted edit does to a live location: the next version replaces it, never ending later and never starting
/// again once ended. An edit with no version makes the message ordinary text. Any other message is left as it is.
pub(super) fn apply_edit(ext: &mut Option<Hex>, edit: Option<&V>) {
    let Some(current) = read(ext.as_deref()).and_then(|x| x.live) else {
        return;
    };
    *ext = present::parse_extensions(edit)
        .and_then(|x| x.live)
        .and_then(|next| {
            write(Live {
                until_s: next.until_s.min(current.until_s),
                point: next.point.filter(|_| current.point.is_some()),
            })
        });
}

/// The view of a live location: the point only while the current text names exactly it, as for a location card.
pub(crate) fn view(live: Live, text: &str) -> Option<LiveLocationView> {
    let point = match live.point {
        Some((lat_e7, lon_e7, accuracy_m)) => {
            if !present::fallback_names_exactly(text, lat_e7, lon_e7) {
                return None;
            }
            Some(LocationCardView {
                lat_e7,
                lon_e7,
                geo: present::geo_token(lat_e7, lon_e7),
                accuracy_m,
                label: None,
            })
        }
        None => None,
    };
    Some(LiveLocationView {
        until: live.until_s.saturating_mul(1000),
        updated_at: 0,
        point,
        refused: false,
    })
}

fn valid((lat_e7, lon_e7, accuracy_m): Fix) -> bool {
    (-900_000_000..=900_000_000).contains(&lat_e7)
        && (-1_800_000_000..=1_800_000_000).contains(&lon_e7)
        && accuracy_m.is_none_or(|a| (1..=present::ACCURACY_MAX_M).contains(&a))
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    fn refuse(&mut self, op: &OperationId, kind: &str, reason: RejectReason) {
        self.record(op, kind, OutcomeClass::Rejected { reason }, None);
    }

    fn message_of(&self, conv: &str, message_id: &str) -> Option<&Msg> {
        self.st
            .app
            .relationships
            .get(conv)?
            .messages
            .iter()
            .find(|m| m.id == message_id && !m.lane)
    }

    pub(super) fn start_live_location(
        &mut self,
        op: &OperationId,
        conv: &str,
        fix: Fix,
        duration_s: u64,
        note: Option<&str>,
    ) -> Result<(), CoreError> {
        let kind = "StartLiveLocation";
        let now_s = self.now_s();
        let Some(rel) = self.st.app.relationships.get(conv) else {
            self.refuse(op, kind, RejectReason::NotFound);
            return Ok(());
        };
        if !valid(fix) || !present::LIVE_DURATIONS_S.contains(&duration_s) {
            self.refuse(op, kind, RejectReason::Invalid);
            return Ok(());
        }
        // One at a time in a chat: the running one is stopped first.
        if rel.messages.iter().any(|m| shared_here(m, now_s).is_some()) {
            self.refuse(op, kind, RejectReason::Conflict);
            return Ok(());
        }
        let token = present::geo_token(fix.0, fix.1);
        let text = match note.map(str::trim).filter(|n| !n.is_empty()) {
            Some(n) => format!("{n}\n{token}"),
            None => token,
        };
        if !present::fallback_names_exactly(&text, fix.0, fix.1) {
            self.refuse(op, kind, RejectReason::Invalid);
            return Ok(());
        }
        let ext = Extensions {
            live: Some(Live {
                until_s: now_s.saturating_add(duration_s),
                point: Some(fix),
            }),
            ..Default::default()
        };
        self.compose(op, kind, conv, Some(&text), vec![], Some(ext), None, &[])
    }

    pub(super) fn update_live_location(
        &mut self,
        op: &OperationId,
        conv: &str,
        message_id: &str,
        fix: Fix,
    ) -> Result<(), CoreError> {
        let kind = "UpdateLiveLocation";
        let now_s = self.now_s();
        let found = self
            .message_of(conv, message_id)
            .filter(|m| m.operation_id.is_some())
            .and_then(|m| running(m, now_s).map(|l| (l, m.text.clone(), m.social.live_refused)));
        let Some((live, text, refused)) = found else {
            self.refuse(op, kind, RejectReason::Expired);
            return Ok(());
        };
        if refused {
            self.refuse(op, kind, RejectReason::Unsupported);
            return Ok(());
        }
        let Some(old) = live.point else {
            return Ok(());
        };
        let token = present::geo_token(fix.0, fix.1);
        let text = text.replace(&present::geo_token(old.0, old.1), &token);
        if !valid(fix)
            || text.chars().count() > MAX_MESSAGE_CHARS
            || !present::fallback_names_exactly(&text, fix.0, fix.1)
        {
            self.refuse(op, kind, RejectReason::Invalid);
            return Ok(());
        }
        self.drop_sent_moves(conv, message_id);
        // Moves do not pile up: the next one waits for the last to leave, and the message itself first.
        let waiting = self.st.app.relationships.get(conv).is_some_and(|r| {
            r.messages.iter().any(|m| {
                (m.social.live_of.as_deref() == Some(message_id) || m.id == message_id)
                    && matches!(
                        m.delivery,
                        DeliveryState::PendingNetwork | DeliveryState::PendingReconciliation
                    )
            })
        });
        let (true, Some(target)) = (!waiting, self.event_target(conv, message_id)) else {
            self.refuse(op, kind, RejectReason::RateLimited);
            return Ok(());
        };
        let next = Live {
            until_s: live.until_s,
            point: Some(fix),
        };
        self.queue_live(op, kind, conv, message_id, target, &text, next, true)
    }

    pub(super) fn stop_live_location(
        &mut self,
        op: &OperationId,
        conv: &str,
        message_id: &str,
        note: &str,
    ) -> Result<(), CoreError> {
        let kind = "StopLiveLocation";
        let now_s = self.now_s();
        let Some(live) = self
            .message_of(conv, message_id)
            .and_then(unended)
        else {
            self.refuse(op, kind, RejectReason::Expired);
            return Ok(());
        };
        let note = note.trim();
        let target = message_id.strip_prefix("msg-").and_then(|h| h16(h).ok());
        let (Some(target), false) = (
            target,
            note.is_empty() || note.contains("geo:") || note.chars().count() > MAX_MESSAGE_CHARS,
        ) else {
            self.refuse(op, kind, RejectReason::Invalid);
            return Ok(());
        };
        let ended = Live {
            until_s: now_s.min(live.until_s),
            point: None,
        };
        self.queue_live(op, kind, conv, message_id, target, note, ended, false)
    }

    /// Queue the next version of a live location as a quiet `message.edit` and apply it here. This device stops sharing
    /// even when an end cannot be sent now (a blocked or closed chat).
    #[allow(clippy::too_many_arguments)]
    fn queue_live(
        &mut self,
        op: &OperationId,
        kind: &str,
        conv: &str,
        message_id: &str,
        target: [u8; 16],
        text: &str,
        live: Live,
        moving: bool,
    ) -> Result<(), CoreError> {
        let body = V::M(vec![
            (0, V::B(target.to_vec())),
            (1, events::rich_text(text)),
        ]);
        let ext = present::extensions_value(&Extensions {
            live: Some(live),
            ..Default::default()
        });
        let social = Social {
            quiet: true,
            live_of: moving.then(|| message_id.to_string()),
            ..Social::default()
        };
        let sent = self.queue_event_with(op, kind, conv, events::K_EDIT, body, ext, social)?;
        if sent.is_none() && moving {
            return Ok(());
        }
        if let Some(m) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .and_then(|r| r.messages.iter_mut().find(|m| m.id == message_id))
        {
            m.ext = write(live);
            m.text = text.to_string();
            if let Some((_, clock)) = sent {
                m.clock_ms = clock.physical_ms;
                m.clock_logical = clock.logical;
            }
            m.social.edited = true;
        }
        Ok(())
    }

    /// Forget the hidden entries of moves that have left: a later one replaces them, so a long share stays small and no
    /// trail of places is kept here.
    fn drop_sent_moves(&mut self, conv: &str, message_id: &str) {
        let held: Vec<String> = self
            .st
            .app
            .outbox
            .iter()
            .filter_map(|e| message_purpose(&e.purpose).map(|(_, m)| m.to_string()))
            .collect();
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.messages.retain(|m| {
                !(m.lane
                    && m.social.live_of.as_deref() == Some(message_id)
                    && m.queued_event.is_none()
                    && !matches!(
                        m.delivery,
                        DeliveryState::PendingNetwork | DeliveryState::PendingReconciliation
                    )
                    && !held.contains(&m.id))
            });
        }
    }

    pub(super) fn send_status(
        &mut self,
        op: &OperationId,
        conv: &str,
        text: &str,
        until_ms: u64,
    ) -> Result<(), CoreError> {
        let kind = "SendStatus";
        let now_s = self.now_s();
        if !self.st.app.relationships.contains_key(conv) {
            self.refuse(op, kind, RejectReason::NotFound);
            return Ok(());
        }
        let text = text.trim();
        let until_s = until_ms / 1000;
        if text.is_empty()
            || text.chars().count() > present::STATUS_MAX_CHARS
            || until_s <= now_s
            || until_s > now_s + present::STATUS_S + present::END_SKEW_S
        {
            self.refuse(op, kind, RejectReason::Invalid);
            return Ok(());
        }
        let ext = Extensions {
            status_until_s: Some(until_s),
            ..Default::default()
        };
        self.compose(op, kind, conv, Some(text), vec![], Some(ext), None, &[])
    }

    /// Whether the deposit for `purpose` carries a message that wakes nobody.
    pub(super) fn deposits_quietly(&self, purpose: &Purpose) -> bool {
        message_purpose(purpose)
            .and_then(|(conv, id)| {
                self.st
                    .app
                    .relationships
                    .get(conv)?
                    .messages
                    .iter()
                    .find(|m| m.id == id)
            })
            .is_some_and(|m| m.social.quiet)
    }

    /// An older Beacon refused the quiet deposit at `pos` and stored nothing. A move is dropped, and the chat remembers
    /// that moves cannot reach this person: sent the ordinary way, each one would announce a new message. A status or
    /// the end of a share is sent the ordinary way. Returns `false` when the entry is not one of these.
    pub(super) fn quiet_refused(&mut self, pos: usize) -> bool {
        let Some((conv, id)) = self
            .st
            .app
            .outbox
            .get(pos)
            .and_then(|e| message_purpose(&e.purpose))
            .map(|(c, m)| (c.to_string(), m.to_string()))
        else {
            return false;
        };
        let Some(r) = self.st.app.relationships.get_mut(&conv) else {
            return false;
        };
        let Some(m) = r.messages.iter_mut().find(|m| m.id == id && m.social.quiet) else {
            return false;
        };
        match m.social.live_of.clone() {
            Some(target) => {
                r.messages.retain(|m| m.id != id);
                if let Some(t) = r.messages.iter_mut().find(|m| m.id == target) {
                    t.social.live_refused = true;
                }
                self.st.app.outbox.remove(pos);
            }
            None => {
                m.social.quiet = false;
                if let Some(e) = self.st.app.outbox.get_mut(pos)
                    && let NetCall::Deposit { quiet, .. } = &mut e.call
                {
                    *quiet = false;
                }
            }
        }
        true
    }
}

/// The message a deposit carries, as `(conversation, message id)`.
fn message_purpose(purpose: &Purpose) -> Option<(&str, &str)> {
    match purpose {
        Purpose::DepositMessage {
            conversation_id,
            message_id,
            ..
        }
        | Purpose::DepositFan {
            conversation_id,
            message_id,
            ..
        } => Some((conversation_id, message_id)),
        _ => None,
    }
}
