// SPDX-License-Identifier: MPL-2.0
//! The second written code (ADR-0230, ADR-0443): the Relationship code, which opens one encrypted contact list and
//! nothing else. It signs nothing, casts no vote and cannot fetch a record by itself. It is accepted only beside the
//! safety-code sheet it was made with. A recovered device keeps no copy of it: no record is written after a recovery
//! until a new safety code is made.

use super::*;
use crate::recovery_record::{self as rr, RelationshipSnapshot, Relationships};
use crate::recovery_sheet::{self as sheet, Parsed};
use zeroize::Zeroizing;

/// Distinct sealed lists kept: the first one read, then the later ones (the safety-code holder can write the record,
/// so a later list never replaces the first).
const MAX_SEALED_LISTS: usize = 4;

impl SheetBindingRec {
    /// The key in `code`, when it is a second code of this sheet: the same store, host, port and checkpoint.
    pub(super) fn accepts(&self, code: &str) -> Option<Zeroizing<[u8; 32]>> {
        let Ok(Parsed::Sheet(s)) = sheet::parse(code) else {
            return None;
        };
        let key = Zeroizing::new(*s.relationship_key()?);
        let pin = s.checkpoint?;
        let same = hex(&s.scope) == self.place.scope
            && s.host == self.place.host
            && s.port == self.place.port
            && hex(&pin.account_id) == self.checkpoint.account_id
            && pin.generation == self.checkpoint.generation
            && hex(&pin.acs_hash) == self.checkpoint.acs_hash;
        same.then_some(key)
    }
}

impl RecoveryJoinRec {
    pub(super) fn sheet_binding(&self) -> Option<SheetBindingRec> {
        Some(SheetBindingRec {
            place: self.sheet_place.clone()?,
            checkpoint: self.checkpoint.clone()?,
        })
    }

    fn key(&self) -> Option<Zeroizing<[u8; 32]>> {
        unhex(self.relationship_key.as_deref()?)
            .ok()?
            .try_into()
            .ok()
            .map(Zeroizing::new)
    }

    /// Keep a sealed list read for the parent head.
    pub(super) fn remember_sealed_list(&mut self, scope: &str, record: &rr::RecoveryRecord) {
        let Relationships::Sealed(layer) = &record.relationships else {
            return;
        };
        let layer = SecretHex::from(hex(layer));
        if self.sealed_lists.iter().any(|l| l.layer == layer) {
            return;
        }
        let list = SealedListRec {
            scope: scope.to_string(),
            record_generation: record.generation,
            head_hash: hex(&record.head.state_hash),
            layer,
        };
        if self.sealed_lists.len() < MAX_SEALED_LISTS {
            self.sealed_lists.push(list);
        } else if let Some(last) = self.sealed_lists.last_mut() {
            *last = list;
        }
    }

    /// The newest of `lists` that the typed second code opens.
    pub(super) fn open_with_code(
        &self,
        lists: &[SealedListRec],
    ) -> Option<(u64, RelationshipSnapshot)> {
        open_lists(&*self.key()?, lists)
    }

    /// Where the sealed contact list stands, for the screen. `None`: there is none to speak of.
    pub(crate) fn contact_list_state(&self) -> Option<ContactListCode> {
        if self.relationship_key.is_some() {
            self.record.as_ref()?;
            return Some(match self.open_with_code(&self.sealed_lists) {
                Some(_) => ContactListCode::Open,
                None => ContactListCode::Unreadable,
            });
        }
        (!self.sealed_lists.is_empty()).then_some(ContactListCode::Locked)
    }
}

/// The newest list `key` opens (ties and order by record generation).
pub(super) fn open_lists(
    key: &[u8; 32],
    lists: &[SealedListRec],
) -> Option<(u64, RelationshipSnapshot)> {
    let mut newest: Vec<&SealedListRec> = lists.iter().collect();
    newest.sort_by_key(|l| std::cmp::Reverse(l.record_generation));
    newest.into_iter().find_map(|l| {
        let scope: [u8; 32] = unhex(&l.scope).ok()?.try_into().ok()?;
        let layer = unhex(&l.layer).ok()?;
        let snapshot = rr::open_snapshot_layer(key, &scope, l.record_generation, &layer).ok()?;
        Some((l.record_generation, snapshot))
    })
}

/// The reconnect work a restored list offers. Contacts already in a chat are not offered again.
pub(super) fn restore_from(
    successor: Hex,
    record_generation: u64,
    snapshot: RelationshipSnapshot,
    own_account: [u8; 32],
    known: &std::collections::BTreeSet<String>,
) -> RelationshipRestore {
    let candidates = snapshot
        .entries
        .into_iter()
        .filter(|e| e.peer_account_id != own_account && !known.contains(&hex(&e.peer_account_id)))
        .map(|e| {
            (
                hex(&e.peer_account_id),
                ReconnectCandidate {
                    conversation_id: hex(&e.conversation_id),
                    label: e
                        .label
                        .map(|s| sanitize_label(&s))
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "Contact".into()),
                    invite_operation_id: None,
                },
            )
        })
        .collect();
    RelationshipRestore {
        successor,
        record_generation,
        candidates,
    }
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// `AddRelationshipCode`: during a recovery, or after it while the contacts are still sealed. `invalid` is a code
    /// that is not the second code of the entered sheet; `integrity_failure` one that is but opens nothing saved.
    pub(super) fn add_relationship_code(&mut self, code: &str) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        if let Some(j) = self.st.app.recovery_join.as_ref() {
            let Some(key) = j.sheet_binding().and_then(|b| b.accepts(code)) else {
                return rejected(RejectReason::Invalid);
            };
            if let Some(j) = self.st.app.recovery_join.as_mut() {
                j.relationship_key = Some(hex(&*key).into());
            }
            // Contacts hear of a waiting request as soon as their routes can be read.
            self.owner_send_notices();
            return OutcomeClass::Committed;
        }
        let Some(locked) = self.st.app.locked_contacts.clone() else {
            return rejected(RejectReason::NotFound);
        };
        let Some(key) = locked.sheet.accepts(code) else {
            return rejected(RejectReason::Invalid);
        };
        let Some((generation, snapshot)) = open_lists(&key, &locked.lists) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let Some(own) = self.st.device.as_ref().map(|d| d.account_id) else {
            return rejected(RejectReason::StaleState);
        };
        if let Some(notice) = locked.notice.as_deref().and_then(|n| unhex(n).ok()) {
            self.owner_deposit_notices(&snapshot, &notice, Purpose::Ack);
        }
        let known = self
            .st
            .app
            .relationships
            .values()
            .map(|r| r.peer_account_id.clone())
            .collect();
        self.st.app.relationship_restore = Some(restore_from(
            locked.successor.clone(),
            generation,
            snapshot,
            own,
            &known,
        ));
        // The key is not kept: nothing is written again until a new safety code, which draws a new one.
        self.st.app.locked_contacts = None;
        OutcomeClass::Committed
    }
}
