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
