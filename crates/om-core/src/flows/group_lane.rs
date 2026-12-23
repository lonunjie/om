//! The group relationship lane (ADR-0189 section 1.1): Invite, Accept and Decline as 1:1 `ConversationEvent`s of kinds
//! 15 to 18 inside the ordinary sealed 1:1 envelope. They are queued and delivered exactly like a message (same ratchet,
//! same fan-out, same retry) but are flagged `lane`, so they never appear in the timeline.

use super::*;
use crate::groups::GroupError;
use crate::groups::carriage::{self, LaneBody};

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// Build the lane event for `body` and queue it on the relationship. The relationship must be `Active` with a
    /// usable delivery key, as for any message; otherwise `relationship_unavailable` and nothing was queued.
    pub fn group_lane_queue(
        &mut self,
        conv: &str,
        body: &LaneBody,
    ) -> Result<Result<(), GroupError>, CoreError> {
        let no = |why| Ok(Err(GroupError(why)));
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return no("unknown_relationship");
        };
        if !(rel.state == RelState::Active && rel.peer_relays.primary().is_some() && !rel.blocked)
            || self.peer_target(rel).is_err()
        {
            return no("relationship_unavailable");
        }
        let (Some(canon), Some(account), Some(device_id)) = (
            rel.canon_id.as_deref().and_then(|c| h32(c).ok()),
            self.st.device.as_ref().map(|d| d.account_id),
            self.st.device.as_ref().map(|d| d.device_id),
        ) else {
            return no("relationship_unavailable");
        };
        let clock = Hlc::next(
            Hlc {
                physical_ms: rel.hlc_ms,
                logical: rel.hlc_logical,
            },
            self.now_ms,
        );
        let mid = self.rand16();
        let payload = match carriage::lane_event(mid, canon, account, device_id, clock, body) {
            Ok(p) => p,
            Err(e) => return Ok(Err(e)),
        };
        let now = self.now_ms;
        let rel = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .ok_or(CoreError::NotFound("conversation"))?;
        rel.messages.push(Msg {
            id: format!("msg-{}", hex(&mid)),
            outgoing: true,
            operation_id: None,
            text: String::new(),
            sent_at: now,
            delivery: DeliveryState::PendingNetwork,
            envelope: None,
            digest: hex(&crypto::sha256(&[&payload])),
            clock_ms: clock.physical_ms,
            clock_logical: clock.logical,
            deleted: false,
            queued_event: Some(hex(&payload)),
            fan: vec![],
            attachments: vec![],
            ext: None,
            lane: true,
            social: Social::default(),
        });
        rel.hlc_ms = clock.physical_ms;
        rel.hlc_logical = clock.logical;
        if let LaneBody::Invite { invite_id, .. } = body {
            self.ask_room_head_proof(conv);
            // The Welcome will have to prove every member, not only this person (ADR-0372).
            let app = &self.st.app;
            let room = (app.group_invites.get(&hex(invite_id))).map(|i| &i.conversation_id);
            let members = room.and_then(|r| app.carry_proofs_missing(r, &device_id).ok());
            for rel in members.unwrap_or_default() {
                self.ask_room_head_proof(&rel);
            }
        }
        self.release_queued(conv)?;
        Ok(Ok(()))
    }

    /// An authenticated inner payload of kind 15 to 18. Structural failure (not a valid lane event, wrong
    /// conversation or author, equivocation) is a rejection like any event. A well-formed event that the group layer
    /// refuses on its merits (an Accept for an unknown invite, a stale or foreign route, a credential the validated head
    /// does not commit to) is dropped with no state change and the payload is accepted, so it is not replayed.
    pub(super) fn on_group_lane(
        &mut self,
        conv: &str,
        bytes: &[u8],
        sender: [u8; 16],
        sibling: bool,
    ) -> Inner {
        let Ok((ev, body)) = carriage::parse_lane_event(bytes) else {
            return Inner::Rejected;
        };
        if sibling {
            // v1 rule (operator ruling 2026-11-18, Q-R2-2, D153): a lane event copied from one of our own other devices (an invite or accept
            // that sibling sent) is ignored and never half-applied; the device that sent it keeps the state. Own-device sync of lane events is not specified.
            return Inner::Accepted;
        }
        let now_s = self.now_s();
        let Some(r) = self.st.app.relationships.get(conv) else {
            return Inner::Rejected;
        };
        let (Some(canon), Ok(peer_account)) = (r.canon_id.as_deref(), h32(&r.peer_account_id))
        else {
            return Inner::Rejected;
        };
        if hex(&ev.conversation_id) != canon
            || ev.author_account != peer_account
            || ev.author_device != sender
            || r.equivocated.contains(&hex(&ev.event_id))
        {
            return Inner::Rejected;
        }
        if r.blocked {
            return Inner::Accepted;
        }
        let before = self.st.app.group_carriage.clone();
        let invite = matches!(body, LaneBody::Invite { .. });
        let accept = matches!(body, LaneBody::Accept { .. });
        if let Err(e) = self
            .st
            .app
            .carry_lane_in(conv, &ev.event_id, &sender, body, now_s)
        {
            self.st.app.group_carriage = before;
            if e.0 == "peer_head_stale" {
                return Inner::Held;
            }
            // A full queue is never a silent drop (report D71): the event is accepted so it is not replayed, and the loss is
            // counted so the person is told. Any other drop is a verification result, not a loss.
            if e.0 == "lane_full" {
                let o = &mut self.st.app.group_carriage.lane_overflow;
                let n = if invite {
                    &mut o.invites
                } else {
                    &mut o.replies
                };
                *n = n.saturating_add(1);
            }
        } else if accept {
            self.ask_room_head_proof(conv);
        }
        Inner::Accepted
    }
}
