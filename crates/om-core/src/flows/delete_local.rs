// SPDX-License-Identifier: MPL-2.0
//! "Delete for me" and "clear chat" (EVENT_MODEL "local state"; LOCAL_DATA_LIFECYCLE "Deletion closure"): the message goes
//! from this device and nothing is sent. Its EventID stays as an empty tombstone, so a late copy, edit or history import
//! cannot bring the words back.

use super::*;

/// Whether this device can drop its copy now: not one still on its way out (deleting it here would look like taking it
/// back), and not a live location still being shared (it has to be stopped first).
fn can_drop(m: &Msg, now_s: u64) -> bool {
    !(m.outgoing
        && matches!(
            m.delivery,
            DeliveryState::PendingNetwork
                | DeliveryState::PendingReconciliation
                | DeliveryState::WaitingForPeerRecovery
        ))
        && super::live::shared_here(m, now_s).is_none()
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// `ids`: the messages to drop; `None` drops every one this device can. Named messages are all dropped or none is.
    pub(super) fn delete_for_me(
        &mut self,
        op: &OperationId,
        kind: &str,
        conv: &str,
        ids: Option<&[MessageId]>,
    ) -> Result<(), CoreError> {
        let outcome = match self.drop_messages(conv, ids) {
            Ok(()) => OutcomeClass::Committed,
            Err(reason) => OutcomeClass::Rejected { reason },
        };
        self.record(op, kind, outcome, None);
        Ok(())
    }

    /// "Delete contact" (ADR-0476): the person and the chat leave this device, and the account's other devices.
    pub(super) fn delete_contact(&mut self, op: &OperationId, conv: &str) -> Result<(), CoreError> {
        let outcome = match self.remove_contact(conv) {
            Ok(()) => OutcomeClass::Committed,
            Err(reason) => OutcomeClass::Rejected { reason },
        };
        self.record(op, "DeleteContact", outcome, None);
        Ok(())
    }

    fn remove_contact(&mut self, conv: &str) -> Result<(), RejectReason> {
        let Some(rel) = self.st.app.relationships.get(conv) else {
            // A chat that only a backup holds has no session: it simply goes.
            let gone = self.st.app.restored.remove(conv);
            return gone.map(|_| ()).ok_or(RejectReason::NotFound);
        };
        if rel.state == RelState::OwnDevices {
            return Err(RejectReason::NotFound);
        }
        // Deleting would turn the block into something their next message asks its way out of.
        if rel.blocked && !rel.removed {
            return Err(RejectReason::Conflict);
        }
        let account = rel.peer_account_id.clone();
        // While the chat still has its names on the other devices.
        self.forget_synced_chat(conv);
        self.record_nickname(conv, None);
        self.wipe_contact(conv);
        self.record_removal(&account);
        Ok(())
    }

    /// Everything this device holds about the contact goes, except what reading their next message needs.
    pub(super) fn wipe_contact(&mut self, conv: &str) {
        self.wipe_contact_messages(conv);
        let app = &mut self.st.app;
        let Some(rel) = app.relationships.get_mut(conv) else {
            return;
        };
        rel.removed = true;
        rel.nickname = None;
        rel.joined_by_invite = false;
        rel.disappear = DisappearRec::default();
        rel.reset = ResetState::default();
        rel.held.clear();
        let account = rel.peer_account_id.clone();
        if !account.is_empty() {
            app.restored.retain(|_, c| c.peer_account_id != account);
            app.calls_disabled.remove(&account);
        }
        app.peer_photos.remove(conv);
        app.receipts.remove(conv);
        app.seen.remove(conv);
        app.call_notices.retain(|n| n.conversation_id != conv);
        self.set_blocked(conv, true);
    }

    /// The chat's messages, sent or still waiting, and what was queued to carry them. EventIDs stay as empty
    /// tombstones, so a copy sent again does not bring the words back.
    pub(super) fn wipe_contact_messages(&mut self, conv: &str) {
        let app = &mut self.st.app;
        if let Some(history) = app.relationship_history.get_mut(conv) {
            history.iter_mut().for_each(tombstone_expired);
        }
        app.outbox.retain(|e| {
            !matches!(&e.purpose,
                Purpose::DepositMessage { conversation_id, .. } | Purpose::PutBlob { conversation_id, .. }
                    if conversation_id == conv)
        });
        let mut offers = vec![];
        let mut unsent = vec![];
        let mut once = vec![];
        let Some(rel) = app.relationships.get_mut(conv) else {
            return;
        };
        for m in rel.messages.iter_mut().filter(|m| !m.deleted) {
            offers.extend(
                (m.attachments.iter())
                    .filter(|a| a.direct)
                    .map(|a| a.blob_id.clone()),
            );
            // A stored file the contact has not been given the key to is nobody's but ours.
            if m.outgoing && m.queued_event.is_some() {
                unsent.extend(m.attachments.iter().filter(|a| a.stored).cloned());
            }
            if m.social.view_once.is_some() {
                once.push(m.id.clone());
            }
            m.fan.clear();
            m.envelope = None;
            tombstone_expired(m);
        }
        for blob_id in offers {
            app.direct_offers.remove(&blob_id);
        }
        for a in unsent {
            self.delete_stored_blob(&a);
        }
        for id in once {
            self.forget_view_once(&id);
        }
    }

    fn drop_messages(&mut self, conv: &str, ids: Option<&[MessageId]>) -> Result<(), RejectReason> {
        if ids.is_some_and(|ids| ids.is_empty() || ids.len() > MAX_DELETE_AT_ONCE) {
            return Err(RejectReason::Invalid);
        }
        let wanted = |id: &str| ids.is_none_or(|ids| ids.iter().any(|w| w == id));
        if self.st.app.groups.contains_key(conv) {
            return self.st.app.group_delete_local(conv, ids);
        }
        let now_s = self.now_s();
        let app = &mut self.st.app;
        let rel = app.relationships.get(conv).ok_or(RejectReason::NotFound)?;
        let backups: Vec<String> = app
            .relationship_backups(rel)
            .iter()
            .map(|b| b.id.clone())
            .collect();
        if let Some(ids) = ids {
            for id in ids {
                let here = rel.messages.iter().find(|m| m.id == *id && !m.lane);
                let found = match here {
                    Some(m) if !m.deleted && !can_drop(m, now_s) => {
                        return Err(RejectReason::Conflict);
                    }
                    Some(m) => !m.deleted,
                    None => {
                        app.relationship_history
                            .get(conv)
                            .is_some_and(|h| h.iter().any(|m| m.id == *id && !m.deleted))
                            || id.strip_prefix("restored:").is_some_and(|raw| {
                                backups
                                    .iter()
                                    .filter_map(|b| app.restored.get(b))
                                    .any(|r| r.messages.iter().any(|m| m.id == raw))
                            })
                    }
                };
                if !found {
                    return Err(RejectReason::NotFound);
                }
            }
        }
        for backup in backups {
            if let Some(restored) = app.restored.get_mut(&backup) {
                // A restored message is named `restored:<id>` where it shows above a live chat (ADR-0438).
                restored
                    .messages
                    .retain(|m| !wanted(&format!("restored:{}", m.id)));
            }
        }
        if let Some(history) = app.relationship_history.get_mut(conv) {
            for m in history.iter_mut().filter(|m| !m.deleted && wanted(&m.id)) {
                tombstone_expired(m);
            }
        }
        // What only this device still held for a dropped message: an offer of its file, and stored bytes nobody was sent.
        let mut offers = vec![];
        let mut unsent = vec![];
        let mut once = vec![];
        if let Some(rel) = app.relationships.get_mut(conv) {
            for m in rel.messages.iter_mut() {
                if m.deleted || m.lane || !wanted(&m.id) || !can_drop(m, now_s) {
                    continue;
                }
                offers.extend(
                    m.attachments
                        .iter()
                        .filter(|a| a.direct)
                        .map(|a| a.blob_id.clone()),
                );
                if matches!(m.delivery, DeliveryState::Rejected { .. }) {
                    unsent.extend(m.attachments.iter().filter(|a| a.stored).cloned());
                }
                if m.social.view_once.is_some() {
                    once.push(m.id.clone());
                }
                tombstone_expired(m);
            }
        }
        for blob_id in offers {
            app.direct_offers.remove(&blob_id);
        }
        for a in unsent {
            self.delete_stored_blob(&a);
        }
        for id in once {
            self.forget_view_once(&id);
        }
        Ok(())
    }
}
