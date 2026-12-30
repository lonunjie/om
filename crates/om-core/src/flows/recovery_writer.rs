//! The RecoveryRecord writer (ADR-0199 section 6): what a controller device keeps at the Home so a person who lost every
//! device can start again.
//!
//! The first write follows the confirmation that the recovery key is stored. `generation = (acs_generation << 20) |
//! refresh`: the device that authored an ACS state writes refresh 0 in the same transaction that stages the state; the
//! steward (the lowest live controller DeviceID) writes refresh slots from 1 for a state it did not author, after a
//! delay, and refreshes the snapshot when it changes (at most daily) and the record at least every 90 days. The record
//! is sealed once per staged write; a retry resends the same bytes and request id. A refused compare-and-swap is
//! settled by reading the record and validating its slot, content and account lineage. A controller that does not write
//! for a head reads the record with the kit's read capability and counts only what it verified (ADR-0375).

use super::*;
use crate::crypto::binding::Credential;
use crate::recovery_record::{
    self as rr, AcsEvidence, AcsHeadRef, ProviderHome, RecordKeys, RecoveryKit, RecoveryRecord,
    RelationshipSnapshot, Relationships, SnapshotEntry,
};
use std::collections::BTreeSet;

/// A steward writes for a state it did not author only after this long (the author had its chance).
pub const STEWARD_DELAY_MS: u64 = 3_600_000;
/// A changed relationship snapshot is rewritten at most this often.
pub const SNAPSHOT_REFRESH_MS: u64 = 86_400_000;
/// The record is rewritten at least this often.
pub const MAX_QUIET_MS: u64 = 90 * 86_400_000;
/// A staged write older than this is shown as needing attention.
pub const ATTENTION_MS: u64 = 86_400_000;
const KIT_ATTENTION_MS: u64 = 30 * 86_400_000;
const MAX_REFRESH: u32 = (1 << rr::REFRESH_BITS) - 1;

impl AppState {
    /// Settings status for the record: off without a place or kit, finishing setup until the first write is
    /// acknowledged, ready after, and needing attention when a write has not landed for a day.
    pub fn recovery_record_status(&self, now_ms: u64) -> RecoveryRecordStatus {
        let w = &self.recovery_writer;
        if self.recovery_kit.is_none() {
            return RecoveryRecordStatus::Off;
        }
        if w.paused_for_exclusion || w.recovered_with_sheet {
            return RecoveryRecordStatus::NeedsNewKey;
        }
        if let Some(head) = self
            .acs_chain
            .last()
            .and_then(|signed| unhex(signed).ok())
            .and_then(|signed| ceremony::chain_head(&signed))
        {
            let anchor_generation = w.sheet_anchor.as_ref().map_or(1, |cp| cp.generation);
            if head.generation.saturating_sub(anchor_generation) >= rr::MAX_CHAIN as u64
                || w.anchor_dropped
            {
                return RecoveryRecordStatus::NeedsNewKey;
            }
        }
        // A refresh that does not fit leaves a good record behind. That is said once a whole refresh period has passed
        // without one, while the saved record still has months left at the Home.
        let refresh_overdue = !w.watching
            && w.refresh_too_large_ms
                .is_some_and(|since| now_ms.saturating_sub(since) >= MAX_QUIET_MS);
        if w.too_large || refresh_overdue {
            return RecoveryRecordStatus::TooLarge;
        }
        let current_ack = self.acs_forks.is_empty()
            && w.acked_head_hash.as_ref().is_some_and(|hash| {
                self.acs_chain
                    .last()
                    .and_then(|signed| unhex(signed).ok())
                    .and_then(|signed| ceremony::chain_head(&signed))
                    .is_some_and(|head| hex(&head.hash()) == *hash)
            });
        let a_day_on = now_ms.saturating_sub(w.head_seen_ms) >= ATTENTION_MS;
        let attention = if w.watching {
            // Another controller writes for this head: only a finished read that found nothing current is a fault.
            !current_ack && w.evidence_missing && a_day_on
        } else {
            w.staged
                .as_ref()
                .is_some_and(|s| now_ms.saturating_sub(s.staged_at_ms) >= ATTENTION_MS)
                || (w.enabled && !current_ack && a_day_on)
        };
        // A main device that has not taken the kit for a month (ADR-0232 "needs setup").
        let kit_overdue = self
            .recovery_kit_debts
            .values()
            .any(|d| !d.acked && now_ms.saturating_sub(d.created_ms) >= KIT_ATTENTION_MS);
        if w.record_conflict || attention || kit_overdue {
            return RecoveryRecordStatus::NeedsAttention;
        }
        if current_ack {
            RecoveryRecordStatus::Ready
        } else {
            RecoveryRecordStatus::FinishingSetup
        }
    }

    /// Recovery needs a new safety code. Two main devices would both have to sign one, and no such approval exists, so
    /// the code is replaced before there is a second (ADR-0374, amendment 2026-12-24).
    pub(crate) fn new_code_before_main_device(&self, now_ms: u64) -> bool {
        self.recovery_record_status(now_ms) == RecoveryRecordStatus::NeedsNewKey
    }
}

fn acked_outside(w: &RecoveryWriter, states: &[Acs]) -> bool {
    w.acked_head_hash
        .as_ref()
        .is_some_and(|acked| !states.iter().any(|state| hex(&state.hash()) == *acked))
}

/// Why a record was not sealed.
#[derive(Debug, PartialEq, Eq)]
enum SealError {
    /// The evidence does not hold together.
    Invalid,
    /// The evidence alone is over the size limit.
    TooLarge,
}

/// Encode the record in its size bucket. Over the largest one, contacts are left out, the least recently active first
/// (`least_active_first`), and the snapshot says so (`truncated`). Evidence comes before contacts (ADR-0199 section 3):
/// only when the states back to the saved checkpoint do not fit even without them is the segment left out.
/// `place` puts a snapshot into the record: in the clear, or under the second code.
fn fit_record(
    record: &mut RecoveryRecord,
    snapshot: RelationshipSnapshot,
    least_active_first: impl FnOnce() -> Vec<[u8; 32]>,
    mut place: impl FnMut(&RelationshipSnapshot) -> Relationships,
) -> Result<Vec<u8>, SealError> {
    record.relationships = place(&snapshot);
    if let Ok(padded) = record.to_padded_bytes() {
        return Ok(padded);
    }
    let order = least_active_first();
    loop {
        let mut kept = snapshot.clone();
        record.relationships = place(&kept);
        if let Ok(padded) = record.to_padded_bytes() {
            return Ok(padded);
        }
        for id in &order {
            let before = kept.entries.len();
            kept.entries.retain(|e| e.conversation_id != *id);
            if kept.entries.len() == before {
                continue;
            }
            kept.truncated = true;
            record.relationships = place(&kept);
            if let Ok(padded) = record.to_padded_bytes() {
                return Ok(padded);
            }
        }
        if record.evidence.anchor_segment.is_empty() {
            return Err(SealError::TooLarge);
        }
        record.evidence.anchor_segment.clear();
        record.verify().map_err(|_| SealError::Invalid)?;
    }
}

/// The states the record carries before its tail (ADR-0443): from the saved checkpoint when this device knows it, else
/// the newest ones that fit, so that the whole carried chain stays within [`rr::MAX_CHAIN`]. `true`: the checkpoint is
/// too far back to be carried.
fn segment_range(
    chain: &[Vec<u8>],
    anchor: Option<&CheckpointRec>,
) -> (std::ops::Range<usize>, bool) {
    let n = chain.len();
    let tail_start = n.saturating_sub(rr::MAX_STATES);
    let newest = n.saturating_sub(rr::MAX_CHAIN).min(tail_start);
    match anchor.and_then(|pin| super::recovery_owner::checkpoint_index(chain, pin)) {
        Some(at) if n - at > rr::MAX_CHAIN => (tail_start..tail_start, true),
        Some(at) => (at.min(tail_start)..tail_start, false),
        None => (newest..tail_start, false),
    }
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    pub(super) fn recovery_kit_value(&self) -> Option<RecoveryKit> {
        let k = self.st.app.recovery_kit.as_ref()?;
        RecoveryKit::from_bytes(&unhex(k).ok()?).ok()
    }

    /// The snapshot of the live relationships (what ADR-0190 section 3.1 needs to notify each contact). Past the limit
    /// it keeps the most recently active ones. The order of the entries never follows activity, so a message alone does
    /// not make the snapshot a changed one.
    pub(crate) fn recovery_snapshot(&self) -> RelationshipSnapshot {
        // Under a second code the list travels sealed, whatever the level; without its key it is not written at all.
        // Under one code it travels in the clear, so Maximum Privacy leaves it out (ADR-0443).
        let left_out = if self.st.app.relationship_code {
            self.recovery_kit_value()
                .is_none_or(|kit| kit.snapshot_key.is_none())
        } else {
            self.st.app.privacy_level == Some(crate::api::PrivacyPolicyLevel::Maximum)
        };
        if left_out {
            return RelationshipSnapshot::default();
        }
        let mut entries = vec![];
        for r in self.st.app.relationships.values() {
            if r.state != RelState::Active || r.blocked {
                continue;
            }
            let (Some(canon), Ok(acct), Ok(dev)) = (
                r.canon_id.as_ref().and_then(|c| unhex(c).ok()),
                unhex(&r.peer_account_id),
                unhex(&r.peer_device_id),
            ) else {
                continue;
            };
            let (Ok(conversation_id), Ok(peer_account_id), Ok(dev)) = (
                <[u8; 32]>::try_from(canon),
                <[u8; 32]>::try_from(acct),
                <[u8; 16]>::try_from(dev),
            ) else {
                continue;
            };
            let routes: Vec<V> = r
                .peer_relays
                .entries
                .iter()
                .filter(|e| e.is_valid())
                .take(4)
                .map(RelayEntry::to_v)
                .collect();
            let Some(km) = r.peer_delivery.as_ref().and_then(|pd| {
                Some(KeyMaterial {
                    key_id: unhex(&pd.public.key_id).ok()?.try_into().ok()?,
                    public_key: unhex(&pd.public.public_key).ok()?,
                    route_binding: unhex(&pd.public.route_binding).ok()?.try_into().ok()?,
                    expires_at: pd.public.expires_at,
                })
            }) else {
                continue;
            };
            if routes.is_empty() {
                continue;
            }
            entries.push(SnapshotEntry {
                conversation_id,
                peer_account_id,
                label: Some(r.display_name.chars().take(64).collect::<String>())
                    .filter(|l| !l.is_empty()),
                routes,
                targets: vec![(dev, km.to_v())],
                key_fetch_cap: None,
                peer_head: None,
            });
        }
        let mut snapshot = RelationshipSnapshot {
            entries,
            truncated: false,
        };
        let over = snapshot.entries.len().saturating_sub(rr::MAX_RELATIONSHIPS);
        if over > 0 {
            let present: BTreeSet<[u8; 32]> =
                snapshot.entries.iter().map(|e| e.conversation_id).collect();
            let dropped: BTreeSet<[u8; 32]> = self
                .least_active_first()
                .into_iter()
                .filter(|id| present.contains(id))
                .take(over)
                .collect();
            snapshot
                .entries
                .retain(|e| !dropped.contains(&e.conversation_id));
            snapshot.truncated = true;
        }
        snapshot
    }

    /// Conversation ids, the least recently active first: by the newest message, or by when the contact was added. A
    /// sender's clock cannot make a chat newer than now.
    fn least_active_first(&self) -> Vec<[u8; 32]> {
        let mut order: Vec<(u64, [u8; 32])> = self
            .st
            .app
            .relationships
            .values()
            .filter_map(|r| {
                let id = <[u8; 32]>::try_from(unhex(r.canon_id.as_ref()?).ok()?).ok()?;
                let newest = r.messages.iter().map(|m| m.sent_at.min(self.now_ms)).max();
                Some((r.created_at.max(newest.unwrap_or(0)), id))
            })
            .collect();
        order.sort_by_key(|(at, _)| *at);
        order.into_iter().map(|(_, id)| id).collect()
    }

    fn is_steward(&self, head: &Acs) -> bool {
        let Some(me) = self.st.device.as_ref().map(|d| d.device_id) else {
            return false;
        };
        head.control
            .iter()
            .filter(|d| !head.quarantined.contains(*d) && !head.revoked.contains(*d))
            .min()
            .is_some_and(|lowest| *lowest == me)
    }

    /// Seal the record for `head` at `refresh`. Nothing is written when the evidence does not hold together, or when it
    /// is over the size limit even without contacts (evidence is never dropped, ADR-0199 section 3).
    fn seal_recovery_record(
        &mut self,
        kit: &RecoveryKit,
        head: &Acs,
        chain: &[Vec<u8>],
        creds: &[Vec<u8>],
        refresh: u32,
        snapshot: RelationshipSnapshot,
    ) -> Result<Vec<u8>, SealError> {
        let generation =
            rr::record_generation(head.generation, refresh).map_err(|_| SealError::Invalid)?;
        let n = chain.len();
        let tail: Vec<Vec<u8>> = chain[n.saturating_sub(rr::MAX_STATES)..n - 1].to_vec();
        let (range, mut dropped) =
            segment_range(chain, self.st.app.recovery_writer.sheet_anchor.as_ref());
        let mut segment = chain[range].to_vec();
        let credentials_for = |states: &[Vec<u8>]| -> Result<Vec<Vec<u8>>, SealError> {
            let mut referenced = BTreeSet::new();
            for s in states {
                let a = rr::signed_body(s)
                    .and_then(|body| Acs::from_body(&body))
                    .map_err(|_| SealError::Invalid)?;
                referenced.extend(a.credentials.iter().map(|(_, h)| *h));
            }
            let mut seen = BTreeSet::new();
            let credentials: Vec<Vec<u8>> = creds
                .iter()
                .filter(|b| {
                    Credential::from_body(b)
                        .map(|c| referenced.contains(&c.hash()) && seen.insert(c.hash()))
                        .unwrap_or(false)
                })
                .cloned()
                .collect();
            if credentials.len() > rr::MAX_CREDENTIALS
                || credentials.iter().map(Vec::len).sum::<usize>() > rr::MAX_CREDENTIAL_BYTES_TOTAL
            {
                return Err(SealError::TooLarge);
            }
            Ok(credentials)
        };
        let newest: Vec<Vec<u8>> = tail.iter().chain(chain.last()).cloned().collect();
        let mut carried = segment.clone();
        carried.extend(newest.iter().cloned());
        let credentials = match credentials_for(&carried) {
            Err(SealError::TooLarge) if !segment.is_empty() => {
                segment.clear();
                dropped = true;
                credentials_for(&newest)?
            }
            other => other?,
        };
        let policy = self
            .st
            .app
            .recovery_policy
            .as_ref()
            .and_then(|p| unhex(p).ok())
            .ok_or(SealError::Invalid)?;
        let epoch = crate::recovery::RecoveryPolicy::from_body(&policy)
            .map_err(|_| SealError::Invalid)?
            .epoch();
        let mut record = RecoveryRecord {
            generation,
            recovery_epoch: epoch,
            head: AcsHeadRef {
                generation: head.generation,
                state_hash: head.hash(),
            },
            evidence: AcsEvidence {
                head: chain.last().ok_or(SealError::Invalid)?.clone(),
                tail,
                credentials,
                policy,
                anchor_segment: segment,
            },
            providers: vec![ProviderHome::new(&kit.host, kit.port, Some(kit.scope))],
            relationships: Relationships::Plain(RelationshipSnapshot::default()),
            extensions: None,
        };
        record.verify().map_err(|_| SealError::Invalid)?;
        let key = self
            .st
            .app
            .relationship_code
            .then_some(kit.snapshot_key)
            .flatten();
        let mut inner = [0u8; 12];
        self.rng.fill_bytes(&mut inner);
        let had_segment = !record.evidence.anchor_segment.is_empty();
        // One nonce serves every trial: only the plaintext that is finally chosen is ever sent.
        let padded = fit_record(
            &mut record,
            snapshot,
            || self.least_active_first(),
            |s| match &key {
                Some(key) => Relationships::Sealed(rr::seal_snapshot_layer(
                    key, &kit.scope, generation, inner, s,
                )),
                None => Relationships::Plain(s.clone()),
            },
        )?;
        dropped |= had_segment && record.evidence.anchor_segment.is_empty();
        // A checkpoint inside the tail needs no segment.
        let anchored = self
            .st
            .app
            .recovery_writer
            .sheet_anchor
            .as_ref()
            .is_none_or(|pin| {
                super::recovery_owner::checkpoint_index(&record.evidence.carried_chain(), pin)
                    .is_some()
            });
        self.st.app.recovery_writer.anchor_dropped = dropped && !anchored;
        let mut nonce = [0u8; 12];
        self.rng.fill_bytes(&mut nonce);
        rr::seal_envelope(&RecordKeys::from_kit(kit), &kit.scope, nonce, &padded)
            .map_err(|_| SealError::Invalid)
    }

    /// A record another controller wrote counts as current only when it is as good as the one this device would write:
    /// it carries the saved checkpoint where that is still reachable, and no contact list outside the second layer
    /// (ADR-0443).
    fn record_covers(&self, remote: &RecoveryRecord) -> bool {
        let sealed_ok = !self.st.app.relationship_code
            || self
                .recovery_kit_value()
                .is_none_or(|kit| kit.snapshot_key.is_none())
            || matches!(remote.relationships, Relationships::Sealed(_));
        let anchor_ok = self
            .st
            .app
            .recovery_writer
            .sheet_anchor
            .as_ref()
            .is_none_or(|pin| {
                remote.head.generation.saturating_sub(pin.generation) >= rr::MAX_CHAIN as u64
                    || super::recovery_owner::checkpoint_index(
                        &remote.evidence.carried_chain(),
                        pin,
                    )
                    .is_some()
            });
        sealed_ok && anchor_ok
    }

    /// A record that does not cover what this device would write is replaced: its `ETag` is the next
    /// compare-and-swap, and it is not counted as an acknowledged one.
    fn supersede_weak_record(&mut self, remote: &RecoveryRecord, tag: Option<String>) {
        let w = &mut self.st.app.recovery_writer;
        w.staged = None;
        w.acked_generation = remote.generation;
        w.acked_etag = tag;
        w.acked_head_hash = None;
        w.record_conflict = false;
        w.evidence_missing = true;
        if w.head_hash.as_deref() == Some(hex(&remote.head.state_hash).as_str()) {
            w.refresh = w.refresh.max(rr::generation_refresh(remote.generation));
        }
    }

    fn stage_recovery_put(&mut self, kit: &RecoveryKit, generation: u64, envelope: Vec<u8>) {
        // A newer staged write replaces an older one that has not been acknowledged.
        self.st
            .app
            .outbox
            .retain(|e| !matches!(e.purpose, Purpose::RecoveryPut { .. }));
        let request_id = self.rand16().to_vec();
        let if_match = self.st.app.recovery_writer.acked_etag.clone();
        self.st.app.recovery_writer.staged = Some(StagedPut {
            generation,
            request_id: hex(&request_id),
            envelope: hex(&envelope),
            if_match: if_match.clone(),
            staged_at_ms: self.now_ms,
        });
        self.st.app.recovery_writer.tried_ms = Some(self.now_ms);
        self.enqueue(
            NetCall::RecoveryPut {
                host: kit.host.clone(),
                port: kit.port,
                scope: hex(&kit.scope),
                locator: kit.locator().to_vec(),
                write_cap: kit.write_cap.to_vec(),
                request_id,
                if_match,
                bytes: envelope,
            },
            Purpose::RecoveryPut { generation },
        );
    }

    pub(super) fn discard_recovery_puts(&mut self) {
        self.st.app.recovery_writer.staged = None;
        self.st.app.outbox.retain(|e| {
            !matches!(
                e.purpose,
                Purpose::RecoveryPut { .. }
                    | Purpose::RecoveryReconcile { .. }
                    | Purpose::RecoveryEvidence
            )
        });
    }

    fn maintain_retired_recovery_records(&mut self) {
        let debts = &mut self.st.app.retired_recovery_records;
        debts.retain(|debt| self.now_ms < debt.expires_ms);
        self.st.app.outbox.retain(|entry| match &entry.purpose {
            Purpose::RecoveryDelete { locator } => {
                debts.iter().any(|debt| &debt.locator == locator)
            }
            _ => true,
        });
        let writer = &self.st.app.recovery_writer;
        if writer.acked_etag.is_none() || writer.record_conflict {
            return;
        }
        let acked_generation = rr::generation_acs(writer.acked_generation);
        let due: Vec<_> = debts
            .iter()
            .filter(|debt| debt.replacement_generation <= acked_generation)
            .filter(|debt| {
                !self.st.app.outbox.iter().any(|entry| {
                    matches!(&entry.purpose,
                Purpose::RecoveryDelete { locator } if *locator == debt.locator)
                })
            })
            .cloned()
            .collect();
        for debt in due {
            self.enqueue(
                NetCall::RecoveryDelete {
                    host: debt.place.host,
                    port: debt.place.port,
                    scope: debt.place.scope,
                    locator: debt.locator.clone(),
                    write_cap: debt.write_cap,
                },
                Purpose::RecoveryDelete {
                    locator: debt.locator,
                },
            );
        }
    }

    /// Called at the end of every transaction: stage a write when the schedule calls for one.
    pub(crate) fn maintain_recovery_record(&mut self) {
        if !self.st.app.recovery_writer.enabled {
            return;
        }
        let Some(kit) = self.recovery_kit_value() else {
            return;
        };
        let Some((head, chain, creds)) = self.acs_head() else {
            self.discard_recovery_puts();
            return;
        };
        // An eligible controller could have received the kit even if delivery was not acknowledged.
        // Recovery itself advances the policy epoch but derives the record key from the same root.
        // Walk back across those verified recovery links and stop at a new key's policy transition.
        let Some(states) = multi::chain_states(&chain) else {
            self.discard_recovery_puts();
            return;
        };
        let excluded = states
            .windows(2)
            .rev()
            .take_while(|pair| {
                let (parent, child) = (&pair[0], &pair[1]);
                parent.recovery_commitment == child.recovery_commitment
                    || self
                        .st
                        .app
                        .recovery_links
                        .iter()
                        .any(|link| link.child_hash == hex(&child.hash()))
            })
            .any(|pair| {
                let previous = &pair[0];
                previous
                    .control
                    .difference(&previous.quarantined)
                    .any(|id| !recovery_watch::live(&head, id))
            });
        self.st.app.recovery_writer.paused_for_exclusion = excluded;
        let current_policy = self
            .st
            .app
            .recovery_policy
            .as_deref()
            .and_then(|h| unhex(h).ok())
            .and_then(|body| crate::recovery::RecoveryPolicy::from_body(&body).ok())
            .is_some_and(|policy| {
                head.recovery_commitment == Some(policy.hash()) && policy.epoch() == kit.epoch
            });
        let live = self
            .st
            .device
            .as_ref()
            .is_some_and(|dev| recovery_watch::live(&head, &dev.device_id));
        if excluded || !current_policy || !live || !self.st.app.acs_forks.is_empty() {
            self.discard_recovery_puts();
            return;
        }
        self.maintain_retired_recovery_records();
        let now = self.now_ms;
        let head_hash = hex(&head.hash());
        let snapshot = self.recovery_snapshot();
        let content = hex(&crypto::sha256(&[&snapshot.to_bytes()]));
        let w = &self.st.app.recovery_writer;
        // Only a clear list waiting to go out is withdrawn at once; a sealed one would show contact changes in the
        // write times.
        let replace_staged_snapshot = self.st.app.privacy_level
            == Some(crate::api::PrivacyPolicyLevel::Maximum)
            && !self.st.app.relationship_code
            && w.staged.is_some()
            && w.last_content.as_ref() != Some(&content);
        if replace_staged_snapshot {
            self.discard_recovery_puts();
        }
        let steward = self.is_steward(&head);
        let w = &mut self.st.app.recovery_writer;
        if w.acked_head_hash.is_some() && rr::generation_acs(w.acked_generation) > head.generation {
            return;
        }
        if acked_outside(w, &states) {
            w.record_conflict = true;
            self.read_conflicting_record(&kit);
            return;
        }
        let authored = std::mem::take(&mut w.authored);
        let mut slot = None;
        if w.head_hash.as_deref() != Some(head_hash.as_str()) {
            w.head_hash = Some(head_hash);
            w.head_seen_ms = now;
            w.refresh = 0;
            w.steward_pending = true;
            w.checked_ms = None;
            w.evidence_missing = false;
            w.too_large = false;
            w.refresh_too_large_ms = None;
            if authored {
                slot = Some(0);
            }
        } else if w.too_large && w.acked_head_hash != w.head_hash {
            return;
        } else if replace_staged_snapshot {
            // The old write may already have reached the Home. Seal a new slot and let CAS
            // reconcile if the old slot was applied before the callback arrived.
            slot = Some(w.refresh + 1);
        } else {
            w.too_large = false; // set by an earlier version for a head whose record is saved
            let staged_acs = w.staged.as_ref().map(|s| rr::generation_acs(s.generation));
            let covered = w.acked_head_hash.as_deref() == Some(head_hash.as_str())
                || staged_acs == Some(head.generation);
            let quiet = now.saturating_sub(w.last_write_ms);
            // The two refresh triggers are kept as separate, individually documented conditions.
            #[allow(clippy::if_same_then_else)]
            if steward && !covered && now.saturating_sub(w.head_seen_ms) >= STEWARD_DELAY_MS {
                slot = Some(w.refresh + 1);
            } else if steward
                && covered
                && w.staged.is_none()
                && ((w.last_content.as_deref() != Some(content.as_str())
                    && quiet >= SNAPSHOT_REFRESH_MS)
                    || quiet >= MAX_QUIET_MS)
            {
                slot = Some(w.refresh + 1);
            }
        }
        // Another controller writes for this head (a write of ours for an older one does not cover it).
        w.watching = !steward
            && slot.is_none()
            && w.staged
                .as_ref()
                .is_none_or(|s| rr::generation_acs(s.generation) < head.generation);
        let Some(refresh) = slot else {
            self.resend_refused_recovery_put(&kit);
            self.watch_recovery_record(&kit);
            return;
        };
        if refresh > MAX_REFRESH {
            return;
        }
        let envelope =
            match self.seal_recovery_record(&kit, &head, &chain, &creds, refresh, snapshot) {
                Ok(envelope) => envelope,
                Err(e) => {
                    if e == SealError::TooLarge {
                        let w = &mut self.st.app.recovery_writer;
                        w.last_write_ms = now;
                        w.last_content = Some(content);
                        self.recovery_record_too_large();
                    }
                    return;
                }
            };
        let generation = rr::record_generation(head.generation, refresh).unwrap_or(0);
        let w = &mut self.st.app.recovery_writer;
        w.steward_pending = false;
        w.refresh = refresh;
        w.last_write_ms = now;
        w.last_content = Some(content);
        self.stage_recovery_put(&kit, generation, envelope);
    }

    /// `RetryRecoveryRecord`: the maintenance at the end of this same transaction sends a refused write again, or reads
    /// the record again on a device that does not write it.
    pub(super) fn retry_recovery_record(&mut self) -> OutcomeClass {
        if self.st.app.recovery_kit.is_none() || !self.st.app.recovery_writer.enabled {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        }
        self.st.app.recovery_writer.tried_ms = None;
        self.st.app.recovery_writer.checked_ms = None;
        OutcomeClass::Committed
    }

    /// A staged write the Home refused for good is out of the outbox. It goes again, the same bytes under the same
    /// request id, once a day or when the person asks.
    fn resend_refused_recovery_put(&mut self, kit: &RecoveryKit) {
        let now = self.now_ms;
        let w = &self.st.app.recovery_writer;
        let Some(staged) = w.staged.clone() else {
            return;
        };
        if w.watching
            || w.tried_ms
                .is_some_and(|at| now.saturating_sub(at) < ATTENTION_MS)
            || self.st.app.outbox.iter().any(|e| {
                matches!(
                    e.purpose,
                    Purpose::RecoveryPut { .. } | Purpose::RecoveryReconcile { .. }
                )
            })
        {
            return;
        }
        let (Ok(request_id), Ok(bytes)) = (unhex(&staged.request_id), unhex(&staged.envelope))
        else {
            return;
        };
        self.st.app.recovery_writer.tried_ms = Some(now);
        self.enqueue(
            NetCall::RecoveryPut {
                host: kit.host.clone(),
                port: kit.port,
                scope: hex(&kit.scope),
                locator: kit.locator().to_vec(),
                write_cap: kit.write_cap.to_vec(),
                request_id,
                if_match: staged.if_match,
                bytes,
            },
            Purpose::RecoveryPut {
                generation: staged.generation,
            },
        );
    }

    /// A controller that does not write for this head reads the record, at most once an hour, until it has seen one that
    /// covers the head. The kit every controller holds carries the read capability (ADR-0199 section 6.4).
    fn watch_recovery_record(&mut self, kit: &RecoveryKit) {
        let now = self.now_ms;
        let w = &mut self.st.app.recovery_writer;
        if !w.watching
            || w.acked_head_hash == w.head_hash
            || w.checked_ms
                .is_some_and(|at| now.saturating_sub(at) < STEWARD_DELAY_MS)
            || self
                .st
                .app
                .outbox
                .iter()
                .any(|e| e.purpose == Purpose::RecoveryEvidence)
        {
            return;
        }
        w.checked_ms = Some(now);
        self.read_recovery_record(kit, Purpose::RecoveryEvidence);
    }

    /// The last acknowledged record names a state outside our own chain, so nothing may be written against it. What the
    /// Home holds now settles it: read once a day, or when the person asks.
    fn read_conflicting_record(&mut self, kit: &RecoveryKit) {
        let now = self.now_ms;
        if self
            .st
            .app
            .recovery_writer
            .checked_ms
            .is_some_and(|at| now.saturating_sub(at) < ATTENTION_MS)
            || self.st.app.outbox.iter().any(|e| {
                matches!(
                    e.purpose,
                    Purpose::RecoveryPut { .. }
                        | Purpose::RecoveryReconcile { .. }
                        | Purpose::RecoveryEvidence
                )
            })
        {
            return;
        }
        self.st.app.recovery_writer.checked_ms = Some(now);
        self.read_recovery_record(kit, Purpose::RecoveryEvidence);
    }

    /// True while the last acknowledged record names a state outside our own chain.
    fn recovery_ack_conflicts(&self) -> bool {
        self.acs_head()
            .and_then(|(_, chain, _)| multi::chain_states(&chain))
            .is_some_and(|states| acked_outside(&self.st.app.recovery_writer, &states))
    }

    /// The Home holds no record. In a conflict there is then nothing to protect: writing starts again from nothing, and
    /// the create fails if a record appears first.
    pub(crate) fn recovery_record_absent(&mut self) {
        if !self.recovery_ack_conflicts() {
            return;
        }
        self.discard_recovery_puts();
        let w = &mut self.st.app.recovery_writer;
        w.acked_generation = 0;
        w.acked_head_hash = None;
        w.acked_etag = None;
        w.record_conflict = false;
    }

    fn read_recovery_record(&mut self, kit: &RecoveryKit, purpose: Purpose) {
        self.enqueue(
            NetCall::RecoveryGet {
                host: kit.host.clone(),
                port: kit.port,
                scope: hex(&kit.scope),
                locator: kit.locator().to_vec(),
                read_cap: kit.read_cap.to_vec(),
            },
            purpose,
        );
    }

    /// The evidence read came back. Only a record this kit opens and whose lineage verifies against our own chain counts;
    /// anything else is no evidence. A record for a later head than ours is kept for when that head arrives.
    pub(crate) fn recovery_evidence_read(&mut self, got: Option<(Vec<u8>, Vec<u8>)>) {
        let (Some(kit), Some((head, ..))) = (self.recovery_kit_value(), self.acs_head()) else {
            return;
        };
        // In a conflict an older record of our own chain counts too: it is what our next write replaces.
        let conflict = self.recovery_ack_conflicts();
        if !self.st.app.recovery_writer.watching && !conflict {
            return;
        }
        let ours = AcsHeadRef {
            generation: head.generation,
            state_hash: head.hash(),
        };
        let found = got.and_then(|(tag, bytes)| {
            let tag = String::from_utf8(tag).ok()?;
            match rr::open(&RecordKeys::from_kit(&kit), &kit.scope, &bytes) {
                Ok(rr::Plain::Record(remote))
                    if remote.recovery_epoch == kit.epoch
                        && (conflict || remote.head.generation >= ours.generation)
                        && self.verify_writer_lineage(&ours, &remote) =>
                {
                    Some((tag, remote))
                }
                _ => None,
            }
        });
        let Some((tag, remote)) = found else {
            self.st.app.recovery_writer.evidence_missing = true;
            return;
        };
        // A write of ours for an older head is overtaken.
        self.discard_recovery_puts();
        if remote.head.generation >= ours.generation && !self.record_covers(&remote) {
            self.supersede_weak_record(&remote, Some(tag));
            return;
        }
        let now = self.now_ms;
        let w = &mut self.st.app.recovery_writer;
        w.acked_generation = remote.generation;
        w.acked_head_hash = Some(hex(&remote.head.state_hash));
        w.acked_etag = Some(tag);
        w.record_conflict = false;
        w.refresh_too_large_ms = None;
        w.evidence_missing = false;
        w.last_write_ms = now;
        if w.acked_head_hash == w.head_hash {
            w.refresh = w.refresh.max(rr::generation_refresh(remote.generation));
        }
    }

    /// The Home acknowledged the put: its `ETag` is the next compare-and-swap.
    pub(crate) fn recovery_put_done(&mut self, generation: u64, etag: Option<Vec<u8>>) {
        let Some(kit) = self.recovery_kit_value() else {
            return;
        };
        let w = &mut self.st.app.recovery_writer;
        let Some(staged) = w.staged.as_ref().filter(|s| s.generation == generation) else {
            return;
        };
        let Ok(bytes) = unhex(&staged.envelope) else {
            return;
        };
        let Ok(rr::Plain::Record(record)) =
            rr::open(&RecordKeys::from_kit(&kit), &kit.scope, &bytes)
        else {
            return;
        };
        w.staged = None;
        w.acked_generation = generation;
        w.acked_head_hash = Some(hex(&record.head.state_hash));
        w.acked_etag = etag.and_then(|e| String::from_utf8(e).ok());
        w.record_conflict = false;
        w.refresh_too_large_ms = None;
    }

    /// A refused put (a moved ETag, usually another writer's newer record): read the record to settle it.
    pub(crate) fn recovery_put_refused(&mut self, generation: u64, reason: RejectReason) {
        let Some(kit) = self.recovery_kit_value() else {
            return;
        };
        if reason == RejectReason::StaleState {
            self.read_recovery_record(&kit, Purpose::RecoveryReconcile { generation });
        }
        if reason == RejectReason::TooLarge {
            // An exact retry cannot succeed. An answer about an earlier head says nothing about the record of this one;
            // the read of that record was discarded with the write, so it is due again.
            let current = self
                .acs_head()
                .is_some_and(|(head, ..)| head.generation == rr::generation_acs(generation));
            self.st.app.recovery_writer.checked_ms = None;
            if current {
                self.recovery_record_too_large();
            } else {
                self.discard_recovery_puts();
                self.st.app.recovery_writer.too_large = false;
            }
        }
        // Any other refusal leaves the staged write for the status to surface. It is not resent blindly:
        // `resend_refused_recovery_put` sends it once a day, or when the person asks.
    }

    /// The record of the current head does not fit. Its evidence does not shrink, so a head with no saved record waits
    /// for the next account change. A head that has one keeps it, and the usual refresh schedule tries again.
    fn recovery_record_too_large(&mut self) {
        self.discard_recovery_puts();
        let now = self.now_ms;
        let w = &mut self.st.app.recovery_writer;
        if w.acked_head_hash == w.head_hash {
            w.refresh_too_large_ms.get_or_insert(now);
        } else {
            w.too_large = true;
        }
    }

    /// The reconcile read came back (`items` = [etag, envelope]) or the record is gone (`None`).
    pub(crate) fn recovery_reconciled(&mut self, generation: u64, got: Option<(Vec<u8>, Vec<u8>)>) {
        let Some(kit) = self.recovery_kit_value() else {
            return;
        };
        let staged = self.st.app.recovery_writer.staged.clone();
        let Some(staged) = staged.filter(|s| s.generation == generation) else {
            return;
        };
        let Ok(envelope) = unhex(&staged.envelope) else {
            return;
        };
        let keys = RecordKeys::from_kit(&kit);
        let Ok(rr::Plain::Record(ours)) = rr::open(&keys, &kit.scope, &envelope) else {
            return;
        };
        let mut etag = None;
        if let Some((tag, bytes)) = got {
            let verified =
                String::from_utf8(tag)
                    .ok()
                    .zip(match rr::open(&keys, &kit.scope, &bytes) {
                        Ok(rr::Plain::Record(remote))
                            if remote.recovery_epoch == kit.epoch
                                && (remote.generation != generation || remote == ours)
                                && self.verify_writer_lineage(&ours.head, &remote) =>
                        {
                            Some(remote)
                        }
                        _ => None,
                    });
            let Some((tag, remote)) = verified else {
                self.st.app.recovery_writer.record_conflict = true;
                return;
            };
            etag = Some(tag.clone());
            if remote.generation >= generation && !self.record_covers(&remote) {
                self.supersede_weak_record(&remote, Some(tag));
                return;
            }
            if remote.generation >= generation {
                let w = &mut self.st.app.recovery_writer;
                w.staged = None;
                w.acked_generation = remote.generation;
                let hash = hex(&remote.head.state_hash);
                if w.head_hash.as_ref() == Some(&hash) {
                    w.refresh = w.refresh.max(rr::generation_refresh(remote.generation));
                }
                w.acked_head_hash = Some(hash);
                w.acked_etag = etag;
                w.record_conflict = false;
                w.refresh_too_large_ms = None;
                return;
            }
        }
        // The record is absent or an earlier slot in this lineage. Change only the CAS precondition and request id.
        let request_id = self.rand16().to_vec();
        self.st.app.recovery_writer.staged = Some(StagedPut {
            request_id: hex(&request_id),
            if_match: etag.clone(),
            ..staged
        });
        self.enqueue(
            NetCall::RecoveryPut {
                host: kit.host.clone(),
                port: kit.port,
                scope: hex(&kit.scope),
                locator: kit.locator().to_vec(),
                write_cap: kit.write_cap.to_vec(),
                request_id,
                if_match: etag,
                bytes: envelope,
            },
            Purpose::RecoveryPut { generation },
        );
    }

    fn verify_writer_lineage(&self, ours: &AcsHeadRef, remote: &RecoveryRecord) -> bool {
        let (Ok(verified), Some((local, mut chain, mut credentials))) =
            (remote.verify(), self.acs_head())
        else {
            return false;
        };
        if local.account_id != verified.head.account_id
            || verified.policy.epoch() != remote.recovery_epoch
        {
            return false;
        }
        // The record may reach further back than the chain held here: join at the first carried state whose
        // predecessor (or itself, for a genesis) is held. The record's own links vouch for what precedes it.
        let joined =
            verified
                .states
                .iter()
                .enumerate()
                .find_map(|(at, state)| match state.previous {
                    Some(parent) => chain
                        .iter()
                        .position(|signed| {
                            ceremony::chain_head(signed).is_some_and(|s| s.hash() == parent)
                        })
                        .map(|index| (at, index + 1)),
                    // A supplied genesis must match the genesis independently held here.
                    None => chain
                        .first()
                        .and_then(|signed| ceremony::chain_head(signed))
                        .is_some_and(|genesis| genesis.hash() == state.hash())
                        .then_some((at, 0)),
                });
        let Some((from, prefix)) = joined else {
            return false;
        };
        if remote.head.generation < ours.generation
            && !chain.iter().any(|signed| {
                ceremony::chain_head(signed)
                    .is_some_and(|state| state.hash() == remote.head.state_hash)
            })
        {
            return false;
        }
        chain.truncate(prefix);
        chain.extend(remote.evidence.carried().skip(from).cloned());
        if remote.head.generation >= ours.generation
            && !chain.iter().any(|signed| {
                ceremony::chain_head(signed).is_some_and(|state| state.hash() == ours.state_hash)
            })
        {
            return false;
        }
        for credential in &remote.evidence.credentials {
            if !credentials.contains(credential) {
                credentials.push(credential.clone());
            }
        }
        self.st
            .app
            .verify_own_chain(&chain, &credentials)
            .is_some_and(|head| head.hash() == remote.head.state_hash)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(contacts: u8, bytes_each: usize, evidence: usize) -> RecoveryRecord {
        RecoveryRecord {
            generation: 1 << rr::REFRESH_BITS,
            recovery_epoch: 1,
            head: AcsHeadRef {
                generation: 1,
                state_hash: [1; 32],
            },
            evidence: AcsEvidence {
                head: vec![0; evidence],
                tail: vec![],
                credentials: vec![],
                policy: vec![],
                anchor_segment: vec![],
            },
            providers: vec![ProviderHome::new("home.example", None, Some([7; 32]))],
            relationships: Relationships::Plain(RelationshipSnapshot {
                entries: (0..contacts)
                    .map(|n| SnapshotEntry {
                        conversation_id: [n; 32],
                        peer_account_id: [n; 32],
                        label: None,
                        routes: vec![V::B(vec![n; bytes_each])],
                        targets: vec![],
                        key_fetch_cap: None,
                        peer_head: None,
                    })
                    .collect(),
                truncated: false,
            }),
            extensions: None,
        }
    }

    /// [`fit_record`] with the contacts in the clear.
    fn fit(
        r: &mut RecoveryRecord,
        order: impl FnOnce() -> Vec<[u8; 32]>,
    ) -> Result<Vec<u8>, SealError> {
        let Relationships::Plain(snapshot) = r.relationships.clone() else {
            panic!("plain");
        };
        fit_record(r, snapshot, order, |s| Relationships::Plain(s.clone()))
    }

    fn kept(r: &RecoveryRecord) -> (Vec<u8>, bool) {
        let Relationships::Plain(s) = &r.relationships else {
            panic!("plain");
        };
        (
            s.entries.iter().map(|e| e.conversation_id[0]).collect(),
            s.truncated,
        )
    }

    #[test]
    fn over_the_limit_the_least_recently_active_contacts_are_left_out_first() {
        // Six contacts of 240 kB: four fit. The least active are 4 and 1; 9 is not in the snapshot.
        let mut r = record(6, 240_000, 100);
        let order = [9, 4, 1, 0, 5, 3, 2].map(|n| [n; 32]).to_vec();
        assert!(fit(&mut r, || order).is_ok());
        assert_eq!(kept(&r), (vec![0, 2, 3, 5], true));
    }

    #[test]
    fn a_record_that_fits_keeps_everything() {
        let mut r = record(3, 1000, 100);
        assert!(fit(&mut r, || panic!("not asked")).is_ok());
        assert_eq!(kept(&r), (vec![0, 1, 2], false));
    }

    /// `n` linked states, oldest first, in the shape of signed states (the signature plays no part here).
    fn chain(n: u64) -> Vec<Vec<u8>> {
        let vectors: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../verification/vectors/recovery-extension-v5.json"
        ))
        .unwrap();
        let evidence =
            crate::crypto::unhex(vectors["RK2-04"]["evidence"].as_str().unwrap()).unwrap();
        let head = crate::crypto::cbor::decode(&evidence).unwrap();
        let mut state = ceremony::chain_head(head.get(0).unwrap().b().unwrap()).expect("a state");
        let mut previous = None;
        (1..=n)
            .map(|generation| {
                state.generation = generation;
                state.previous = previous;
                previous = Some(state.hash());
                crate::crypto::cbor::encode(&V::M(vec![(1, V::B(state.body()))]))
            })
            .collect()
    }

    fn pin(signed: &[u8]) -> CheckpointRec {
        let state = ceremony::chain_head(signed).unwrap();
        CheckpointRec {
            account_id: hex(&state.account_id),
            generation: state.generation,
            acs_hash: hex(&state.hash()),
        }
    }

    /// The writer table of `RK2-04`: the segment fills up to 56 states, and at 66 it is left out.
    #[test]
    fn the_segment_reaches_back_to_the_checkpoint_until_sixty_five_states() {
        for (states, segment, too_far) in [
            (1, 0, false),
            (2, 0, false),
            (9, 0, false),
            (10, 1, false),
            (11, 2, false),
            (65, 56, false),
            (66, 0, true),
        ] {
            let chain = chain(states);
            let (range, dropped) = segment_range(&chain, Some(&pin(&chain[0])));
            assert_eq!(
                (range.len(), dropped),
                (segment, too_far),
                "{states} states"
            );
        }
        // A later checkpoint starts the segment there; a device that knows none carries the newest that fit.
        let long = chain(200);
        assert_eq!(
            segment_range(&long, Some(&pin(&long[150]))),
            (150..191, false)
        );
        assert_eq!(segment_range(&long, None), (135..191, false));
    }

    #[test]
    fn evidence_alone_over_the_limit_is_too_large_and_is_not_cut() {
        let mut r = record(2, 10, rr::MAX_PLAINTEXT_BYTES);
        let order = vec![[0; 32], [1; 32]];
        assert_eq!(fit(&mut r, || order), Err(SealError::TooLarge));
        assert_eq!(r.evidence.head.len(), rr::MAX_PLAINTEXT_BYTES);
    }
}
