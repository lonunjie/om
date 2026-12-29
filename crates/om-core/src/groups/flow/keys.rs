// SPDX-License-Identifier: MPL-2.0
//! Regular key updates in larger Rooms (ADR-0331; ADR-0314 decision 3, rules 3.2 and 3.3).
//!
//! In a profile-4 Room a device refreshes its own leaf with an MLS Commit that has no proposals (so it carries an
//! update path, RFC 9420 section 12.4), bound by a kind-5 `GroupCommitBinding` and carried as a `key_update` frame
//! (kind 11). No ACS field changes: the head's `mls_epoch_ref` is re-anchored to the new epoch without a
//! `state_version` bump, the departure ADR-0330 made for the in-place move.
//!
//! When a device sends one is the host's call, from [`AppState::group_key_updates_due`]: a device that joined the Room
//! and has not refreshed its leaf yet (rule 3.2: its first Commit is an update), and, above 256 leaves, a device whose
//! last refresh is about 30 days old, at a random point within the day before it falls due (rule 3.3). Sending needs
//! the larger-Rooms switch (ADR-0324), which is off in every release. Receiving does not: every device decides a
//! received key update from the Room's profile alone, so devices with different switches never disagree.

use super::*;
use crate::groups::binding::{KIND_KEY_UPDATE, claimed_signer, verify_binding};
use crate::groups::migration::HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE;

/// Above this many leaves a device refreshes its own leaf at least every [`KEY_UPDATE_PERIOD_MS`] (rule 3.3).
pub const KEY_UPDATE_LEAF_THRESHOLD: usize = 256;
/// Rule 3.3: at least every 30 days.
pub const KEY_UPDATE_PERIOD_MS: u64 = 30 * 24 * 60 * 60 * 1000;
/// Rule 3.3: at a random time within a day of when it falls due (drawn before, so it is never late).
pub const KEY_UPDATE_JITTER_MS: u64 = 24 * 60 * 60 * 1000;

/// Whether a Room on `profile` takes key updates. Only profile 4 (ADR-0314 decision 3); every other profile drops one.
pub(crate) fn takes_key_updates(profile: u64) -> bool {
    profile == HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE
}

impl AppState {
    /// Record that this device's leaf in `conv` is fresh now (created the Room, moved it, or refreshed it): the next
    /// update falls due 30 days on, less a random part of a day.
    pub(super) fn group_key_refreshed(&mut self, conv: &[u8], now_ms: u64, rng: &mut dyn RngCore) {
        let jitter = rng.next_u64() % KEY_UPDATE_JITTER_MS;
        let due = now_ms.saturating_add(KEY_UPDATE_PERIOD_MS - jitter);
        self.group_key_due.insert(h(conv), due);
    }

    /// Where this device's leaf was not refreshed by this device yet (an in-place move counts as a refresh for the
    /// coordinator and resets nobody else's due time; members that were there before keep the leaf they had).
    pub(super) fn group_key_known(&mut self, conv: &[u8], now_ms: u64, rng: &mut dyn RngCore) {
        if !self.group_key_due.contains_key(&h(conv)) {
            self.group_key_refreshed(conv, now_ms, rng);
        }
    }

    /// The Rooms in which this device should send a key update now, in ConversationID order. Empty unless the host
    /// turned larger Rooms on. A Room with an open journal entry is left out (it would be refused `journal_busy`).
    pub fn group_key_updates_due(
        &self,
        engine: &dyn GroupCrypto,
        now_ms: u64,
        large_rooms: bool,
    ) -> Vec<Vec<u8>> {
        if !large_rooms {
            return Vec::new();
        }
        let mut out = Vec::new();
        for conv_hex in self.group_mls_ids.keys() {
            let Ok(conv) = unhex(conv_hex) else { continue };
            let Ok(gid) = self.group_mls_id(&conv) else {
                continue;
            };
            if !matches!(engine.group_profile(&gid), Ok(p) if takes_key_updates(p)) {
                continue;
            }
            if self
                .group_journal
                .values()
                .any(|e| &e.conversation_id == conv_hex && !e.state.is_terminal())
            {
                continue;
            }
            let due = match self.group_key_due.get(conv_hex) {
                // Rule 3.2: joined and never refreshed here.
                None => true,
                Some(at) => {
                    now_ms >= *at
                        && engine
                            .members(&gid)
                            .is_ok_and(|m| m.len() > KEY_UPDATE_LEAF_THRESHOLD)
                }
            };
            if due {
                out.push(conv);
            }
        }
        out
    }

    /// `GroupIntent::UpdateKeys`: refresh this device's own leaf (ADR-0331). Refused `large_rooms_off` unless the host
    /// turned larger Rooms on, `key_update_not_allowed` in a Room that is not on profile 4, and `journal_busy` while
    /// another Commit of this Room is open. Published and accepted like a Commit (`CommitPrepared`).
    pub(super) fn group_update_keys(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        if !ctx.large_rooms {
            return err("large_rooms_off");
        }
        let gid = self.group_mls_id(conv)?;
        if !takes_key_updates(mls(ctx.engine.group_profile(&gid))?) {
            return err("key_update_not_allowed");
        }
        let mut id = [0u8; 16];
        ctx.rng.fill_bytes(&mut id);
        let (intent_id, p) = self.group_journal_prepare_key_update(
            conv,
            id,
            &mut *ctx.engine,
            &mut CryptoEnv {
                rng: &mut *ctx.rng,
                now_ms: ctx.now_ms,
            },
            ctx.signer,
        )?;
        let me = h(ctx.engine.device_id());
        let wire = std::sync::Arc::new(GroupWire::KeyUpdate {
            conversation_id: h(conv),
            signed_binding: h(&p.signed_binding),
            commit: h(&p.commit),
        });
        rep.out.extend(
            self.group_leaf_targets(&h(conv), ctx.now_ms / 1000)
                .iter()
                .filter(|(d, _)| **d != me)
                .filter_map(|(d, r)| {
                    Some(Outbound {
                        to: Target::Device {
                            account: unhex(&r.account).ok()?,
                            device: unhex(d).ok()?,
                        },
                        wire: wire.clone(),
                    })
                }),
        );
        rep.events.push(GroupEvent::CommitPrepared { intent_id });
        Ok(())
    }

    /// A received key update. The committer is the binding's signer, verified under the key this device's own
    /// directory holds, still authorized for the Room, and its refreshed leaf must carry its own attestation; the
    /// journal checks and applies the rest.
    pub(super) fn group_key_update_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        signed_binding: &[u8],
        commit: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let gid = self.group_mls_id(conv)?;
        if !takes_key_updates(mls(ctx.engine.group_profile(&gid))?) {
            rep.events
                .push(GroupEvent::Dropped("key_update_not_allowed"));
            return Ok(());
        }
        let dir = self.group_dir(conv);
        let committer = claimed_signer(signed_binding).ok_or(GroupError("malformed"))?;
        let Some(rec) = dir.get(&h(&committer)).cloned() else {
            rep.events.push(GroupEvent::Dropped("unknown_committer"));
            return Ok(());
        };
        let pk = un(&rec.pk)?;
        if !self.group_commit_authorized(&h(conv), &un(&rec.account)?, &committer, &pk) {
            rep.events
                .push(GroupEvent::Dropped("committer_not_authorized"));
            return Ok(());
        }
        let bound = verify_binding(signed_binding, &pk)?.binding;
        if bound.binding_kind != KIND_KEY_UPDATE || bound.conversation_id != conv {
            rep.events
                .push(GroupEvent::Dropped("binding_kind_mismatch"));
            return Ok(());
        }
        // Our own update coming back cannot be opened by its author; the journal recognises it before inspecting.
        if committer != ctx.engine.device_id()
            && let Ok(ci) = ctx.engine.inspect_commit(&gid, commit)
            && let Some(leaf) = &ci.committer_leaf
            && (leaf.device != committer
                || !crate::groups::endpoint::leaf_attested(
                    &pk,
                    &leaf.device,
                    &leaf.signature_key,
                    &leaf.attestation,
                ))
        {
            rep.events
                .push(GroupEvent::Dropped("committer_leaf_unbound"));
            return Ok(());
        }
        let out = self.group_receive_key_update(
            signed_binding,
            &pk,
            commit,
            &mut *ctx.engine,
            &mut CryptoEnv {
                rng: &mut *ctx.rng,
                now_ms: ctx.now_ms,
            },
        )?;
        match out {
            ReceiveOutcome::Applied { superseded, .. } => {
                if let Some(intent_id) = superseded {
                    rep.events.push(GroupEvent::CommitSuperseded { intent_id });
                }
            }
            ReceiveOutcome::OwnCandidate(id) => self.group_commit_accepted(ctx, &id, rep)?,
            ReceiveOutcome::Duplicate | ReceiveOutcome::Loses => {}
        }
        Ok(())
    }
}
